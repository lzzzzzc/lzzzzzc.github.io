import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { parse, postprocess, preprocess } from 'micromark';
import { gfm } from 'micromark-extension-gfm';
import { parseFragment } from 'parse5';

export const documentId = /^[0-9]{14}-[a-z0-9]{7}$/;
const sourcePath = /^(?:\/[0-9]{14}-[a-z0-9]{7})+\.sy$/;

export function siyuanClient() {
  const base = new URL(process.env.SIYUAN_URL || 'http://127.0.0.1:6806');
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)
      || base.username || base.password) throw new Error('SiYuan URL must use local HTTP.');

  async function request(endpoint, body) {
    const headers = { 'Content-Type': 'application/json' };
    const token = process.env.SIYUAN_TOKEN;
    if (token) headers.Authorization = `Token ${token}`;
    return fetch(new URL(endpoint, base), {
      method: 'POST', headers, body: JSON.stringify(body), redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  }

  async function json(endpoint, body) {
    const response = await request(endpoint, body);
    if (!response.ok) throw new Error(`${endpoint} returned HTTP ${response.status}.`);
    const result = await response.json();
    if (result.code !== 0) throw new Error(`${endpoint} returned SiYuan code ${result.code}.`);
    return result.data;
  }

  async function file(path) {
    const response = await request('/api/file/getFile', { path });
    if (response.status === 404) return null;
    if (response.status === 202) {
      const result = await response.json();
      if (result.code === 404) return null;
      throw new Error(`File request returned SiYuan code ${result.code}.`);
    }
    if (!response.ok) throw new Error(`File request returned HTTP ${response.status}.`);
    return Buffer.from(await response.arrayBuffer());
  }

  async function documents(id) {
    if (id && !documentId.test(id)) throw new Error('Invalid SiYuan document ID.');
    const found = [];
    let after = '';
    for (;;) {
      const page = await json('/api/query/sql', {
        mode: 'readonly',
        stmt: `SELECT id, box, path FROM blocks WHERE type = 'd' AND id > '${after}'
          ${id ? `AND id = '${id}'` : "AND instr(' ' || coalesce(tag, '') || ' ', ' #blog# ') > 0"}
          ORDER BY id LIMIT 100`,
      });
      if (!Array.isArray(page) || page.some((row) => !documentId.test(row.id))) {
        throw new Error('Unexpected response from the SiYuan document index.');
      }
      found.push(...page);
      if (page.length < 100) return found;
      after = page.at(-1).id;
    }
  }

  return { json, file, documents };
}

function walk(node, children, visit) {
  visit(node);
  for (const child of node[children] ?? []) walk(child, children, visit);
}

function checkSource(raw, id, requireTag) {
  const tree = JSON.parse(raw.toString('utf8'));
  if (tree.Type !== 'NodeDocument' || tree.ID !== id || typeof tree.Properties?.title !== 'string') {
    throw new Error('Could not validate the original SiYuan document.');
  }
  const tags = (tree.Properties.tags || '').split(',').map((tag) => tag.trim()).filter(Boolean);
  if (requireTag && !tags.includes('blog')) throw new Error('The document no longer has the blog tag.');
  let math = false;
  walk(tree, 'Children', (node) => {
    const marks = (node.TextMarkType || '').split(' ');
    if (['NodeBlockRef', 'NodeBlockQueryEmbed', 'NodeAttributeView', 'NodeWidget', 'NodeFileAnnotationRef'].includes(node.Type)
        || marks.some((mark) => ['block-ref', 'file-annotation-ref'].includes(mark))
        || node.TextMarkBlockRefID || /^siyuan:/i.test(node.TextMarkAHref ?? '')) {
      throw new Error('Contains a SiYuan reference, annotation, or embedded content.');
    }
    if (['NodeMathBlock', 'NodeInlineMath'].includes(node.Type) || marks.includes('inline-math')) math = true;
  });
  return { title: tree.Properties.title, tags: [...new Set(tags.filter((tag) => tag !== 'blog'))].sort(), math };
}

function encodeSegment(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.codePointAt(0).toString(16)}`);
}

function publicAsset(url) {
  if (/^(?:siyuan:|file:|https?:\/\/(?:localhost|127\.[\d.]+|\[::1\])(?=[:/]|$))/i.test(url)) {
    throw new Error('Contains a SiYuan or local file link.');
  }
  const match = /^(?:\/|\.\/)?assets\/([^?#]+)(.*)$/is.exec(url);
  if (!match) return null;
  const parts = match[1].split('/').map(decodeURIComponent);
  if (parts.some((part) => !part || part.startsWith('.') || /[<>:"\\|?*\/\x00-\x1f]/.test(part))) {
    throw new Error('Contains an invalid SiYuan attachment path.');
  }
  const source = `assets/${parts.join('/')}`;
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
  const name = parts.at(-1).replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/[. ]+$/, '');
  const ext = posix.extname(name);
  const filename = `${hash}-${Array.from(name.slice(0, name.length - ext.length)).slice(0, 60).join('')}${ext.slice(0, 16)}`;
  return { source, filename, suffix: match[2] };
}

function collectMarkdown(body, id, math) {
  const ast = fromMarkdown(body, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const references = new Set();
  walk(ast, 'children', (node) => {
    if (node.type === 'linkReference' || node.type === 'imageReference') references.add(node.identifier);
    if (node.type === 'text' && /(?<!\\)\$\$[\s\S]*?\$\$|(?<![\\$])\$[^\s$][^\n$]*?\$/.test(node.value)) math = true;
  });

  const destinations = new Map();
  const events = postprocess(parse({ extensions: [gfm()] }).document().write(preprocess()(body, 'utf8', true)));
  for (const [event, token] of events) {
    if (event === 'exit' && ['resourceDestinationString', 'definitionDestinationString'].includes(token.type)) {
      destinations.set(token.start.offset, token.end.offset);
    }
  }

  const assets = new Map();
  const edits = [];
  function rewrite(url, start, end, html = false) {
    const asset = publicAsset(url);
    if (!asset) return;
    assets.set(asset.source, asset.filename);
    const path = `/media/siyuan/${id}/${encodeSegment(asset.filename)}`;
    const suffix = html ? asset.suffix.replaceAll('&', '&amp;').replaceAll('"', '&quot;') : asset.suffix;
    edits.push({ start, end, value: html ? `"${path}${suffix}"` : `${path}${suffix}` });
  }

  walk(ast, 'children', (node) => {
    // Shiro renders the post title as H1. Shift only SiYuan's Markdown
    // heading markers, using the same source offsets as the asset edits.
    if (node.type === 'heading' && node.depth < 6) {
      const start = node.position.start.offset;
      if (body[start] === '#') edits.push({ start, end: start, value: '#' });
    }
    if (['link', 'image', 'definition'].includes(node.type)) {
      const asset = publicAsset(node.url);
      if (node.type === 'definition' && !references.delete(node.identifier)) return;
      if (!asset) return;
      const start = node.position.start.offset;
      const end = node.position.end.offset;
      const labelEnd = node.children?.at(-1)?.position.end.offset ?? start;
      // The outer link destination follows any inline image and ends before the title.
      const matches = [...destinations].filter(([from, to]) => from >= labelEnd && to <= end);
      if (!matches.length) throw new Error('Could not locate an attachment link in Markdown.');
      rewrite(node.url, ...matches.at(-1));
    }
    if (node.type !== 'html') return;
    const offset = node.position.start.offset;
    if (body.slice(offset, node.position.end.offset) !== node.value && /assets\//i.test(node.value)) {
      throw new Error('Could not locate an attachment in multiline HTML.');
    }
    walk(parseFragment(node.value, { sourceCodeLocationInfo: true }), 'childNodes', (element) => {
      for (const attr of element.attrs ?? []) {
        if (attr.name === 'srcset' && /(?:^|[\s,])(?:\.\/|\/)?assets\//i.test(attr.value)) {
          throw new Error('Contains an attachment in an unsupported HTML srcset.');
        }
        if (!['href', 'src', 'poster', 'data'].includes(attr.name)) continue;
        const location = element.sourceCodeLocation?.attrs?.[attr.name];
        if (!location || !publicAsset(attr.value)) continue;
        const value = /=[\t\n\r ]*/.exec(node.value.slice(location.startOffset, location.endOffset));
        if (value) rewrite(attr.value, offset + location.startOffset + value.index + value[0].length,
          offset + location.endOffset, true);
      }
    });
  });

  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    body = body.slice(0, edit.start) + edit.value + body.slice(edit.end);
  }
  return { body, assets, math };
}

export async function readArticle(api, row, requireTag) {
  const { box, id, path } = row;
  if (!documentId.test(box) || !sourcePath.test(path) || posix.basename(path) !== `${id}.sy`) {
    throw new Error('Invalid SiYuan document path.');
  }
  const source = `/data/${box}${path}`;
  const original = await api.file(source);
  if (!original) throw new Error('The source document is missing.');
  const meta = checkSource(original, id, requireTag);
  const result = await api.json('/api/export/exportMdContent', {
    id, addTitle: false, yfm: false, headingNumber: false, refMode: 3, embedMode: 1,
  });
  if (typeof result?.content !== 'string') throw new Error('SiYuan returned no Markdown.');
  const markdown = result.content.replace(/\r\n?/g, '\n').trimEnd();
  const { body, assets, math } = collectMarkdown(markdown, id, meta.math);
  const files = new Map();
  for (const [relative, name] of assets) {
    const directories = new Set([posix.dirname(source), `/data/${box}`, '/data']);
    let bytes;
    for (const dir of directories) {
      bytes = await api.file(`${dir}/${relative}`);
      if (bytes) break;
    }
    if (!bytes) throw new Error(`Missing attachment: ${relative}`);
    files.set(name, bytes);
  }
  const current = await api.file(source);
  if (!current?.equals(original)) throw new Error('The document changed during export; retrying on the next run.');
  return { id, source, original, ...meta, body, math, files };
}
