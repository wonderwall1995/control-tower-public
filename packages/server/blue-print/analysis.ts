import { parseSync } from 'rolldown/utils';
import { posix } from 'node:path';

export type Fragment = { path: string; start: number; end: number };
type Edge = { specifier: string; kind: string; line: number; target?: string; names: string[] };
type Module = {
  edges: Edge[];
  exports: string[];
  declared: string[];
  used: string[];
  errors: string[];
  language: string;
  inheritance: string[];
};
const js = /\.(?:[jt]sx?|mjs|cjs)$/i;
const lineOf = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

export function resolveModule(files: ReadonlySet<string>, file: string, specifier: string) {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return;
  const base = posix.normalize(posix.join(posix.dirname(file), specifier));
  const stem = base.replace(/\.[cm]?js$/, '');
  const candidates = [
    base,
    ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.dart'].flatMap((ext) => [
      stem + ext,
      stem + '/index' + ext,
    ]),
  ];
  return candidates.find((candidate) => files.has(candidate));
}
export type Imports = Map<string, Pick<Module, 'edges'>>;
const whole = new Set(['NamespaceObject', 'All', 'AllButDefault', '*']);

/** What a file takes from others, and which files take something from it. Re-exports (index files) are followed. */
export function relations(path: string, modules: Imports) {
  const uses = (modules.get(path)?.edges ?? []).map(({ specifier, target, names }) => ({ specifier, target, names }));
  const usedBy = new Map<string, Set<string>>();
  const queue: { target: string; names: Set<string> | null }[] = [{ target: path, names: null }];
  const seen = new Set<string>();
  for (const { target, names } of queue) {
    for (const [file, module] of modules) {
      for (const edge of module.edges) {
        if (edge.target !== target || file === path) continue;
        const taken = edge.names.filter((name) => !names || whole.has(name) || names.has(name));
        if (names && !taken.length) continue;
        if (edge.kind === 'export') {
          const key = file + '\n' + taken.join();
          if (!seen.has(key)) queue.push({ target: file, names: taken.some((n) => whole.has(n)) ? names : new Set(taken) });
          seen.add(key);
          continue;
        }
        const held = usedBy.get(file) ?? new Set<string>();
        for (const name of taken) held.add(name);
        usedBy.set(file, held);
      }
    }
  }
  return { uses, usedBy: [...usedBy].map(([file, names]) => ({ path: file, names: [...names] })).sort((a, b) => a.path.localeCompare(b.path)) };
}

/** Lines (not import lines) where one of the names is written. */
export function useLines(code: string, names: string[], limit = 5) {
  const words = new Set(names.filter((name) => !whole.has(name) && name !== 'default'));
  if (!words.size) return [];
  const imports = /^\s*(?:import|export\s+(?:\*|\{))|\bfrom\s+['"]/;
  return code.split('\n').flatMap((line, i) => (!imports.test(line) && line.match(/[\w$]+/g)?.some((word) => words.has(word)) ? [i + 1] : [])).slice(0, limit);
}

export function inspectSource(
  file: string,
  code: string,
  files: ReadonlySet<string>,
  aliases: ReadonlyMap<string, string> = new Map(),
): Module {
  const result: Module = {
    edges: [],
    exports: [],
    declared: [],
    used: [],
    errors: [],
    language: '기타',
    inheritance: [],
  };
  function edge(specifier: string, kind: string, offset: number, names: string[] = []) {
    result.edges.push({
      specifier,
      kind,
      line: lineOf(code, offset),
      target: aliases.get(specifier) ?? resolveModule(files, file, specifier),
      names,
    });
  }
  if (file.endsWith('.dart')) {
    result.language = 'Dart';
    // Only explicit directives are candidates. Package URIs need the project's package configuration.
    const source = code.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
    for (const match of source.matchAll(/^\s*(import|export|part)\s+['"]([^'"]+)['"]/gm)) {
      const uri = match[2];
      const offset = match.index + match[0].indexOf(match[1]);
      edge(uri.startsWith('.') || uri.includes(':') ? uri : './' + uri, match[1], offset);
    }
    for (const match of source.matchAll(/^\s*class\s+(\w+)\s+extends\s+([\w.]+)/gm))
      result.inheritance.push(match[1] + ' → ' + match[2]);
    return result;
  }
  if (!js.test(file)) return result;
  result.language = 'JS/TS';
  const parsed = parseSync(file, code);
  for (const issue of parsed.errors)
    result.errors.push('L' + lineOf(code, issue.labels[0]?.start ?? 0) + ' · ' + issue.message);
  if (result.errors.length) return result;
  for (const item of parsed.module.staticImports) {
    edge(
      item.moduleRequest.value,
      'import',
      item.start,
      item.entries.map((entry) => entry.importName.name ?? entry.importName.kind),
    );
    for (const entry of item.entries) result.declared.push(entry.localName.value);
  }
  for (const item of parsed.module.staticExports) {
    for (const entry of item.entries) {
      if (entry.moduleRequest)
        edge(entry.moduleRequest.value, 'export', item.start, [entry.importName.name ?? entry.importName.kind]);
      result.exports.push(entry.exportName.name ?? entry.exportName.kind);
    }
  }
  const declared = new Set(result.declared);
  const used = new Set<string>();
  const stack: unknown[] = [parsed.program];
  while (stack.length) {
    const node = stack.pop() as Record<string, unknown>;
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'ImportDeclaration') continue;
    if (node.type === 'Identifier' && typeof node.name === 'string') used.add(node.name);
    if (
      [
        'VariableDeclarator',
        'FunctionDeclaration',
        'ClassDeclaration',
        'TSTypeAliasDeclaration',
        'TSInterfaceDeclaration',
      ].includes(String(node.type))
    ) {
      const id = node.id as { name?: string } | undefined;
      if (id?.name) declared.add(id.name);
      const base = node.superClass as { name?: string } | undefined;
      if (id?.name && base?.name) result.inheritance.push(id.name + ' → ' + base.name);
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') stack.push(value);
  }
  result.declared = [...declared];
  result.used = [...used];
  return result;
}
export async function analyze(
  target: string,
  fragments: Fragment[],
  files: ReadonlySet<string>,
  read: (file: string) => Promise<string>,
  aliases: ReadonlyMap<string, string> = new Map(),
) {
  const cache = new Map<string, Promise<string>>();
  async function source(file: string) {
    if (!cache.has(file)) cache.set(file, read(file));
    return await cache.get(file)!;
  }
  const warnings: string[] = [];
  const parts: string[] = [];
  const original = await source(target);
  let size = 0;
  for (const piece of fragments) {
    const lines = (await source(piece.path)).split('\n');
    if (piece.end > lines.length) throw new Error('줄 범위가 파일을 벗어났습니다.');
    const part = lines.slice(piece.start - 1, piece.end).join('\n');
    size += part.length + 1;
    if (size > 2000000) throw new Error('조립본 크기 초과');
    parts.push(part);
    if (piece.path !== target)
      warnings.push(piece.path + ' · ' + piece.start + '–' + piece.end + '행을 다른 파일에서 가져옴');
  }
  const code = fragments.length ? parts.join('\n') : original;
  const module = inspectSource(target, code, files, aliases);
  for (const piece of fragments) {
    if (piece.path === target) continue;
    const before = inspectSource(piece.path, await source(piece.path), files, aliases);
    for (const edge of before.edges) {
      if (edge.line < piece.start || edge.line > piece.end || !edge.specifier.startsWith('.')) continue;
      const moved = resolveModule(files, target, edge.specifier);
      if (moved !== edge.target) warnings.push(edge.specifier + ' · 원본과 조립본의 상대 경로가 다름');
    }
  }
  const queue = [{ path: target, depth: 0, via: '기준 파일' }];
  const seen = new Set([target]);
  const nodes = [];
  const missing: string[] = [];
  let truncated = false;
  for (const item of queue) {
    const parsed =
      item.path === target ? module : inspectSource(item.path, await source(item.path), files, aliases);
    nodes.push({
      ...item,
      edges: parsed.edges,
      exports: parsed.exports,
      inheritance: parsed.inheritance,
      errors: parsed.errors,
    });
    for (const edge of parsed.edges) {
      if (!edge.target) {
        if (item.depth === 0)
          missing.push(
            edge.specifier + ' · ' + (edge.specifier.startsWith('.') ? '경로 미확인' : '외부 패키지 또는 별칭'),
          );
        continue;
      }
      if (seen.has(edge.target)) continue;
      if (item.depth >= 4 || queue.length >= 48) {
        truncated = true;
        continue;
      }
      seen.add(edge.target);
      queue.push({
        path: edge.target,
        depth: item.depth + 1,
        via: edge.kind + ' · ' + item.path + ' L' + edge.line,
      });
    }
  }
  const root = nodes[0];
  const originalModule = fragments.length ? inspectSource(target, original, files, aliases) : module;
  const originalPaths = new Set(originalModule.edges.map((edge) => edge.specifier));
  const assembledPaths = new Set(module.edges.map((edge) => edge.specifier));
  if (fragments.length && !module.errors.length) {
    for (const specifier of originalPaths)
      if (!assembledPaths.has(specifier)) warnings.push('기존 참조 제거 · ' + specifier);
    for (const specifier of assembledPaths)
      if (!originalPaths.has(specifier)) warnings.push('새 참조 · ' + specifier);
    for (const name of originalModule.exports)
      if (!module.exports.includes(name)) warnings.push('기존 export 제거 · ' + name);
  }
  for (const edge of root.edges) {
    const dep = nodes.find((n) => n.path === edge.target);
    if (!dep || dep.errors.length || !js.test(dep.path) || dep.exports.includes('None')) continue;
    for (const name of edge.names)
      if (name !== 'NamespaceObject' && !dep.exports.includes(name))
        warnings.push(edge.specifier + ' · ' + name + ' 내보내기 미확인');
  }
  if (fragments.length && module.language === 'JS/TS' && !module.errors.length) {
    const declared = new Set(module.declared);
    const omitted = new Set<string>();
    for (const file of new Set(fragments.map((p) => p.path))) {
      const before = file === target ? originalModule : inspectSource(file, await source(file), files, aliases);
      for (const name of before.declared) if (module.used.includes(name) && !declared.has(name)) omitted.add(name);
    }
    for (const name of omitted) warnings.push(name + ' · 원본 선언 또는 import가 조립본에 없음');
  }
  return {
    language: module.language,
    errors: module.errors,
    warnings: [...new Set(warnings)],
    missing: [...new Set(missing)],
    nodes,
    truncated,
    identical: code === original,
  };
}
