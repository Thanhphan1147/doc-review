import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: false, linkify: true, typographer: false });

// External links open in a new tab; in-document links stay in place.
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const href = token.attrGet('href') || '';
  if (/^https?:\/\//i.test(href)) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer');
  }
  return self.renderToken(tokens, idx, options);
};

/**
 * Give every data cell its column's header as `data-label`, so the phone layout
 * can stack a row as labelled cards ("Parameter: st, Required: Yes, …") instead
 * of squeezing the table into a sideways scroll.
 */
function labelTableCells(tokens, start) {
  let depth = 0;
  let end = tokens.length;
  for (let i = start; i < tokens.length; i++) {
    if (tokens[i].type === 'table_open') depth += 1;
    else if (tokens[i].type === 'table_close') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const headers = [];
  let inHead = false;
  for (let i = start + 1; i < end; i++) {
    const t = tokens[i];
    if (t.type === 'thead_open') {
      inHead = true;
      continue;
    }
    if (t.type === 'thead_close') {
      inHead = false;
      continue;
    }
    if (inHead && t.type === 'th_open') {
      const inline = tokens[i + 1];
      const raw =
        inline && inline.type === 'inline'
          ? md.renderer.renderInlineAsText(inline.children, md.options, {})
          : '';
      headers.push(raw.replace(/\s+/g, ' ').trim());
    }
  }
  if (!headers.some(Boolean)) return;
  let col = 0;
  for (let i = start + 1; i < end; i++) {
    const t = tokens[i];
    if (t.type === 'tr_open') {
      col = 0;
    } else if (t.type === 'td_open') {
      const label = headers[col];
      if (label) t.attrSet('data-label', label);
      col += 1;
    }
  }
}

// Tables live in their own frame; on phones they become stacked cards (see
// app.css), and on wider screens the frame is the fallback scroll box.
md.renderer.rules.table_open = (tokens, idx) => {
  const t = tokens[idx];
  labelTableCells(tokens, idx);
  const extra = ['data-line', 'data-section']
    .map((k) => (t.attrGet(k) ? ` ${k}="${t.attrGet(k)}"` : ''))
    .join('');
  return `<div class="table-wrap"${extra}><table>\n`;
};
md.renderer.rules.table_close = () => '</table></div>\n';

/**
 * Blank out a leading YAML front matter block so markdown-it never sees it,
 * keeping every line number identical to the source file.
 */
function parseFrontMatter(src) {
  const lines = src.split('\n');
  if (lines.length < 2 || lines[0].trimEnd() !== '---') return { body: src, hasFrontMatter: false };
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trimEnd();
    if (t === '---' || t === '...') {
      close = i;
      break;
    }
  }
  if (close === -1) return { body: src, hasFrontMatter: false };
  const body = lines.map((line, i) => (i <= close ? ' '.repeat(line.length) : line)).join('\n');
  return { body, hasFrontMatter: true, endLine: close + 1 };
}

export function slugify(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function cleanTitle(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

export function flattenSections(tree, out = []) {
  for (const s of tree) {
    out.push(s);
    flattenSections(s.children, out);
  }
  return out;
}

export function findSection(tree, id) {
  for (const s of tree) {
    if (s.id === id) return s;
    const hit = findSection(s.children, id);
    if (hit) return hit;
  }
  return null;
}

function countWords(text) {
  const m = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return m ? m.length : 0;
}

/**
 * Parse a markdown source into a render-ready shape:
 *   html          rendered blocks, top-level blocks carrying data-line / data-section
 *   sections      heading tree (sections run until the next heading of same or higher level)
 *   titleSection  the leading H1 section, if the document opens with one
 *   title         the document title (the leading H1's text), or null
 *
 * With omitTitle (the default) the leading H1 block is left out of `html` —
 * the reader shows it as the page title and stamps the same data attributes on it.
 */
export function renderMarkdown(source, { omitTitle = true } = {}) {
  const markdown = String(source).replace(/\r\n?/g, '\n');
  const { body } = parseFrontMatter(markdown);
  const tokens = md.parse(body, {});
  const lineCount = markdown.split('\n').length;

  // 1. Collect heading tokens.
  const heads = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'heading_open' || t.level !== 0 || !t.map) continue;
    const inline = tokens[i + 1];
    const raw = inline && inline.type === 'inline'
      ? md.renderer.renderInlineAsText(inline.children, md.options, {})
      : '';
    heads.push({
      tokenIndex: i,
      level: Number(t.tag.slice(1)),
      title: cleanTitle(raw),
      startLine: t.map[0],
      endLine: t.map[1],
      id: '',
      parentId: null,
      path: [],
      isTitle: false,
      children: [],
    });
  }

  // 2. Section ranges: until the next heading of the same or higher level.
  for (let i = 0; i < heads.length; i++) {
    let end = lineCount;
    for (let j = i + 1; j < heads.length; j++) {
      if (heads[j].level <= heads[i].level) {
        end = heads[j].startLine;
        break;
      }
    }
    heads[i].endLine = end;
  }

  // 3. Identity and tree.
  const usedIds = new Map();
  const roots = [];
  const stack = [];
  for (const h of heads) {
    const base = slugify(h.title) || 'section';
    const n = (usedIds.get(base) || 0) + 1;
    usedIds.set(base, n);
    h.id = n === 1 ? base : `${base}-${n}`;
    while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop();
    if (stack.length) {
      const parent = stack[stack.length - 1];
      h.parentId = parent.id;
      h.path = [...parent.path, h.title];
      parent.children.push(h);
    } else {
      h.path = [h.title];
      roots.push(h);
    }
    stack.push(h);
  }
  const titleSection = heads.length && heads[0].level === 1 ? heads[0] : null;
  if (titleSection) titleSection.isTitle = true;

  // 4. Attach source anchors to top-level blocks and drop the title heading when asked.
  const skip = new Set();
  if (omitTitle && titleSection) {
    const ti = titleSection.tokenIndex;
    for (let k = ti; k < tokens.length; k++) {
      skip.add(k);
      if (tokens[k].type === 'heading_close') break;
    }
  }
  const byStartLine = new Map(heads.map((h) => [h.startLine, h]));
  const rendered = [];
  let current = omitTitle && titleSection ? titleSection : null;
  for (let i = 0; i < tokens.length; i++) {
    if (skip.has(i)) continue;
    const t = tokens[i];
    rendered.push(t);
    if (t.level !== 0 || !t.map) continue;
    const isBlockStart =
      t.nesting >= 0 &&
      (t.type.endsWith('_open') || t.type === 'fence' || t.type === 'code_block' || t.type === 'html_block' || t.type === 'hr');
    if (!isBlockStart) continue;
    t.attrSet('data-line', `${t.map[0]}-${t.map[1]}`);
    if (t.type === 'heading_open') {
      const heading = byStartLine.get(t.map[0]);
      if (heading) {
        current = heading;
        t.attrSet('data-section', heading.id);
        t.attrSet('id', `sec-${heading.id}`);
      }
    } else if (current) {
      t.attrSet('data-section', current.id);
    }
  }

  const html = md.renderer.render(rendered, md.options, {});
  const plain = tokens.filter((t) => t.type === 'inline').map((t) => t.content).join(' ');

  const publicSection = (s) => ({
    id: s.id,
    level: s.level,
    title: s.title,
    path: s.path,
    startLine: s.startLine,
    endLine: s.endLine,
    parentId: s.parentId,
    isTitle: s.isTitle,
    children: s.children.map(publicSection),
  });
  const sections = roots.map(publicSection);

  return {
    markdown,
    html,
    sections,
    titleSection: titleSection
      ? {
          id: titleSection.id,
          level: titleSection.level,
          title: titleSection.title,
          path: titleSection.path,
          startLine: titleSection.startLine,
          endLine: titleSection.endLine,
        }
      : null,
    title: titleSection ? titleSection.title : null,
    lineCount,
    words: countWords(plain),
  };
}

export function sectionSource(markdown, section) {
  const normalized = String(markdown).replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  return lines.slice(section.startLine, Math.min(section.endLine, lines.length)).join('\n');
}
