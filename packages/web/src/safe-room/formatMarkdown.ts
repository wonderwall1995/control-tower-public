import { blocks, plain, tagOccurrences, withoutComments } from '@control-tower/shared/safe-room/links.ts';
import { classify } from '@control-tower/shared/safe-room/catalog.ts';

export type Format = 'bold' | 'italic' | 'h1' | 'h2' | 'h3' | 'comment';

export function formatMarkdown(text: string, start: number, end: number, format: Format) {
  const first = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  const last = text.indexOf('\n', Math.max(start, end - 1));
  const limit = last < 0 ? text.length : last;
  if (format.startsWith('h')) {
    const prefix = '#'.repeat(Number(format[1])) + ' ';
    const lines = text.slice(first, limit).split('\n');
    const changed = lines.map(line => {
      if (!line.trim()) return line;
      const clean = line.replace(/^#{1,6}[ \t]+/, '');
      return line.startsWith(prefix) ? clean : prefix + clean;
    }).join('\n');
    return { text: text.slice(0, first) + changed + text.slice(limit), start: first, end: first + changed.length };
  }
  const [left, right] = format === 'comment' ? ['<!-- ', ' -->'] : format === 'bold' ? ['**','**'] : ['*','*'];
  if (format === 'comment' && start === end) { start = first; end = limit; }
  const selected = text.slice(start, end);
  if (selected.startsWith(left) && selected.endsWith(right) && selected.length >= left.length + right.length) {
    const content = selected.slice(left.length, -right.length);
    return { text: text.slice(0,start) + content + text.slice(end), start, end: start + content.length };
  }
  if (text.slice(0,start).endsWith(left) && text.slice(end).startsWith(right)) {
    return { text: text.slice(0,start-left.length) + selected + text.slice(end+right.length),
      start: start-left.length, end: end-left.length };
  }
  if (format === 'comment' && /<!--|-->|--/.test(selected)) throw Error('기존 주석이나 연속 하이픈이 포함된 범위는 다시 선택하세요.');
  return { text: text.slice(0,start) + left + selected + right + text.slice(end),
    start: start + left.length, end: end + left.length };
}

export type Pin = {
  path: string; hash: string; category: string; anchor: string; line: number;
  quote: string; tags: string[]; origin: 'selection' | 'tag';
};

export function preparePins(note: { path: string; hash: string; text: string }, selection: string, anchor: string) {
  const { path, hash, text } = note;
  const category = classify(path, text).category;
  const occurrences = tagOccurrences(text);
  const parts = blocks(text).filter(b => b.kind !== 'code');
  const pins: Pin[] = [];
  for (const part of parts) {
    const last = part.line + part.text.split('\n').length;
    const tags = [...new Set(occurrences.filter(t => t.line >= part.line && t.line < last).map(t => t.tag))];
    const quote = plain(withoutComments(part.text)).replace(/^\[[ xX]\]\s+/, '');
    const base = { path, hash, category, anchor: part.anchor, line: part.line, tags };
    if (tags.length && quote) pins.push({ ...base, quote, origin: 'tag' });
    if (selection && part.anchor === anchor && quote.includes(selection) && quote.indexOf(selection) === quote.lastIndexOf(selection)) pins.push({ ...base, quote: selection, origin: 'selection' });
  }
  return pins;
}
