import fs from 'node:fs';
import path from 'node:path';
import { renderMarkdown, flattenSections, findSection, sectionSource, slugify } from './markdown.js';

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const VERSION_ID = /^v([1-9][0-9]*)$/;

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

  function buildContent(meta, version) {
    const markdown = readVersionMarkdown(meta.slug, version.id);
    const parsed = renderMarkdown(markdown, { omitTitle: true });
    return {
      slug: meta.slug,
      versionId: version.id,
      headVersionId: meta.head,
      isHead: version.id === meta.head,
      baseId: version.baseId,
      createdAt: version.createdAt,
      note: version.note ?? null,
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
    const now = iso();
    const meta = {
      slug,
      title: parsed.title ?? humanize(slug),
      sourceFile: fileName,
      createdAt: now,
      updatedAt: now,
      head: 'v1',
      readyAt: null,
      versions: [{ id: 'v1', baseId: null, createdAt: now, note: null }],
    };
    fs.mkdirSync(versionsDir(slug), { recursive: true });
    fs.writeFileSync(versionPath(slug, 'v1'), markdown);
    writeJson(metaPath(slug), meta);
    writeJson(annotationsPath(slug), { annotations: [] });
    writeJson(eventsPath(slug), { events: [] });
    metas.set(slug, meta);
    return meta;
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
    return warnings;
  }

  function listDocs() {
    const docs = [];
    for (const meta of [...metas.values()].sort((a, b) => a.title.localeCompare(b.title))) {
      const head = resolveVersion(meta, meta.head);
      const content = buildContent(meta, head);
      const annotations = readAnnotations(meta.slug).annotations;
      docs.push({
        slug: meta.slug,
        title: content.title,
        headVersionId: meta.head,
        versionCount: meta.versions.length,
        sectionCount: flattenSections(content.sections).filter((s) => !s.isTitle).length,
        words: content.words,
        annotationCount: annotations.filter((a) => a.versionId === meta.head).length,
        ready: Boolean(meta.readyAt),
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
      });
    }
    return docs;
  }

  function getDoc(slug) {
    const meta = requireMeta(slug);
    const content = buildContent(meta, resolveVersion(meta, meta.head));
    const annotations = readAnnotations(slug).annotations;
    return {
      slug: meta.slug,
      title: content.title,
      headVersionId: meta.head,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      ready: Boolean(meta.readyAt),
      readyAt: meta.readyAt ?? null,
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
    let list = all;
    if (versionId && versionId !== 'head') {
      list = list.filter((a) => a.versionId === resolveVersion(meta, versionId).id);
    }
    if (status) list = list.filter((a) => a.status === status);
    return { annotations: list };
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
    const id = `v${nextVersionNumber(meta)}`;
    fs.mkdirSync(versionsDir(slug), { recursive: true });
    fs.writeFileSync(versionPath(slug, id), markdown);
    // Keep creation times strictly increasing so history and the activity column sort stably.
    const lastAt = Date.parse(meta.versions[meta.versions.length - 1]?.createdAt ?? '') || 0;
    const now = new Date(Math.max(Date.now(), lastAt + 1)).toISOString();
    const version = { id, baseId: meta.head, createdAt: now, note };
    meta.versions.push(version);
    meta.head = id;
    meta.updatedAt = now;
    meta.readyAt = null;
    meta.title = renderMarkdown(markdown, { omitTitle: true }).title ?? meta.title;
    writeJson(metaPath(slug), meta);
    fs.writeFileSync(mirrorPath(meta.sourceFile), markdown);
    return { version, doc: getDoc(slug) };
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
    getReady,
    getEvents,
    registerVersion,
    warnings,
  };
}
