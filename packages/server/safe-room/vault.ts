import { defaultPolicy } from '@control-tower/shared/safe-room/policy.ts';
import { applyCorrections, classify, type Classification } from '@control-tower/shared/safe-room/catalog.ts';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { relationLabels, type RelationChoice, isMovable, LINKS_HEAD, moveLinks, reasonsOf, reasonText, type LinkEnd, type ReasonLink } from '@control-tower/shared/safe-room/reasons.ts';
import { headings, inVault, isDataFile, isReadOnly, kindOf, LINKS_NOTE, MEMO_DIR, outgoing, roleOf, tagsOf, type NoteKind, type NoteRole } from '@control-tower/shared/safe-room/links.ts';
import { git, rememberMove } from './git.ts';
import { connect } from './passages.ts';
import { context, documentOf } from './context.ts';
import type { ContextResult, DocumentResult, Intent } from '@control-tower/shared/safe-room/context.ts';
import type { ConnectResult } from '@control-tower/shared/safe-room/passages.ts';

export type NoteSummary = { classification: Classification; path: string; kind: NoteKind; role: NoteRole; title: string; tags: string[]; links: string[]; mtime: number; readOnly: boolean; movable: boolean };
export type Note = { path: string; text: string; hash: string };
export type SearchHit = { path: string; line: number; text: string };

const SEARCH_ORDER: NoteRole[] = ['knowledge', 'decision', 'proposal', 'reference', 'task', 'session', 'archive'];
/** Names Windows cannot keep as a file: Git then fails on them for the whole repository (git add -A). */
const badName = (name: string) => /[<>:"|?*\u0000-\u001f]/.test(name) || /[. ]\.md$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);
const INTENTS: Intent[] = ['current', 'history', 'all'];

export class VaultError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

/** The Markdown notes of one repository: tracked files plus untracked ones Git does not ignore. */
export class Vault {
  readonly root: string;
  constructor(root: string) { this.root = root; }

  async paths(): Promise<string[]> {
    const out = await git(this.root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md']);
    const paths = new Set(out.split('\0').filter(p => p && inVault(p)));
    // ls-files keeps deleted-but-tracked files; only list notes that exist.
    // lstat: a symbolic link is not a note, since it may point at a file outside the repository.
    const live = await Promise.all([...paths].map(async p => (await lstat(this.file(p)).then(s => s.isFile(), () => false)) ? p : null));
    return live.filter((p): p is string => p !== null).sort();
  }

  /** Non-Markdown files under docs/ and data/: listed and read only. `file()` stays Markdown-only, so no write reaches them. */
  async dataPaths(): Promise<string[]> {
    const out = await git(this.root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'docs', 'data']);
    const paths = [...new Set(out.split('\0').filter(p => p && isDataFile(p)))];
    const live = await Promise.all(paths.map(async p => (await lstat(path.resolve(this.root, p)).then(s => s.isFile(), () => false)) ? p : null));
    return live.filter((p): p is string => p !== null).sort();
  }

  file(note: string): string {
    if (!inVault(note)) throw new VaultError(400, `문서 경로가 아님: ${note}`);
    const file = path.resolve(this.root, note);
    if (!file.startsWith(path.resolve(this.root) + path.sep)) throw new VaultError(400, '저장소 밖 경로');
    return file;
  }

  /** The file, once it is known not to leave the repository through a link (itself or a folder above it). */
  private async inside(note: string, file = this.file(note)): Promise<string> {
    const [root, real] = await Promise.all([realpath(this.root), realpath(file)]);
    if (!real.startsWith(root + path.sep)) throw new VaultError(400, '저장소 밖을 가리키는 링크');
    return file;
  }

  async read(note: string): Promise<Note> {
    if (isDataFile(note)) return this.readData(note);
    let text: string;
    try { text = await readFile(await this.inside(note), 'utf8'); } catch (e) { if (e instanceof VaultError) throw e; throw new VaultError(404, `없는 문서: ${note}`); }
    return { path: note, text, hash: hashOf(text) };
  }

  /** `listed`: a path already taken from dataPaths(). Otherwise only what the list shows is opened, never an ignored file. */
  private async readData(note: string, listed = false): Promise<Note> {
    if (!listed && !(await this.dataPaths()).includes(note)) throw new VaultError(404, `없는 문서: ${note}`);
    const file = await this.inside(note, path.resolve(this.root, note));
    if ((await stat(file)).size > 1024 * 1024) throw new VaultError(413, '1MB보다 큰 파일은 열지 않습니다');
    const text = await readFile(file, 'utf8');
    if (text.includes('\0')) throw new VaultError(415, '텍스트 파일이 아닙니다');
    return { path: note, text, hash: hashOf(text) };
  }

  async index(policy = defaultPolicy): Promise<NoteSummary[]> {
    const paths = await this.paths();
    const set = new Set(paths);
    const notes = await Promise.all(paths.map(async p => {
      const [text, info] = await Promise.all([readFile(this.file(p), 'utf8'), stat(this.file(p))]);
      const title = headings(text).find(h => h.level === 1)?.text ?? p.slice(p.lastIndexOf('/') + 1, -3);
      return { text, classification: classify(p, text), path: p, kind: kindOf(p), role: roleOf(p, text), title, tags: tagsOf(text), links: outgoing(p, text, set), mtime: info.mtimeMs, readOnly: isReadOnly(p, text), movable: isMovable(p, text) };
    }));
    applyCorrections(notes, policy);
    const data = await Promise.all((await this.dataPaths()).map(async p => ({ classification: classify(p, ''), path: p, kind: kindOf(p), role: 'reference' as const,
      title: p.slice(p.lastIndexOf('/') + 1), tags: [], links: [], mtime: (await stat(path.resolve(this.root, p))).mtimeMs, readOnly: true, movable: false })));
    return [...notes.map(({text, ...summary}) => summary), ...data];
  }

  async search(query: string, limit = 200): Promise<SearchHit[]> {
    const fold = (text: string) => text.normalize('NFC').toLowerCase();
    const q = fold(query.trim());
    if (!q) return [];
    // Current rules first, then my own memos, then records: cutting in path order filled all 200 places with task notes.
    const found = (await this.files()).map(f => ({ ...f, rank: SEARCH_ORDER.indexOf(roleOf(f.path, f.text)) })).sort((a, b) => a.rank - b.rank);
    const hits: SearchHit[] = [];
    for (const { path: p, text } of found) {
      if (fold(p).includes(q)) hits.push({ path: p, line: 0, text: p });
      text.split(/\r?\n/).forEach((line, i) => { if (fold(line).includes(q)) hits.push({ path: p, line: i + 1, text: line.trim().slice(0, 240) }); });
      if (hits.length >= limit) break;
    }
    // Data files (REQ-0051) come after the notes with their own cap, a few lines each: a CSV would fill the list alone.
    const data: SearchHit[] = [];
    for (const p of await this.dataPaths()) {
      if (data.length >= 50) break;
      if (fold(p).includes(q)) data.push({ path: p, line: 0, text: p });
      const text = await this.readData(p, true).then(n => n.text, () => ''); // too large or binary: found by name only
      text.split(/\r?\n/).flatMap((line, i) => fold(line).includes(q) ? [{ path: p, line: i + 1, text: line.trim().slice(0, 240) }] : []).slice(0, 3).forEach(h => data.push(h));
    }
    return [...hits.slice(0, limit), ...data];
  }

  /** Every note as read now: lookups never reuse an older read, so saves and pulls are always seen. */
  async files(): Promise<{ path: string; text: string }[]> {
    return Promise.all((await this.paths()).map(async p => ({ path: p, text: await readFile(this.file(p), 'utf8') })));
  }

  /** The shared lookup (REQ-0014): a question answered from the notes, with the commit read and which evidence notes differ from it. */
  async context(question: string, options: { intent?: string; limit?: string | number } = {}): Promise<ContextResult> {
    if (!question.trim()) throw new VaultError(400, '질문이 비어 있음');
    if (options.intent !== undefined && !INTENTS.includes(options.intent as Intent)) throw new VaultError(400, `intent는 ${INTENTS.join('·')} 중 하나`);
    const limit = options.limit === undefined ? undefined : Number(options.limit);
    if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 10)) throw new VaultError(400, 'limit은 1~10');
    const result = context(question, await this.files(), { intent: options.intent as Intent | undefined, limit });
    const head = await git(this.root, ['rev-parse', 'HEAD']).then(h => h.trim(), () => null);
    const paths = [...new Set(result.evidence.map(e => e.path))];
    const changed = paths.length ? (await git(this.root, ['status', '--porcelain', '--', ...paths])).split('\n').filter(Boolean).map(l => l.slice(3)) : [];
    return { ...result, basis: { head, uncommitted: changed } };
  }

  async document(note: string, anchor?: string): Promise<DocumentResult> {
    const { text } = await this.read(note);
    return documentOf({ path: note, text }, anchor);
  }

  /** What a phrase selected in `from` connects to (read fresh on every call, so saves and pulls are always seen). */
  async connect(query: string, from: string): Promise<ConnectResult> {
    if (!inVault(from)) throw new VaultError(400, `문서 경로가 아님: ${from}`);
    // The links note repeats passages of other notes; its links have their own list.
    return connect(query, from, (await this.files()).filter(f => f.path !== LINKS_NOTE));
  }

  /**
   * Saves a note. `base` is the hash the editor opened (null to create): a note changed on disk since then
   * (by an agent, another editor or a pull) is refused so neither side's edit is lost.
   */
  async write(note: string, text: string, base: string | null): Promise<Note> {
    const file = this.file(note);
    if (base === null && note.split('/').some(badName)) throw new VaultError(400, '파일 이름에 쓸 수 없는 글자나 이름입니다');
    if (base !== null) await this.inside(note).catch(e => { if (e instanceof VaultError) throw e; });
    const old = await readFile(file, 'utf8').catch(() => null);
    const current = old === null ? null : hashOf(old);
    if (base === null && current !== null) throw new VaultError(409, `이미 있는 문서: ${note}`);
    if (base !== null && current !== base) throw new VaultError(409, current === null ? '그사이 문서가 삭제됨' : '그사이 디스크의 문서가 바뀜. 다시 열어 확인하세요.');
    if (old !== null && isReadOnly(note, old)) throw new VaultError(403, '읽기 전용 문서입니다');
    if (base === null && !note.startsWith(MEMO_DIR)) throw new VaultError(400, `새 메모는 ${MEMO_DIR} 아래에만 만듭니다.`);
    await mkdir(path.dirname(file), { recursive: true });
    // A browser's text box only has \n: put a CRLF note's line ends back, or every line would show as changed.
    if (old && (old.match(/\r\n/g)?.length ?? 0) > (old.match(/(?<!\r)\n/g)?.length ?? 0)) text = text.replace(/\r?\n/g, '\r\n');
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, text, 'utf8');
    await rename(temp, file);
    return { path: note, text, hash: hashOf(text) };
  }

  async reasons(): Promise<ReasonLink[]> { return reasonsOf(await this.files(), hashOf); }

  /** Joins two passages with a reason, at the end of the links note (made on first use). */
  async addReason(reason: string, from: LinkEnd, to: LinkEnd, choice?: RelationChoice): Promise<{ reasons: ReasonLink[] }> {
    if (!reason.trim()) throw new VaultError(400, '이유가 비어 있음');
    if (!from.quote.trim() || !to.quote.trim()) throw new VaultError(400, '이을 구절이 비어 있음');
    if (from.path === to.path && from.anchor === to.anchor && from.quote.trim() === to.quote.trim()) throw new VaultError(400, '같은 구절끼리는 이을 수 없음');
    if (choice && (typeof choice.kind !== 'string' || !Object.hasOwn(relationLabels, choice.kind) || !['manual','suggested'].includes(choice.origin)))
      throw new VaultError(400, '관계 또는 제안 출처 오류');
    const docs = await Promise.all([this.read(from.path), this.read(to.path)]);
    if (choice) {
      if (from.path === LINKS_NOTE || to.path === LINKS_NOTE) throw new VaultError(400, '연결 기록 자체는 관계의 근거로 쓸 수 없습니다.');
      if ((from.hash && from.hash !== docs[0].hash) || (to.hash && to.hash !== docs[1].hash))
        throw new VaultError(409, '선택한 뒤 원문이 변경됐습니다. 다시 확인하세요.');
      from = { ...from, hash: docs[0].hash };
      to = { ...to, hash: docs[1].hash };
    }
    const now = await this.read(LINKS_NOTE).catch(e => { if (e instanceof VaultError && e.status === 404) return null; throw e; });
    const day = new Date(), date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    const text = (now?.text ?? LINKS_HEAD).replace(/\s*$/, '\n') + reasonText(reason, from, to, date, choice);
    if (choice) {
      const files = (await this.files()).filter(f => f.path !== LINKS_NOTE);
      const prior = now ? reasonsOf([...files, now], hashOf).length : 0;
      const parsed = reasonsOf([...files, {path: LINKS_NOTE, text}], hashOf);
      const saved = parsed.length === prior + 1 ? parsed.at(-1) : undefined;
      if (!saved?.relation || saved.from.path !== from.path || saved.to.path !== to.path ||
          saved.from.state !== 'ok' || saved.to.state !== 'ok')
        throw new VaultError(409, '원문이 변경됐거나 같은 인용이 여러 곳에 있습니다. 고유한 구절을 다시 선택하세요.');
      if (saved.cycle) throw new VaultError(409, '대체 관계가 순환합니다. 방향을 확인하세요.');
    }
    await this.write(LINKS_NOTE, text, now?.hash ?? null);
    return { reasons: await this.reasons() };
  }

  /** The memo as opened, once it is known to be mine to move and unchanged on disk since. */
  private async mine(note: string, base: string): Promise<Note> {
    const now = await this.read(note);
    if (!isMovable(note, now.text)) throw new VaultError(403, '내 메모만 이름을 바꾸거나 지울 수 있습니다');
    if (now.hash !== base) throw new VaultError(409, '그사이 디스크의 문서가 바뀜. 다시 열어 확인하세요.');
    return now;
  }

  /** Renames a memo in its folder and points the links of my other memos at it. `outside`: other notes still naming the old one. */
  async rename(note: string, name: string, base: string): Promise<{ path: string; updated: string[]; outside: string[] }> {
    const now = await this.mine(note, base);
    const next = `${note.slice(0, note.lastIndexOf('/') + 1)}${name.trim()}.md`;
    if (!name.trim() || /[\\/]/.test(name) || badName(`${name.trim()}.md`) || !inVault(next)) throw new VaultError(400, '파일 이름에 쓸 수 없는 글자나 이름입니다');
    if (next === note) return { path: note, updated: [], outside: [] };
    // On Windows a.md and A.md are one file: changing only the letter case is a rename, not a clash.
    const caseOnly = process.platform === 'win32' && next.toLowerCase() === note.toLowerCase();
    const ensureVacant = async (target: string) => {
      if (caseOnly) return;
      try {
        await lstat(this.file(target));
        throw new VaultError(409, '이미 있는 문서: ' + target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    };
    if (next === LINKS_NOTE) throw new VaultError(400, '연결 이유 전용 이름입니다');
    const files = await this.files();
    const set = new Set(files.map(f => f.path));
    const first = now.text.split(/\r?\n/, 1)[0]!;
    const oldTitle = note.slice(note.lastIndexOf('/') + 1, -3);
    const titled = first === '# ' + oldTitle ? '# ' + name.trim() + now.text.slice(first.length) : now.text;
    const previous = headings(now.text);
    const anchors = new Map<string, string>();
    headings(titled).forEach((h, i) => {
      const before = previous[i]?.slug;
      if (before && before !== h.slug) anchors.set(before, h.slug);
    });
    const contents = moveLinks(note, titled, note, next, set, anchors);
    const outside: string[] = [];
    const planned: { path: string; text: string; original: string }[] = [];
    for (const f of files) {
      if (f.path === note || !outgoing(f.path, f.text, set).includes(note)) continue;
      if (!f.path.startsWith(MEMO_DIR) || isReadOnly(f.path, f.text)) {
        outside.push(f.path);
        continue;
      }
      const text = moveLinks(f.path, f.text, note, next, set, anchors);
      if (text !== f.text) planned.push({ path: f.path, original: f.text, text });
    }

    // Restore only versions produced by this operation, in reverse order.
    const undo: Array<() => Promise<unknown>> = [];
    try {
      await this.mine(note, base);
      await ensureVacant(next);
      await rename(this.file(note), this.file(next));
      undo.push(async () => {
        await this.mine(next, base);
        await ensureVacant(note);
        await rename(this.file(next), this.file(note));
      });
      if (contents !== now.text) {
        const saved = await this.write(next, contents, base);
        undo.push(() => this.write(next, now.text, saved.hash));
      }
      for (const f of planned) {
        const saved = await this.write(f.path, f.text, hashOf(f.original));
        undo.push(() => this.write(f.path, f.original, saved.hash));
      }
      await rememberMove(this.root, note, next);
    } catch (error) {
      const failed: unknown[] = [];
      for (const restore of undo.reverse()) {
        try { await restore(); } catch (failure) { failed.push(failure); }
      }
      if (failed.length) throw new VaultError(409, '이름 변경 복구 중 충돌했습니다. 문서를 확인하세요. ' + failed.join(', '));
      throw error;
    }
    return { path: next, updated: planned.map(f => f.path), outside };
  }

  /** Deletes a memo. Links to it stay as written and show as missing. */
  async remove(note: string, base: string): Promise<{ path: string }> {
    await this.mine(note, base);
    await unlink(this.file(note));
    return { path: note };
  }
}
