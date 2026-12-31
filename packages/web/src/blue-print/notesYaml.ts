import { Document, parseDocument, isMap, isSeq } from 'yaml';
export type Note = {
  repository: string;
  branch: string;
  commit: string;
  path: string;
  definition: string;
  body: string;
  keywords: string[];
};
export const key = (note: Note) => [note.repository, note.commit, note.path].join('\n');
export function readNotes(raw: string): Note[] {
  const doc = parseDocument(raw, { schema: 'core', uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length) throw Error();
  const data = doc.toJS({ maxAliasCount: 0 });
  if (data?.version !== 1 || !Array.isArray(data.files) || data.files.length > 1000) throw Error();
  const seen = new Set<string>();
  return data.files.map((note: Note) => {
    if (
      !note ||
      ![note.repository, note.path, note.branch, note.body, note.definition, note.commit].every(
        (v) => typeof v === 'string',
      ) ||
      !note.path ||
      !note.repository ||
      !/^[a-f0-9]{40}$/.test(note.commit) ||
      !Array.isArray(note.keywords) ||
      !note.keywords.every((v) => typeof v === 'string') ||
      seen.has(key(note))
    )
      throw Error();
    seen.add(key(note));
    return {
      repository: note.repository,
      branch: note.branch,
      commit: note.commit,
      path: note.path,
      definition: note.definition,
      body: note.body,
      keywords: note.keywords,
    };
  });
}
export function writeNotes(files: Note[]) {
  const doc = new Document({ version: 1, files });
  doc.commentBefore = ' Blue-Print · 파일별 검토 기록';
  const entries = doc.get('files', true);
  if (isSeq(entries))
    entries.items.forEach((entry, i) => {
      if (isMap(entry))
        entry.commentBefore =
          ' ' +
          files[i].path.replace(/[\r\n]/g, ' ') +
          (files[i].definition ? ' · ' + files[i].definition.replace(/[\r\n]/g, ' ') : '');
    });
  return doc.toString({ lineWidth: 0 });
}
