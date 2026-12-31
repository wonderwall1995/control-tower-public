import { mkdir, readFile, access } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { atomicWrite, parseJson } from "./store.ts";

/**
 * The TC documents (Google spreadsheets) this workbench can focus on. The root config is the default one.
 * Every other one is a folder books/<spreadsheetId>/ with its own config, so its JSON, history, snapshots
 * and view settings never mix with another document's.
 */
export const DEFAULT_BOOK = "default";
const ID_RE = /^[A-Za-z0-9_-]{20,100}$/;

export interface Book { id: string; name: string; url: string | null; sheet: string; focused: boolean }
interface Registry { focus: string; defaultName?: string; books: Array<{ id: string; name: string }> }
type Raw = Record<string, unknown> & { provider: Record<string, unknown> };

export class BookError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export function spreadsheetIdOf(input: string): string {
  const text = input.trim();
  const id = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? text;
  if (!ID_RE.test(id)) throw new BookError("구글 스프레드시트 주소(https://docs.google.com/spreadsheets/d/…) 또는 시트 ID가 아닙니다.");
  return id;
}

const registryPath = (root: string) => join(dirname(root), "books.json");
const bookConfig = (root: string, id: string) => join(dirname(root), "books", id, "tc-to-json.config.json");
const readRaw = async (path: string) => parseJson(await readFile(path, "utf8")) as Raw;
const exists = (path: string) => access(path).then(() => true, () => false);

async function registry(root: string): Promise<Registry> {
  try {
    const data = parseJson(await readFile(registryPath(root), "utf8")) as Partial<Registry>;
    const books = (data.books ?? []).filter((b) => ID_RE.test(b.id));
    return { focus: books.some((b) => b.id === data.focus) ? data.focus! : DEFAULT_BOOK, defaultName: data.defaultName, books };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { focus: DEFAULT_BOOK, books: [] };
    throw e;
  }
}
const save = (root: string, data: Registry) => atomicWrite(registryPath(root), JSON.stringify(data, null, 2) + "\n");

/** The config file of the focused document. */
export async function focused(root: string): Promise<{ id: string; configPath: string }> {
  const { focus } = await registry(root);
  return { id: focus, configPath: focus === DEFAULT_BOOK ? root : bookConfig(root, focus) };
}

export async function listBooks(root: string): Promise<Book[]> {
  const reg = await registry(root);
  const entries = [{ id: DEFAULT_BOOK, name: reg.defaultName ?? "기본" }, ...reg.books];
  return Promise.all(entries.map(async ({ id, name }) => {
    const raw = await readRaw(id === DEFAULT_BOOK ? root : bookConfig(root, id)).catch(() => undefined);
    const spreadsheetId = raw?.provider?.spreadsheetId;
    const sources = raw?.sources as Array<{ sheet: string }> | undefined;
    return {
      id, name, focused: id === reg.focus,
      url: typeof spreadsheetId === "string" ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` : null,
      sheet: (raw?.sheet as string | undefined) ?? sources?.map((s) => s.sheet).join(", ") ?? "",
    };
  }));
}

/** Registers a spreadsheet. A folder left by an earlier registration is used again as it is. */
export async function addBook(root: string, input: { url?: unknown; name?: unknown; sheet?: unknown }): Promise<string> {
  if (typeof input.url !== "string") throw new BookError("주소가 필요합니다.");
  const id = spreadsheetIdOf(input.url);
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
  if (!name) throw new BookError("이름이 필요합니다.");
  const sheet = typeof input.sheet === "string" && input.sheet.trim() ? input.sheet.trim() : "TC";
  const base = await readRaw(root);
  if (base.provider.type !== "sheets") throw new BookError("Google Sheets 설정에서만 다른 TC URL을 등록할 수 있습니다.");
  const reg = await registry(root);
  if (base.provider.spreadsheetId === id || reg.books.some((b) => b.id === id)) throw new BookError("이미 등록한 스프레드시트입니다.", 409);
  const target = bookConfig(root, id);
  if (!(await exists(target))) {
    const { sources: _sources, rules: _rules, ...rest } = base;
    const keyFile = base.provider.keyFile as string | undefined;
    const config = {
      ...rest,
      provider: { ...base.provider, spreadsheetId: id, ...(keyFile ? { keyFile: isAbsolute(keyFile) ? keyFile : `../../${keyFile}` } : {}) },
      sheet, dataDir: ".", cedDir: "../../ced",
    };
    await mkdir(dirname(target), { recursive: true });
    await atomicWrite(target, JSON.stringify(config, null, 2) + "\n");
  }
  await save(root, { ...reg, books: [...reg.books, { id, name }] });
  return id;
}

export async function focusBook(root: string, id: unknown): Promise<void> {
  const reg = await registry(root);
  if (id !== DEFAULT_BOOK && !reg.books.some((b) => b.id === id)) throw new BookError("등록하지 않은 TC입니다.", 404);
  await save(root, { ...reg, focus: id as string });
}

/** Takes it off the list only; the folder with its JSON and save records stays. */
export async function removeBook(root: string, id: unknown): Promise<void> {
  const reg = await registry(root);
  if (id === DEFAULT_BOOK) throw new BookError("기본 TC는 뺄 수 없습니다.");
  if (!reg.books.some((b) => b.id === id)) throw new BookError("등록하지 않은 TC입니다.", 404);
  await save(root, { ...reg, books: reg.books.filter((b) => b.id !== id), focus: reg.focus === id ? DEFAULT_BOOK : reg.focus });
}
