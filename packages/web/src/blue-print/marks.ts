/** What a line of a source file is, read from its text: a link to another file, a form (type only) or other. */
type Range = { start: number; end: number };
const code = /\.(?:[jt]sx?|mjs|cjs|dart)$/i;
const typed = /\.tsx?$/i;
const lines = (text: string) => text.replace(/\r\n?/g, '\n').split('\n');
const comment = /^\s*(?:\/\/|\/\*|\*)/;
const meaningful = (line: string) => /[\p{L}\p{N}]/u.test(line) && !comment.test(line);

/** 1-based lines of import and re-export statements. They join files; they are not behaviour. */
export function linkLines(path: string, text: string) {
  const found = new Set<number>();
  if (!code.test(path)) return found;
  const all = lines(text);
  for (let i = 0; i < all.length; i++) {
    const first = all[i].trim();
    const imports = /^(?:import(?![\w(.])|part\s+['"])/.test(first);
    // `export *`, `export {` and `export type {` may name another file.
    const after = first.startsWith('export') ? first.slice(6).trim() : '';
    const exports = ['*', '{'].includes((after.startsWith('type ') ? after.slice(5).trim() : after).charAt(0));
    if (!imports && !exports) continue;
    let end = i, statement = first;
    // A statement ends at its semicolon or its quoted module name; a long list spans several lines.
    while (end < all.length - 1 && end - i < 60 && !/;|['"]\s*$/.test(statement) && !(exports && /\}\s*$/.test(statement)))
      statement = all[++end].trim();
    const whole = all.slice(i, end + 1).join(' ');
    if (imports ? /['"]/.test(whole) : /\bfrom\s*['"]/.test(whole)) for (let n = i; n <= end; n++) found.add(n + 1);
    i = end;
  }
  return found;
}

/** 1-based lines of TypeScript interface and type declarations: the shape of data, nothing that runs. */
export function formLines(path: string, text: string) {
  const found = new Set<number>();
  if (!typed.test(path)) return found;
  const all = lines(text);
  // Braces inside comments and strings do not count.
  const bare = lines(text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')))
    .map((line) => line.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, ''));
  for (let i = 0; i < all.length; i++) {
    const words = bare[i].trim().split(/\s+/).filter((word) => word !== 'export' && word !== 'declare');
    const declares = !!words[1] && (words[0] === 'interface' || (words[0] === 'type' && bare[i].includes('=')));
    if (!declares) continue;
    let depth = 0, opened = false, end = i;
    for (; end < all.length; end++) {
      for (const char of bare[end]) {
        if (char === '{') { depth++; opened = true; }
        else if (char === '}') depth--;
      }
      if (depth > 0) continue;
      const here = bare[end].trim(), next = bare.slice(end + 1).find((line) => line.trim())?.trim() ?? '';
      if (/interface\s/.test(bare[i]) ? opened : here.endsWith(';') || (!/[=|&]$/.test(here) && !/^[|&{]/.test(next))) break;
    }
    for (let n = i; n <= Math.min(end, all.length - 1); n++) found.add(n + 1);
    i = end;
  }
  return found;
}

/** A range that only declares shapes (comments aside). */
export function isForm(path: string, text: string, range: Range) {
  const forms = formLines(path, text);
  const held = lines(text).slice(range.start - 1, range.end).map((line, i) => ({ line, n: range.start + i })).filter((x) => meaningful(x.line));
  return held.length > 0 && held.every((x) => forms.has(x.n));
}

/** The range without its link lines: the runs that are left, trimmed to lines with content. */
export function carve(text: string, range: Range, links: ReadonlySet<number>): Range[] {
  const all = lines(text), result: Range[] = [];
  let start = 0, end = 0;
  const flush = () => { if (start) result.push({ start, end }); start = 0; };
  for (let n = range.start; n <= range.end; n++) {
    if (links.has(n)) flush();
    else if (all[n - 1]?.trim()) { start ||= n; end = n; }
  }
  flush();
  return result;
}

/** Shift+Tab: removes the indentation every non-blank line shares. */
export function dedent(text: string) {
  const all = lines(text);
  const depth = Math.min(...all.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length));
  return Number.isFinite(depth) ? all.map((line) => line.slice(depth)).join('\n') : text;
}

/** Pieces of one file shown together, in file order: blank rows are kept, other skipped code is marked. */
export function bundleText(parts: (Range & { code: string })[], file: string | null) {
  const all = file === null ? null : lines(file);
  let out = '', end = 0;
  for (const part of [...parts].sort((a, b) => a.start - b.start)) {
    if (out) {
      const gap = part.start - end - 1;
      const between = all?.slice(end, part.start - 1);
      if (gap > 0) out += between && between.every((line) => !line.trim()) ? '\n'.repeat(gap) : '\n⋯ 생략';
      out += '\n';
    }
    out += dedent(part.code);
    end = Math.max(end, part.end);
  }
  return out;
}
