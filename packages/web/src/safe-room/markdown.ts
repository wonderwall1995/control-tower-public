import { marked } from 'marked';
import { findIds, resolveHref, resolveId, resolveWiki, slug, tagsOf, TAG, WIKI, wikiParts, type Target } from '@control-tower/shared/safe-room/links.ts';

type Piece = { index: number; length: number; node: () => Node };

function noteLink(target: Target | null, label: string, missing?: string): HTMLElement {
  const a = document.createElement('a');
  a.textContent = label;
  a.href = '#';
  if (target) { a.dataset.note = target.path; if (target.anchor) a.dataset.anchor = target.anchor; }
  else { a.className = 'sr-unresolved'; a.title = `없는 문서: ${missing ?? label}`; }
  return a;
}

const BLOCKED = 'script, style, iframe, frame, object, embed, link, meta, base, form';

/** Whether the browser would ask another server for this address; read by its own URL parser, which also takes odd spellings of //host. */
function isRemote(src: string): boolean {
  try { const url = new URL(src, location.href); return url.origin !== 'null' && url.origin !== location.origin; } catch { return false; }
}

/** Notes may carry raw HTML: drop active elements, event handlers and script URLs before it reaches the page. */
function sanitize(body: HTMLElement): void {
  for (const el of body.querySelectorAll(BLOCKED)) el.remove();
  // Opening a note must not call other servers: a remote picture becomes a link to it.
  for (const el of body.querySelectorAll('img, video, audio, source, image, use, input, [background]')) {
    const src = el.getAttribute('src') ?? el.getAttribute('srcset') ?? el.getAttribute('poster') ?? el.getAttribute('background') ?? el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? '';
    for (const name of ['srcset', 'poster', 'background']) el.removeAttribute(name);
    if (!isRemote(src)) continue;
    const a = document.createElement('a');
    a.href = src.trim(); a.textContent = `외부 이미지: ${el.getAttribute('alt') || src.trim()}`;
    el.replaceWith(a);
  }
  for (const el of body.querySelectorAll('*')) for (const attr of [...el.attributes]) {
    // style could cover the whole page; on 4310 the CSP blocks it too, on the dev page nothing else does.
    if (attr.name.startsWith('on') || attr.name === 'style' || (['href', 'src', 'xlink:href', 'action', 'formaction'].includes(attr.name) && /^\s*(javascript|data|vbscript):/i.test(attr.value))) el.removeAttribute(attr.name);
  }
}

/** Wikilinks, REQ/DEC numbers and #tags in one text node, in order, without overlaps. */
function pieces(value: string, from: string, notes: ReadonlySet<string>): Piece[] {
  const found: Piece[] = [];
  for (const m of value.matchAll(WIKI)) {
    const { target, label } = wikiParts(m[1]!);
    found.push({ index: m.index, length: m[0].length, node: () => noteLink(resolveWiki(from, target, notes), label, target) });
  }
  for (const id of findIds(value)) {
    const text = value.slice(id.index, id.index + id.length);
    const target = resolveId(from, id.prefix, id.kind, id.number, notes);
    if (target) found.push({ index: id.index, length: id.length, node: () => noteLink(target, text) });
  }
  for (const m of value.matchAll(TAG)) {
    if (/^[0-9a-f]{3,8}$/i.test(m[1]!)) continue; // a colour, not a tag
    found.push({ index: m.index, length: m[0].length, node: () => {
      const tag = document.createElement('a');
      tag.href = '#'; tag.className = 'sr-tag'; tag.dataset.tag = m[1]!; tag.textContent = m[0];
      return tag;
    } });
  }
  found.sort((a, b) => a.index - b.index);
  return found.filter((p, i) => i === 0 || p.index >= found[i - 1]!.index + found[i - 1]!.length);
}

/**
 * Renders a note into `root`: vault-relative hrefs open as notes, external ones in a new window, headings get the
 * GitHub-style ids existing docs link to, and wikilinks, numbers and tags in text become links.
 */
export function renderNote(root: HTMLElement, text: string, from: string, notes: ReadonlySet<string>): void {
  const body = new DOMParser().parseFromString(marked.parse(text, { async: false, gfm: true }), 'text/html').body;
  sanitize(body);
  const used = new Map<string, number>();
  for (const h of body.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
    const base = slug(h.textContent ?? '');
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    h.id = n ? `${base}-${n}` : base;
  }
  for (const a of body.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = a.getAttribute('href')!;
    const target = resolveHref(from, href, notes);
    if (target) { a.dataset.note = target.path; if (target.anchor) a.dataset.anchor = target.anchor; }
    else if (/^https?:/i.test(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    else if (!href.startsWith('#')) { a.classList.add('sr-unresolved'); a.title = `vault 밖이거나 없는 경로: ${href}`; }
  }
  const registered = new Set(tagsOf(text));
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.parentElement?.closest('a, code, pre, h1, h2, h3, h4, h5, h6') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const node of texts) {
    const found = pieces(node.data, from, notes);
    if (!found.length) continue;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const p of found) { frag.append(node.data.slice(last, p.index), p.node()); last = p.index + p.length; }
    frag.append(node.data.slice(last));
    node.replaceWith(frag);
  }
  for (const tag of body.querySelectorAll<HTMLElement>('.sr-tag')) {
    if (!registered.has(tag.dataset.tag ?? '')) tag.replaceWith(tag.textContent ?? '');
  }
  root.replaceChildren(...body.childNodes);
}

export type QuoteResult = 'one' | 'ambiguous' | 'missing';

/** The heading with this id, or the first whose id starts with it (DEC-0004 → dec-0004-…). */
export function headingFor(root: HTMLElement, anchor: string): HTMLElement | undefined {
  const id = anchor.toLowerCase();
  const all = [...root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')];
  const exact = all.find(h => h.id === id);
  if (exact) return exact;
  const candidates = all.filter(h => h.id.startsWith(id + '-'));
  return candidates.length === 1 ? candidates[0] : undefined;
}

const fold = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim();

/**
 * Finds `quote` in the rendered note and highlights it without touching the DOM (CSS Custom Highlight).
 * `context` (the quote with some text around it, as in a W3C text-quote selector) is tried first; then the quote
 * alone. Either must be unique in the note or inside the `anchor` section; otherwise the caller opens the section
 * and says so, rather than guessing which copy was meant.
 */
export function highlightQuote(root: HTMLElement, quote: string, anchor?: string, context?: string): QuoteResult {
  CSS.highlights?.delete('sr-quote');
  const wanted = fold(quote);
  if (!wanted) return 'missing';
  // Text of the whole note with whitespace runs folded to one space, mapped back to (node, offset).
  const nodes: Text[] = [];
  let flat = '';
  const map: number[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    nodes.push(node);
    for (let i = 0; i < node.data.length; i++) {
      const ch = /\s/.test(node.data[i]!) ? ' ' : node.data[i]!;
      if (ch === ' ' && flat.endsWith(' ')) continue;
      flat += ch;
      map.push(nodes.length - 1, i);
    }
  }
  const offsetOf = (el: HTMLElement | undefined) => {
    if (!el) return flat.length;
    const i = nodes.indexOf(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode() as Text);
    const k = i < 0 ? -1 : map.findIndex((v, j) => j % 2 === 0 && v >= i);
    return k < 0 ? flat.length : k / 2;
  };
  let section: [number, number] | null = null;
  const heading = anchor ? headingFor(root, anchor) : undefined;
  if (heading) {
    const level = Number(heading.tagName[1]);
    const all = [...root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')];
    section = [offsetOf(heading), offsetOf(all.slice(all.indexOf(heading) + 1).find(h => Number(h.tagName[1]) <= level))];
  }
  // Unique in the note, or unique in the section; undefined when absent, null when there are several.
  const locate = (text: string): number | null | undefined => {
    const found: number[] = [];
    for (let at = flat.indexOf(text); at >= 0; at = flat.indexOf(text, at + 1)) found.push(at);
    if (found.length <= 1) return found[0];
    const inside = section ? found.filter(f => f >= section![0] && f < section![1]) : [];
    return inside.length === 1 ? inside[0] : null;
  };
  const around = context ? fold(context) : '';
  const inContext = around.includes(wanted) ? locate(around) : undefined;
  const pick = typeof inContext === 'number' ? inContext + around.indexOf(wanted) : locate(wanted);
  if (typeof pick !== 'number') return pick === null ? 'ambiguous' : 'missing';
  const range = document.createRange();
  const end = pick + wanted.length - 1;
  range.setStart(nodes[map[pick * 2]!]!, map[pick * 2 + 1]!);
  range.setEnd(nodes[map[end * 2]!]!, map[end * 2 + 1]! + 1);
  CSS.highlights?.set('sr-quote', new Highlight(range));
  range.startContainer.parentElement?.scrollIntoView({ block: 'center' });
  return 'one';
}