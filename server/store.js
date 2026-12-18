import fs from 'node:fs';
import path from 'node:path';
import { renderMarkdown, flattenSections, findSection, sectionSource, slugify } from './markdown.js';
import { applyDeletion, DeletionError } from './deletion.js';
import { applyUpdate, UpdateError, MAX_UPDATE_TEXT } from './update.js';

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const VERSION_ID = /^v([1-9][0-9]*)$/;
const MAX_AGENT_MARKDOWN = 256_000;
const MAX_DOC_MARKDOWN = 512_000;
const MAX_NOTE = 300;
const MAX_REASON = 500;
const REJECTION_LIMIT = 5;
// Every document keeps its newest 10 versions unless it sets its own limit
// (meta.keepVersions); the head is never pruned, whatever the limit.
export const DEFAULT_KEEP_VERSIONS = 10;
export const MIN_KEEP_VERSIONS = 1;
export const MAX_KEEP_VERSIONS = 1000;

function iso() {
  return new Date().toISOString();
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function humanize(slug) {
  const s = slug.replace(/[-_]+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : slug;
}

// The history note for one edit — shared by the in-memory edit preview and the
// version a commit registers, so a session's squash reads the same as its steps.
function deletionNote(quote) {
  const short = quote.length > 80 ? `${quote.slice(0, 79)}…` : quote;
  return `Deleted: “${short}”`;
}

function updateNote(quote, text) {
  const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const oldShort = short(quote, 48);
  const newShort = short(text.replace(/\s+/g, ' ').trim(), 48);
  return `Updated: “${oldShort}” → “${newShort}”`;
}

export function createStore({ docsDir, dataDir }) {
  /** @type {Map<string, any>} slug -> meta */
  const metas = new Map();
  const warnings = [];

  const docDir = (slug) => path.join(dataDir, slug);
  const metaPath = (slug) => path.join(docDir(slug), 'meta.json');
  const versionsDir = (slug) => path.join(docDir(slug), 'versions');
  const versionPath = (slug, id) => path.join(versionsDir(slug), `${id}.md`);
  const annotationsPath = (slug) => path.join(docDir(slug), 'annotations.json');
  const eventsPath = (slug) => path.join(docDir(slug), 'events.json');
  const mirrorPath = (sourceFile) => path.join(docsDir, sourceFile);

  function readAnnotations(slug) {
    const file = annotationsPath(slug);
    if (!fs.existsSync(file)) return { annotations: [] };
    return readJson(file);
  }

  function readEvents(slug) {
    const file = eventsPath(slug);
    if (!fs.existsSync(file)) return { events: [] };
    return readJson(file);
  }

  function nextVersionNumber(meta) {
    let max = 0;
    for (const v of meta.versions) {
      const m = VERSION_ID.exec(v.id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max + 1;
  }

  // Version numbers are never reused: deleting an old snapshot leaves its number
  // retired (meta.nextVersion carries the high-water mark across restarts).
  function takeVersionNumber(meta) {
    const n = Math.max(Number.isInteger(meta.nextVersion) ? meta.nextVersion : 0, nextVersionNumber(meta));
    meta.nextVersion = n + 1;
    return `v${n}`;
  }

  function requireMeta(slug) {
    const meta = metas.get(slug);
    if (!meta) throw new HttpError(404, 'doc_not_found', `No document named "${slug}"`);
    return meta;
  }

  function resolveVersion(meta, versionId) {
    const id = versionId && versionId !== 'head' ? String(versionId) : meta.head;
    const version = meta.versions.find((v) => v.id === id);
    if (!version) throw new HttpError(404, 'version_not_found', `Document "${meta.slug}" has no version "${id}"`);
    return version;
  }

  function readVersionMarkdown(slug, versionId) {
    const file = versionPath(slug, versionId);
    if (!fs.existsSync(file)) {
      throw new HttpError(500, 'version_missing', `Snapshot for ${slug} ${versionId} is missing from the store`);
    }
    return fs.readFileSync(file, 'utf8');
  }

  /**
   * What the list and metadata routes need from a version — title, word count,
   * section count — computed when the snapshot is written (or once at init for
   * older stores) and kept in meta.json beside the version. GET /api/docs then
   * reads JSON only and never parses markdown.
   */
  function summarize(parsed) {
    return {
      title: parsed.title ?? null,
      words: parsed.words,
      sectionCount: flattenSections(parsed.sections).filter((s) => !s.isTitle).length,
    };
  }

  // A snapshot is immutable, so its rendered form never changes: parse each
  // (slug, version) once and keep the last few in memory. Deleting a version or
  // a document drops its entries.
  const renderCache = new Map();
  const RENDER_CACHE_LIMIT = 64;

  function rememberParsed(slug, versionId, parsed) {
    renderCache.set(`${slug}\0${versionId}`, parsed);
    if (renderCache.size > RENDER_CACHE_LIMIT) renderCache.delete(renderCache.keys().next().value);
  }

  function parsedVersion(slug, versionId) {
    const key = `${slug}\0${versionId}`;
    let parsed = renderCache.get(key);
    if (!parsed) {
      parsed = renderMarkdown(readVersionMarkdown(slug, versionId), { omitTitle: true });
      rememberParsed(slug, versionId, parsed);
    }
    return parsed;
  }

  function dropCachedContent(slug, versionId = null) {
    if (versionId) {
      renderCache.delete(`${slug}\0${versionId}`);
      return;
    }
    for (const key of [...renderCache.keys()]) {
      if (key.startsWith(`${slug}\0`)) renderCache.delete(key);
    }
  }

  function keepVersionsOf(meta) {
    const n = meta.keepVersions;
    return Number.isInteger(n) && n >= MIN_KEEP_VERSIONS && n <= MAX_KEEP_VERSIONS ? n : DEFAULT_KEEP_VERSIONS;
  }

  /**
   * Remove one version from the store: its snapshot file, its cached render, its
   * place in meta.versions, and the notes written on it. Returns how many notes
   * went with it. The caller writes meta.json.
   */
  function dropVersion(meta, version) {
    fs.rmSync(versionPath(meta.slug, version.id), { force: true });
    dropCachedContent(meta.slug, version.id);
    meta.versions = meta.versions.filter((v) => v.id !== version.id);
    const data = readAnnotations(meta.slug);
    const kept = data.annotations.filter((a) => a.versionId !== version.id);
    const notesRemoved = data.annotations.length - kept.length;
    if (notesRemoved) writeJson(annotationsPath(meta.slug), { annotations: kept });
    return notesRemoved;
  }

  /**
   * Keep the newest `keepVersions` versions of a document. The oldest versions
   * that are not the head go first; the head is never pruned, so a rollback to an
   * old version (or a limit of 1) keeps the version being viewed. Version numbers
   * are not reused (meta.nextVersion is untouched). The caller writes meta.json.
   */
  function pruneVersions(meta) {
    const limit = keepVersionsOf(meta);
    const pruned = [];
    let notesRemoved = 0;
    while (meta.versions.length > limit) {
      const victim = meta.versions.find((v) => v.id !== meta.head);
      if (!victim) break;
      notesRemoved += dropVersion(meta, victim);
      pruned.push(victim.id);
    }
    return { pruned, notesRemoved };
  }

  function versionSummary(meta, version) {
    if (!version.summary) {
      version.summary = summarize(parsedVersion(meta.slug, version.id));
      writeJson(metaPath(meta.slug), meta);
    }
    return version.summary;
  }

  function buildContent(meta, version) {
    const markdown = readVersionMarkdown(meta.slug, version.id);
    const parsed = parsedVersion(meta.slug, version.id);
    return {
      slug: meta.slug,
      versionId: version.id,
      headVersionId: meta.head,
      isHead: version.id === meta.head,
      baseId: version.baseId,
      createdAt: version.createdAt,
      note: version.note ?? null,
      ready: Boolean(meta.readyAt),
      readyAt: meta.readyAt ?? null,
      keepVersions: keepVersionsOf(meta),
      title: parsed.title ?? meta.title,
      markdown,
      html: parsed.html,
      lineCount: parsed.lineCount,
      words: parsed.words,
      sections: parsed.sections,
      titleSection: parsed.titleSection,
      versions: meta.versions.map((v) => ({
        id: v.id,
        baseId: v.baseId,
        createdAt: v.createdAt,
        note: v.note ?? null,
        isHead: v.id === meta.head,
      })),
    };
  }

  function createDocFromFile(fileName, slug) {
    const file = path.join(docsDir, fileName);
    const markdown = fs.readFileSync(file, 'utf8');
    const parsed = renderMarkdown(markdown, { omitTitle: true });
    rememberParsed(slug, 'v1', parsed);
    const now = iso();
    const meta = {
      slug,
      title: parsed.title ?? humanize(slug),
      sourceFile: fileName,
      createdAt: now,
      updatedAt: now,
      head: 'v1',
      readyAt: null,
      nextVersion: 2,
      keepVersions: DEFAULT_KEEP_VERSIONS,
      versions: [{ id: 'v1', baseId: null, createdAt: now, note: null, summary: summarize(parsed) }],
    };
    fs.mkdirSync(versionsDir(slug), { recursive: true });
    fs.writeFileSync(versionPath(slug, 'v1'), markdown);
    writeJson(metaPath(slug), meta);
    writeJson(annotationsPath(slug), { annotations: [] });
    writeJson(eventsPath(slug), { events: [] });
    metas.set(slug, meta);
    return meta;
  }

  /**
   * Add a document from an uploaded .md file: the first version is the markdown
   * as given, the mirror is written into the docs directory, and the store
   * carries it like any other document. The slug comes from the file name.
   */
  function createDocument({ filename, markdown } = {}) {
    const rawName = typeof filename === 'string' ? filename.trim() : '';
    if (!rawName) throw new HttpError(400, 'invalid_document', 'An upload needs a file name');
    if (!/\.md$/i.test(rawName)) throw new HttpError(400, 'invalid_document', 'Only .md files can be added');
    const slug = slugify(rawName.replace(/\.md$/i, ''));
    if (!slug) throw new HttpError(400, 'invalid_document', 'The file name has no usable characters for a document name');
    if (metas.has(slug) || fs.existsSync(mirrorPath(`${slug}.md`))) {
      throw new HttpError(409, 'document_exists', `A document named "${slug}" already exists`);
    }
    if (typeof markdown !== 'string' || !markdown.trim()) {
      throw new HttpError(400, 'invalid_markdown', 'A document needs markdown content');
    }
    if (markdown.length > MAX_DOC_MARKDOWN) {
      throw new HttpError(422, 'cannot_create', `The document is too long (${MAX_DOC_MARKDOWN} characters max)`);
    }
    const parsed = renderMarkdown(markdown, { omitTitle: true });
    rememberParsed(slug, 'v1', parsed);
    const now = iso();
    const meta = {
      slug,
      title: parsed.title ?? humanize(slug),
      sourceFile: `${slug}.md`,
      createdAt: now,
      updatedAt: now,
      head: 'v1',
      readyAt: null,
      nextVersion: 2,
      keepVersions: DEFAULT_KEEP_VERSIONS,
      versions: [{ id: 'v1', baseId: null, createdAt: now, note: null, summary: summarize(parsed) }],
    };
    fs.mkdirSync(versionsDir(slug), { recursive: true });
    fs.writeFileSync(versionPath(slug, 'v1'), markdown);
    writeJson(metaPath(slug), meta);
    writeJson(annotationsPath(slug), { annotations: [] });
    writeJson(eventsPath(slug), { events: [] });
    fs.writeFileSync(mirrorPath(meta.sourceFile), markdown);
    metas.set(slug, meta);
    return { doc: getDoc(slug) };
  }

  /** Remove a document: the mirror file, its store directory, and its place in memory. */
  function deleteDocument(slug) {
    const meta = requireMeta(slug);
    dropCachedContent(slug);
    fs.rmSync(mirrorPath(meta.sourceFile), { force: true });
    fs.rmSync(docDir(slug), { recursive: true, force: true });
    metas.delete(slug);
    return { slug, deleted: true };
  }

  /**
   * Remove one old revision: its snapshot and the notes written on it. The head
   * is never deletable (roll back first); rollback events that mention the
   * version stay as the record, and version numbers are not reused.
   */
  function deleteVersion(slug, versionId) {
    const meta = requireMeta(slug);
    if (typeof versionId !== 'string' || !versionId.trim()) {
      throw new HttpError(400, 'invalid_version', 'A version id is required');
    }
    const version = resolveVersion(meta, versionId.trim());
    if (version.id === meta.head) {
      throw new HttpError(422, 'cannot_delete_head', `Version "${version.id}" is current — roll back first to remove it`);
    }
    const notesRemoved = dropVersion(meta, version);
    writeJson(metaPath(slug), meta);
    return { versionId: version.id, notesRemoved, doc: getDoc(slug) };
  }

  /**
   * Each document keeps its own `keepVersions` (default 10). Lowering the limit
   * prunes the oldest non-head versions at once, with their notes, and reports
   * which ids went.
   */
  function setKeepVersions(slug, { keepVersions } = {}) {
    const meta = requireMeta(slug);
    if (!Number.isInteger(keepVersions) || keepVersions < MIN_KEEP_VERSIONS || keepVersions > MAX_KEEP_VERSIONS) {
      throw new HttpError(
        400,
        'invalid_keep_versions',
        `keepVersions must be a whole number between ${MIN_KEEP_VERSIONS} and ${MAX_KEEP_VERSIONS}`,
      );
    }
    meta.keepVersions = keepVersions;
    const { pruned, notesRemoved } = pruneVersions(meta);
    writeJson(metaPath(slug), meta);
    return { doc: getDoc(slug), pruned, notesRemoved };
  }

  function init() {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(docsDir, { recursive: true });

    // Pick up documents already in the store first, so the slug map is known.
    for (const entry of fs.readdirSync(dataDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const file = metaPath(entry.name);
      if (!fs.existsSync(file)) continue;
      metas.set(entry.name, readJson(file));
    }

    const files = fs
      .readdirSync(docsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.md$/i.test(e.name))
      .map((e) => e.name)
      .sort();

    const seenSlugs = new Set();
    for (const fileName of files) {
      const rawSlug = fileName.replace(/\.md$/i, '');
      const slug = slugify(rawSlug);
      if (!slug) {
        warnings.push(`Skipped "${fileName}": its name has no usable characters for a slug.`);
        continue;
      }
      if (seenSlugs.has(slug)) {
        warnings.push(`Skipped "${fileName}": another file already maps to slug "${slug}".`);
        continue;
      }
      seenSlugs.add(slug);

      const existing = metas.get(slug);
      if (existing) {
        if (existing.sourceFile !== fileName) {
          warnings.push(`"${fileName}" maps to slug "${slug}", which already tracks "${existing.sourceFile}".`);
        }
        const headText = fs.existsSync(versionPath(slug, existing.head)) ? fs.readFileSync(versionPath(slug, existing.head), 'utf8') : null;
        const diskText = fs.readFileSync(path.join(docsDir, fileName), 'utf8');
        if (headText !== null && headText !== diskText) {
          warnings.push(
            `"${fileName}" differs from the stored head (${existing.head}); direct edits are not imported. The reader shows the stored head.`,
          );
        }
        continue;
      }
      createDocFromFile(fileName, slug);
    }

    // Re-create mirrors that went missing.
    for (const meta of metas.values()) {
      const mirror = mirrorPath(meta.sourceFile);
      if (!fs.existsSync(mirror)) {
        fs.writeFileSync(mirror, readVersionMarkdown(meta.slug, meta.head));
        warnings.push(`Re-created missing mirror "${meta.sourceFile}" from ${meta.slug} ${meta.head}.`);
      }
    }

    // Stores written before per-version summaries existed: fill them once here,
    // so no read route ever has to parse markdown for the list.
    for (const meta of metas.values()) {
      let changed = false;
      for (const v of meta.versions) {
        if (!v.summary && fs.existsSync(versionPath(meta.slug, v.id))) {
          v.summary = summarize(parsedVersion(meta.slug, v.id));
          changed = true;
        }
      }
      if (changed) writeJson(metaPath(meta.slug), meta);
    }

    // Retention: a store from before the setting gets the default limit once, and
    // a document that is over its limit is trimmed to it on startup.
    for (const meta of metas.values()) {
      let changed = false;
      if (!Number.isInteger(meta.keepVersions)) {
        meta.keepVersions = DEFAULT_KEEP_VERSIONS;
        changed = true;
      }
      const { pruned } = pruneVersions(meta);
      if (pruned.length) {
        changed = true;
        warnings.push(
          `Pruned ${pruned.length} old version${pruned.length === 1 ? '' : 's'} of "${meta.slug}" (${pruned.join(', ')}) to keep the last ${keepVersionsOf(meta)}.`,
        );
      }
      if (changed) writeJson(metaPath(meta.slug), meta);
    }
    return warnings;
  }

  function listDocs({ ready } = {}) {
    const docs = [];
    for (const meta of [...metas.values()].sort((a, b) => a.title.localeCompare(b.title))) {
      if (ready && !meta.readyAt) continue;
      const head = resolveVersion(meta, meta.head);
      const summary = versionSummary(meta, head);
      const annotations = readAnnotations(meta.slug).annotations;
      docs.push({
        slug: meta.slug,
        title: summary.title ?? meta.title,
        headVersionId: meta.head,
        versionCount: meta.versions.length,
        sectionCount: summary.sectionCount,
        words: summary.words,
        annotationCount: annotations.filter((a) => a.versionId === meta.head).length,
        ready: Boolean(meta.readyAt),
        keepVersions: keepVersionsOf(meta),
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
      });
    }
    return docs;
  }

  function getDoc(slug) {
    const meta = requireMeta(slug);
    const summary = versionSummary(meta, resolveVersion(meta, meta.head));
    const annotations = readAnnotations(slug).annotations;
    return {
      slug: meta.slug,
      title: summary.title ?? meta.title,
      headVersionId: meta.head,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      ready: Boolean(meta.readyAt),
      readyAt: meta.readyAt ?? null,
      keepVersions: keepVersionsOf(meta),
      annotationCount: annotations.filter((a) => a.versionId === meta.head).length,
      versions: meta.versions.map((v) => ({
        id: v.id,
        baseId: v.baseId,
        createdAt: v.createdAt,
        note: v.note ?? null,
        isHead: v.id === meta.head,
        annotationCount: annotations.filter((a) => a.versionId === v.id).length,
      })),
    };
  }

  function getVersions(slug) {
    return getDoc(slug).versions;
  }

  /** Newest versions across every document, for the library's activity column. */
  function recentVersions(limit = 6) {
    const out = [];
    for (const meta of metas.values()) {
      for (const v of meta.versions) {
        out.push({
          slug: meta.slug,
          title: meta.title,
          versionId: v.id,
          baseId: v.baseId,
          isHead: v.id === meta.head,
          createdAt: v.createdAt,
          note: v.note ?? null,
        });
      }
    }
    out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return out.slice(0, limit);
  }

  function getContent(slug, versionId) {
    const meta = requireMeta(slug);
    return buildContent(meta, resolveVersion(meta, versionId));
  }

  function getSections(slug, versionId) {
    const meta = requireMeta(slug);
    const content = buildContent(meta, resolveVersion(meta, versionId));
    return { versionId: content.versionId, headVersionId: meta.head, isHead: content.isHead, sections: content.sections };
  }

  function getSection(slug, sectionId, versionId) {
    const meta = requireMeta(slug);
    const content = buildContent(meta, resolveVersion(meta, versionId));
    const section = findSection(content.sections, sectionId);
    if (!section) throw new HttpError(404, 'section_not_found', `No section "${sectionId}" in ${slug} ${content.versionId}`);
    return {
      versionId: content.versionId,
      isHead: content.isHead,
      section,
      source: sectionSource(content.markdown, section),
    };
  }

  function getAnnotations(slug, { versionId, status } = {}) {
    const meta = requireMeta(slug);
    const all = readAnnotations(slug).annotations;
    // `?version=` filters to that version; "head" (or "vN") resolves first. No version = every version.
    const resolvedId = versionId ? resolveVersion(meta, versionId).id : null;
    let list = resolvedId ? all.filter((a) => a.versionId === resolvedId) : all;
    if (status) list = list.filter((a) => a.status === status);
    return { annotations: list };
  }

  const ANNOTATION_MAX_COMMENT = 4000;

  function cleanComment(value) {
    const comment = typeof value === 'string' ? value.trim() : '';
    if (!comment) throw new HttpError(400, 'invalid_comment', 'A note needs a comment');
    if (comment.length > ANNOTATION_MAX_COMMENT) {
      throw new HttpError(400, 'invalid_comment', `Comments are limited to ${ANNOTATION_MAX_COMMENT} characters`);
    }
    return comment;
  }

  function cleanText(value, max) {
    return typeof value === 'string' ? value.slice(0, max) : '';
  }

  function nextAnnotationNumber(meta, annotations) {
    if (Number.isInteger(meta.nextAnnotation) && meta.nextAnnotation > 0) return meta.nextAnnotation;
    let max = 0;
    for (const a of annotations) {
      const m = /^a(\d+)$/.exec(a.id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max + 1;
  }

  /** Add a note to the current head version. Earlier versions are read-only. */
  function createAnnotation(slug, input = {}) {
    const meta = requireMeta(slug);
    const version = resolveVersion(meta, input.versionId ?? 'head');
    if (version.id !== meta.head) {
      throw new HttpError(409, 'version_not_head', 'Annotations can only be added to the current version');
    }
    const kind = input.kind === undefined ? 'range' : input.kind;
    if (kind !== 'range' && kind !== 'section') {
      throw new HttpError(400, 'invalid_annotation', 'kind must be "range" or "section"');
    }
    const comment = cleanComment(input.comment);

    let sectionId = null;
    let start = null;
    let end = null;
    let quote = '';
    if (kind === 'section') {
      sectionId = typeof input.sectionId === 'string' ? input.sectionId : '';
      const content = buildContent(meta, version);
      const section = findSection(content.sections, sectionId);
      if (!section) throw new HttpError(400, 'invalid_annotation', `No section "${sectionId}" in ${slug} ${version.id}`);
      if (Number.isInteger(input.start) && input.start >= 0) start = input.start;
      if (Number.isInteger(input.end) && input.end > 0) end = input.end;
      quote = cleanText(input.quote, 300) || section.title;
    } else {
      start = input.start;
      end = input.end;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
        throw new HttpError(400, 'invalid_annotation', 'A range annotation needs integer start and end with 0 <= start < end');
      }
      quote = cleanText(input.quote, ANNOTATION_MAX_COMMENT);
    }

    const data = readAnnotations(slug);
    const id = `a${nextAnnotationNumber(meta, data.annotations)}`;
    const now = iso();
    const annotation = {
      id,
      versionId: version.id,
      kind,
      sectionId,
      start,
      end,
      quote,
      prefix: cleanText(input.prefix, 80),
      suffix: cleanText(input.suffix, 80),
      comment,
      status: 'open',
      createdAt: now,
      updatedAt: now,
    };
    data.annotations.push(annotation);
    writeJson(annotationsPath(slug), data);
    meta.nextAnnotation = Number(id.slice(1)) + 1;
    writeJson(metaPath(slug), meta);
    return annotation;
  }

  function requireEditableAnnotation(slug, id) {
    const meta = requireMeta(slug);
    const data = readAnnotations(slug);
    const index = data.annotations.findIndex((a) => a.id === id);
    if (index === -1) throw new HttpError(404, 'annotation_not_found', `No annotation "${id}" in ${slug}`);
    const annotation = data.annotations[index];
    if (annotation.versionId !== meta.head) {
      throw new HttpError(409, 'annotation_locked', 'Annotations on an earlier version are read-only');
    }
    return { data, index, annotation };
  }

  function updateAnnotation(slug, id, input = {}) {
    const { data, annotation } = requireEditableAnnotation(slug, id);
    annotation.comment = cleanComment(input.comment);
    annotation.updatedAt = iso();
    writeJson(annotationsPath(slug), data);
    return annotation;
  }

  function deleteAnnotation(slug, id) {
    const { data, index } = requireEditableAnnotation(slug, id);
    data.annotations.splice(index, 1);
    writeJson(annotationsPath(slug), data);
    return { id };
  }

  function getReady(slug) {
    const meta = requireMeta(slug);
    const annotations = readAnnotations(slug).annotations;
    return {
      ready: Boolean(meta.readyAt),
      readyAt: meta.readyAt ?? null,
      headVersionId: meta.head,
      annotationCount: annotations.filter((a) => a.versionId === meta.head && a.status === 'open').length,
    };
  }

  function getEvents(slug) {
    requireMeta(slug);
    return { events: readEvents(slug).events };
  }

  /**
   * The reviewer hands the document to the agent: the head is waiting for
   * review. Idempotent — marking an already-ready head keeps the original
   * timestamp. Registering a version (reviewer edit, agent version or
   * rollback) clears it.
   */
  function markReady(slug, { versionId } = {}) {
    const meta = requireMeta(slug);
    const target = versionId === undefined || versionId === null || versionId === 'head' ? meta.head : String(versionId);
    if (target !== meta.head) {
      throw new HttpError(409, 'version_conflict', `Version "${target}" is not the current head "${meta.head}"`);
    }
    if (!meta.readyAt) {
      meta.readyAt = iso();
      writeJson(metaPath(slug), meta);
    }
    return getReady(slug);
  }

  /**
   * A version registered by an agent working outside this app: the next
   * snapshot on top of the head, with the agent's own note. The caller names
   * the base it worked from — a stale base is a 409, so a run that missed a
   * newer version never overwrites it. Clears the ready flag.
   */
  function registerAgentVersion(slug, { baseId, markdown, note } = {}) {
    const meta = requireMeta(slug);
    if (typeof baseId !== 'string' || !baseId.trim()) {
      throw new HttpError(400, 'invalid_version', 'A new version needs baseId — the head version it was generated from');
    }
    if (baseId !== meta.head) {
      throw new HttpError(409, 'version_conflict', `Base version "${baseId}" is not the current head "${meta.head}"`);
    }
    if (typeof markdown !== 'string' || !markdown.trim()) {
      throw new HttpError(400, 'invalid_markdown', 'A new version needs markdown content');
    }
    if (markdown.length > MAX_AGENT_MARKDOWN) {
      throw new HttpError(422, 'cannot_register', `The markdown is too long (${MAX_AGENT_MARKDOWN} characters max)`);
    }
    let cleanNote = null;
    if (note !== undefined && note !== null) {
      if (typeof note !== 'string') throw new HttpError(400, 'invalid_note', 'The note must be text');
      const trimmed = note.trim();
      if (trimmed) cleanNote = trimmed.length > MAX_NOTE ? `${trimmed.slice(0, MAX_NOTE - 1)}…` : trimmed;
    }
    if (markdown === readVersionMarkdown(slug, meta.head)) {
      throw new HttpError(422, 'cannot_register', 'The new version is identical to the current head');
    }
    return registerVersion(slug, { baseId, markdown, note: cleanNote });
  }

  /**
   * Move the head back to an earlier version and record why. The rejected
   * version keeps its snapshot and its notes — it is the evidence the next
   * run reads. Nothing is deleted; the next version registered after a
   * rollback continues the numbering (vN+1) on top of the restored head.
   */
  function rollback(slug, { versionId, toVersionId, reason } = {}) {
    const meta = requireMeta(slug);
    const from = versionId === undefined || versionId === null || versionId === 'head' ? meta.head : String(versionId);
    if (from !== meta.head) {
      throw new HttpError(409, 'version_conflict', `Version "${from}" is not the current head "${meta.head}"`);
    }
    if (typeof toVersionId !== 'string' || !toVersionId.trim()) {
      throw new HttpError(400, 'invalid_rollback', 'A rollback needs toVersionId — the version to make current again');
    }
    const target = resolveVersion(meta, toVersionId.trim());
    if (target.id === meta.head) {
      throw new HttpError(422, 'cannot_rollback', `Version "${target.id}" is already the current head`);
    }
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new HttpError(400, 'invalid_reason', 'A rollback needs a reason — the next run reads it');
    }
    const why = reason.trim();
    if (why.length > MAX_REASON) {
      throw new HttpError(422, 'invalid_reason', `The reason is too long (${MAX_REASON} characters max)`);
    }
    const rejected = resolveVersion(meta, meta.head);
    const events = readEvents(slug).events;
    const lastAt = Date.parse(events[events.length - 1]?.at ?? '') || 0;
    const at = new Date(Math.max(Date.now(), lastAt + 1)).toISOString();
    const markdown = readVersionMarkdown(slug, target.id);
    meta.head = target.id;
    meta.title = versionSummary(meta, target).title ?? meta.title;
    meta.updatedAt = at;
    meta.readyAt = null;
    writeJson(metaPath(slug), meta);
    fs.writeFileSync(mirrorPath(meta.sourceFile), markdown);
    const event = {
      id: `e${events.length + 1}`,
      type: 'rollback',
      at,
      from: rejected.id,
      fromNote: rejected.note ?? null,
      to: target.id,
      reason: why,
      by: 'reviewer',
    };
    writeJson(eventsPath(slug), { events: [...events, event] });
    return { event, doc: getDoc(slug) };
  }

  /** The last few rollbacks (newest first) — the record the next agent run reads. */
  function getRejections(slug, limit = REJECTION_LIMIT) {
    requireMeta(slug);
    const events = readEvents(slug).events.filter((e) => e.type === 'rollback');
    return {
      rejections: events
        .slice(-limit)
        .reverse()
        .map((e) => ({
          id: e.id,
          at: e.at,
          rejectedVersionId: e.from,
          rejectedNote: e.fromNote ?? null,
          restoredVersionId: e.to,
          reason: e.reason,
        })),
    };
  }

  /**
   * Append a new version on top of the current head. Only the store (and, from
   * the version-workflow step on, the API) calls this — there is no read route
   * that mutates anything.
   */
  function registerVersion(slug, { baseId, markdown, note = null } = {}) {
    const meta = requireMeta(slug);
    if (baseId !== meta.head) {
      throw new HttpError(409, 'version_conflict', `Base version "${baseId}" is not the current head "${meta.head}"`);
    }
    if (typeof markdown !== 'string' || !markdown.trim()) {
      throw new HttpError(400, 'invalid_markdown', 'A new version needs markdown content');
    }
    const id = takeVersionNumber(meta);
    fs.mkdirSync(versionsDir(slug), { recursive: true });
    fs.writeFileSync(versionPath(slug, id), markdown);
    // Keep creation times strictly increasing so history and the activity column sort stably.
    const lastAt = Date.parse(meta.versions[meta.versions.length - 1]?.createdAt ?? '') || 0;
    const now = new Date(Math.max(Date.now(), lastAt + 1)).toISOString();
    const parsed = renderMarkdown(markdown, { omitTitle: true });
    rememberParsed(slug, id, parsed);
    const version = { id, baseId: meta.head, createdAt: now, note, summary: summarize(parsed) };
    meta.versions.push(version);
    meta.head = id;
    meta.updatedAt = now;
    meta.readyAt = null;
    meta.title = parsed.title ?? meta.title;
    const { pruned, notesRemoved } = pruneVersions(meta);
    writeJson(metaPath(slug), meta);
    fs.writeFileSync(mirrorPath(meta.sourceFile), markdown);
    return { version, doc: getDoc(slug), pruned, notesRemoved };
  }

  /**
   * Remove the text selected at [start, end) from the head version and register
   * the result as the next version. The selection is in the reader's rendered
   * text offsets; applyDeletion maps it back onto the markdown source.
   */
  function deleteText(slug, { versionId, start, end } = {}) {
    const meta = requireMeta(slug);
    const target = versionId === undefined || versionId === null || versionId === 'head' ? meta.head : String(versionId);
    if (target !== meta.head) {
      throw new HttpError(409, 'version_conflict', `Version "${target}" is not the current head "${meta.head}"`);
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
      throw new HttpError(400, 'invalid_deletion', 'A deletion needs integer start and end offsets, with 0 <= start < end');
    }
    const markdown = readVersionMarkdown(slug, meta.head);
    let result;
    try {
      result = applyDeletion(markdown, { start, end });
    } catch (err) {
      if (err instanceof DeletionError) throw new HttpError(422, 'cannot_delete', err.message);
      throw err;
    }
    const quote = result.quote;
    const { version, doc, pruned, notesRemoved } = registerVersion(slug, { baseId: meta.head, markdown: result.markdown, note: deletionNote(quote) });
    return {
      version,
      doc,
      pruned,
      notesRemoved,
      deletion: { fromVersionId: version.baseId, toVersionId: version.id, start, end, quote },
    };
  }

  /**
   * Replace the text selected at [start, end) in the head version with `text`
   * and register the result as the next version.
   */
  function updateText(slug, { versionId, start, end, text } = {}) {
    const meta = requireMeta(slug);
    const target = versionId === undefined || versionId === null || versionId === 'head' ? meta.head : String(versionId);
    if (target !== meta.head) {
      throw new HttpError(409, 'version_conflict', `Version "${target}" is not the current head "${meta.head}"`);
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
      throw new HttpError(400, 'invalid_update', 'An update needs integer start and end offsets, with 0 <= start < end');
    }
    if (typeof text !== 'string') {
      throw new HttpError(400, 'invalid_update', 'An update needs a text replacement');
    }
    if (text.trim().length === 0) {
      throw new HttpError(422, 'cannot_update', 'The replacement text is empty — use Delete mode to remove a passage.');
    }
    if (text.length > MAX_UPDATE_TEXT) {
      throw new HttpError(422, 'cannot_update', `The replacement text is too long (${MAX_UPDATE_TEXT} characters max).`);
    }
    const markdown = readVersionMarkdown(slug, meta.head);
    let result;
    try {
      result = applyUpdate(markdown, { start, end, text });
    } catch (err) {
      if (err instanceof UpdateError) throw new HttpError(422, 'cannot_update', err.message);
      throw err;
    }
    const { version, doc, pruned, notesRemoved } = registerVersion(slug, {
      baseId: meta.head,
      markdown: result.markdown,
      note: updateNote(result.quote, result.text),
    });
    return {
      version,
      doc,
      pruned,
      notesRemoved,
      update: {
        fromVersionId: version.baseId,
        toVersionId: version.id,
        start,
        end,
        quote: result.quote,
        text: result.text,
      },
    };
  }

  /**
   * Edit mode, step one: apply one delete or update to the draft `markdown` in
   * memory and hand back the new markdown with its rendered form, sections and
   * history note. Nothing is written and no version is made — the reviewer can
   * stack as many of these as they like and commit the result as one version.
   */
  function previewEdit(slug, { markdown, kind, start, end, text } = {}) {
    requireMeta(slug);
    // Raw markdown mode: `markdown` is the whole new source and replaces the
    // draft as-is — rendered back so the reader can show it as a staged draft.
    if (kind === 'markdown') {
      if (typeof markdown !== 'string') {
        throw new HttpError(400, 'invalid_edit', 'A markdown preview needs the markdown text');
      }
      if (!markdown.trim()) {
        throw new HttpError(422, 'cannot_update', 'The markdown is empty — a document needs content.');
      }
      if (markdown.length > MAX_DOC_MARKDOWN) {
        throw new HttpError(422, 'cannot_edit', `The markdown is too long (${MAX_DOC_MARKDOWN} characters max)`);
      }
      const parsed = renderMarkdown(markdown, { omitTitle: true });
      return {
        slug,
        kind: 'markdown',
        markdown,
        html: parsed.html,
        title: parsed.title ?? null,
        titleSection: parsed.titleSection,
        sections: parsed.sections,
        words: parsed.words,
        lineCount: parsed.lineCount,
        quote: null,
        text: null,
        note: 'Edited the markdown source',
      };
    }
    if (typeof markdown !== 'string' || !markdown.trim()) {
      throw new HttpError(400, 'invalid_edit', 'An edit preview needs the markdown it applies to');
    }
    if (markdown.length > MAX_DOC_MARKDOWN) {
      throw new HttpError(422, 'cannot_edit', `The markdown is too long (${MAX_DOC_MARKDOWN} characters max)`);
    }
    if (kind !== 'delete' && kind !== 'update') {
      throw new HttpError(400, 'invalid_edit', 'kind must be "delete", "update" or "markdown"');
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
      throw new HttpError(400, 'invalid_edit', 'An edit needs integer start and end offsets, with 0 <= start < end');
    }
    if (kind === 'update') {
      if (typeof text !== 'string') {
        throw new HttpError(400, 'invalid_update', 'An update needs a text replacement');
      }
      if (text.trim().length === 0) {
        throw new HttpError(422, 'cannot_update', 'The replacement text is empty — use Delete mode to remove a passage.');
      }
      if (text.length > MAX_UPDATE_TEXT) {
        throw new HttpError(422, 'cannot_update', `The replacement text is too long (${MAX_UPDATE_TEXT} characters max).`);
      }
    }
    let nextMarkdown;
    let quote;
    let nextText = null;
    try {
      if (kind === 'delete') {
        const result = applyDeletion(markdown, { start, end });
        nextMarkdown = result.markdown;
        quote = result.quote;
      } else {
        const result = applyUpdate(markdown, { start, end, text });
        nextMarkdown = result.markdown;
        quote = result.quote;
        nextText = result.text;
      }
    } catch (err) {
      if (err instanceof DeletionError) throw new HttpError(422, 'cannot_delete', err.message);
      if (err instanceof UpdateError) throw new HttpError(422, 'cannot_update', err.message);
      throw err;
    }
    const parsed = renderMarkdown(nextMarkdown, { omitTitle: true });
    return {
      slug,
      kind,
      markdown: nextMarkdown,
      html: parsed.html,
      title: parsed.title ?? null,
      titleSection: parsed.titleSection,
      sections: parsed.sections,
      words: parsed.words,
      lineCount: parsed.lineCount,
      quote,
      text: nextText,
      note: kind === 'delete' ? deletionNote(quote) : updateNote(quote, nextText),
    };
  }

  /**
   * Edit mode, step two: the whole staged session (any number of deletes and
   * updates, already applied to `markdown` by previews) lands as one version on
   * top of the head. Refused like an agent version when the base is stale or the
   * markdown is identical to the head.
   */
  function commitEdits(slug, { baseId, markdown, note } = {}) {
    const meta = requireMeta(slug);
    if (typeof baseId !== 'string' || !baseId.trim()) {
      throw new HttpError(400, 'invalid_version', 'A commit needs baseId — the head version it was built on');
    }
    if (baseId !== meta.head) {
      throw new HttpError(409, 'version_conflict', `Base version "${baseId}" is not the current head "${meta.head}"`);
    }
    if (typeof markdown !== 'string' || !markdown.trim()) {
      throw new HttpError(400, 'invalid_markdown', 'A commit needs markdown content');
    }
    if (markdown.length > MAX_DOC_MARKDOWN) {
      throw new HttpError(422, 'cannot_commit', `The markdown is too long (${MAX_DOC_MARKDOWN} characters max)`);
    }
    let cleanNote = null;
    if (note !== undefined && note !== null) {
      if (typeof note !== 'string') throw new HttpError(400, 'invalid_note', 'The note must be text');
      const trimmed = note.trim();
      if (trimmed) cleanNote = trimmed.length > MAX_NOTE ? `${trimmed.slice(0, MAX_NOTE - 1)}…` : trimmed;
    }
    if (markdown === readVersionMarkdown(slug, meta.head)) {
      throw new HttpError(422, 'cannot_commit', 'The commit is identical to the current head');
    }
    return registerVersion(slug, { baseId, markdown, note: cleanNote });
  }

  return {
    init,
    listDocs,
    getDoc,
    getVersions,
    recentVersions,
    getContent,
    getSections,
    getSection,
    getAnnotations,
    createAnnotation,
    updateAnnotation,
    deleteAnnotation,
    getReady,
    getEvents,
    markReady,
    registerVersion,
    registerAgentVersion,
    rollback,
    getRejections,
    deleteText,
    updateText,
    previewEdit,
    commitEdits,
    createDocument,
    deleteDocument,
    deleteVersion,
    setKeepVersions,
    warnings,
  };
}
