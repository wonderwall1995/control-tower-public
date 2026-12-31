import { CST, Lexer } from 'yaml';

export type Comment = { start: number; end: number };

export function documentType(path: string) {
  if (/\.md$/i.test(path)) return 'markdown';
  if (/\.json$/i.test(path)) return 'json';
  if (/\.ya?ml$/i.test(path)) return 'yaml';
  return undefined;
}

function mask(value: string) {
  return value.replace(/[^\r\n]/g, ' ');
}

function yamlWithoutComments(code: string) {
  let scalar = false;
  let result = '';
  for (const token of new Lexer().lex(code)) {
    const kind = scalar ? null : CST.tokenType(token);
    if (kind === 'scalar') {
      scalar = true;
      continue;
    }
    if (kind === 'doc-mode' || kind === 'flow-error-end') continue;
    result += kind === 'comment' ? mask(token) : token;
    scalar = false;
  }
  return result.length === code.length ? result : code;
}

export function withoutComments(path: string, code: string, comments?: Comment[]) {
  if (comments) {
    let result = '';
    let offset = 0;
    for (const { start, end } of comments) {
      result += code.slice(offset, start) + mask(code.slice(start, end));
      offset = end;
    }
    return result + code.slice(offset);
  }
  if (/\.ya?ml$/i.test(path)) return yamlWithoutComments(code);
  if (/\.(?:md|html|svelte|vue)$/i.test(path)) {
    return code.replace(/^```[\s\S]*?^```|^~~~[\s\S]*?^~~~|`[^`\n]*`|<!--[\s\S]*?-->/gm,
      (part) => part.startsWith('<!--') ? mask(part) : part);
  }
  const hash = /\.(?:py|rb|sh|ps1|php)$/i.test(path);
  const slash = !hash || /\.php$/i.test(path);
  const sql = /\.sql$/i.test(path);
  const css = /\.css$/i.test(path);
  let result = '';
  let start = 0;
  for (let index = 0; index < code.length; index++) {
    const ch = code[index];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = code.startsWith(ch.repeat(3), index) ? ch.repeat(3) : ch;
      index += quote.length;
      while (index < code.length && !code.startsWith(quote, index)) {
        if (code[index] === '\\') index++;
        index++;
      }
      index += quote.length - 1;
      continue;
    }
    const line = (hash && ch === '#') || (slash && !sql && !css && code.startsWith('//', index)) ||
      (sql && code.startsWith('--', index));
    const multi = slash && code.startsWith('/*', index);
    if (!line && !multi) continue;
    let end = line ? code.indexOf('\n', index) : code.indexOf('*/', index + 2);
    if (end < 0) end = code.length;
    else if (multi) end += 2;
    result += code.slice(start, index) + mask(code.slice(index, end));
    start = end;
    index = end - 1;
  }
  return result + code.slice(start);
}
