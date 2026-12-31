import { parseSync, Visitor } from 'rolldown/utils';

export const supported = /\.tsx?$/i;
export const maxSize = 512 * 1024;

export function parseFile(path: string, code: string) {
  const parsed = parseSync(path, code);
  const errors = parsed.errors.map(issue => {
    const line = code.slice(0, issue.labels[0]?.start ?? 0).split(/\r\n?|\n/).length;
    return 'L' + line + ' · ' + issue.message;
  });
  return { parsed, errors };
}

// AST offsets are UTF-16 positions. Never print the tree back into source code.
export function partition(path: string, code: string) {
  const { parsed, errors } = parseFile(path, code);
  const boundaries = errors.length ? [] : parsed.program.body.slice(1).map(node => node.start);
  const symbols: { offset: number; name: string; kind: string }[] = [];
  function add(offset: number, name: string, kind: string) {
    symbols.push({ offset, name, kind });
  }
  if (!errors.length) {
    for (const item of parsed.module.staticImports) {
      add(item.start, item.moduleRequest.value, 'import');
      for (const entry of item.entries) add(entry.localName.start, entry.localName.value, '선언');
    }
    for (const item of parsed.module.staticExports) {
      for (const entry of item.entries)
        add(entry.exportName.start ?? item.start, entry.exportName.name ?? entry.exportName.kind, 'export');
    }
    function declare(node: { type: string; start: number; name?: string } | null | undefined) {
      if (node?.type === 'Identifier' && node.name) add(node.start, node.name, '선언');
    }
    new Visitor({
      VariableDeclarator: node => declare(node.id),
      FunctionDeclaration: node => declare(node.id),
      ClassDeclaration: node => declare(node.id),
      TSInterfaceDeclaration: node => declare(node.id),
      TSTypeAliasDeclaration: node => declare(node.id),
      CallExpression: node => {
        if (node.callee.type === 'Identifier') add(node.callee.start, node.callee.name, '호출');
      },
      Identifier: node => add(node.start, node.name, '참조'),
    }).visit(parsed.program);
  }
  const named = new Set(symbols.filter(s => s.kind === '선언').map(s => s.name));
  const assigned = new Set(symbols.filter(s => s.kind !== '참조').map(s => s.offset));
  return {
    code, boundaries, errors,
    symbols: symbols.filter(s => s.kind !== '참조' || (named.has(s.name) && !assigned.has(s.offset))),
  };
}
