import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newTabName } from "./api.ts";
import { addBook, focused, listBooks, removeBook } from "./books.ts";
import { parseConfig, type Config } from "./config.ts";
import { mountTc } from "./mount.ts";
import { MemoryProvider } from "./provider.ts";
import { savedKey, withKeyFile } from "./providers.ts";
import { JsonStore } from "./store.ts";
import { testDashboard } from "./test-dashboard.ts";

const OTHER = "OtherSpreadsheetId_1234567890";

test("new tab name is MM.DD.HH.MM and never reuses a title", () => {
  const now = new Date(2026, 0, 2, 3, 4);
  assert.equal(newTabName(["TC"], now), "01.02.03.04");
  assert.equal(newTabName(["01.02.03.04"], now), "01.02.03.04 (2)");
  assert.equal(newTabName(["01.02.03.04", "01.02.03.04 (2)"], now), "01.02.03.04 (3)");
});

test("export writes this Suite into a new tab and leaves every existing tab as it was", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tc-export-"));
  const cfg = parseConfig({ provider: { type: "file", path: "sheet.json" }, sheet: "TC", idColumn: "ID", columns: ["ID", "동작"], dataDir: "d" }, dir);
  const provider = new MemoryProvider({ TC: [["ID"], ["keep"]] });
  const store = new JsonStore(cfg.sources[0]!.dataDir);
  await store.write("T1", { ID: "T1", 동작: "=1+1", 평가: "ok" });
  const dash = testDashboard(cfg, async () => provider);
  const port = await dash.listen(0);
  const send = async (body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/sources/0/export-sheet`, { method: "POST", headers: { "x-tc2j-token": dash.token, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() as { name: string; rows: number } };
  };
  try {
    const preview = await send({});
    assert.equal(preview.status, 200);
    assert.equal(provider.sheets.size, 1); // a preview writes nothing
    const first = await send({ apply: true });
    const second = await send({ apply: true });
    assert.equal(first.status, 200);
    assert.notEqual(first.data.name, second.data.name);
    assert.deepEqual(provider.sheets.get(first.data.name), [["ID", "동작", "평가"], ["T1", "=1+1", "ok"]]);
    assert.deepEqual(provider.sheets.get("TC"), [["ID"], ["keep"]]);
  } finally { dash.server.close(); await rm(dir, { recursive: true, force: true }); }
});

async function rootBook() {
  const dir = await mkdtemp(join(tmpdir(), "tc-books-"));
  const root = join(dir, "tc-to-json.config.json");
  await writeFile(root, JSON.stringify({ provider: { type: "sheets", spreadsheetId: "MainSpreadsheetId_1234567890", keyFile: "k.json" }, sheet: "TC", idColumn: "ID", dataDir: "." }));
  return { dir, root };
}

test("each TC URL gets its own folder; removing it from the list keeps the folder", async () => {
  const { dir, root } = await rootBook();
  try {
    await assert.rejects(addBook(root, { url: "https://example.com/x", name: "a" }), /스프레드시트/);
    await assert.rejects(addBook(root, { url: "MainSpreadsheetId_1234567890", name: "a" }), /이미 등록/);
    await addBook(root, { url: `https://docs.google.com/spreadsheets/d/${OTHER}/edit#gid=0`, name: "결제" });
    const config = join(dir, "books", OTHER, "tc-to-json.config.json");
    const made = parseConfig(JSON.parse(await readFile(config, "utf8")), join(dir, "books", OTHER));
    assert.equal(made.sources[0]!.dataDir, join(dir, "books", OTHER));
    assert.equal(made.provider.type === "sheets" && made.provider.keyFile, join(dir, "k.json"));
    assert.deepEqual((await listBooks(root)).map((b) => [b.name, b.focused]), [["기본", true], ["결제", false]]);
    await removeBook(root, OTHER);
    assert.equal((await focused(root)).configPath, root);
    await readFile(config);
    await assert.rejects(removeBook(root, "default"), /뺄 수 없/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a page showing another TC cannot reach the focused one", async () => {
  const { dir, root } = await rootBook();
  const handle = mountTc({ configPath: root, origins: [] });
  const server = createServer((req, res) => { void handle(req, res, new URL(req.url!, "http://localhost")); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/tc`;
  try {
    const { token } = await (await fetch(`${base}/session`)).json() as { token: string };
    const headers = { "x-tc2j-token": token, "content-type": "application/json" };
    const books = async (body: unknown) => (await fetch(`${base}/books`, { method: "POST", headers, body: JSON.stringify(body) })).status;
    assert.equal((await fetch(`${base}/books`)).status, 403);
    assert.equal(await books({ action: "add", url: OTHER, name: "b" }), 200);
    assert.equal(await books({ action: "focus", id: OTHER }), 200);
    assert.equal((await fetch(`${base}/columns`, { headers: { ...headers, "x-tc-book": "default" } })).status, 409);
    assert.equal((await fetch(`${base}/columns`, { headers: { ...headers, "x-tc-book": OTHER } })).status, 200); // same token after the switch
  } finally { server.close(); await rm(dir, { recursive: true, force: true }); }
});

test("pasted key wins over the path; the environment only when asked for", () => {
  const cfg = () => ({ provider: { type: "sheets", spreadsheetId: "x", credentialsEnv: "TC_TEST_KEY", keyFile: "/config.json" } }) as unknown as Config;
  const keyOf = (c: Config) => (c.provider as { keyFile?: string }).keyFile;
  assert.equal(savedKey({ keyFile: "/path.json" }, { keyJson: "{}" }).key, "{}");
  process.env.TC_TEST_KEY = "/env.json";
  try {
    const kept = cfg(); withKeyFile(kept, "/saved.json"); assert.equal(keyOf(kept), "/saved.json");
    const env = cfg(); withKeyFile(env, "/saved.json", true); assert.equal(keyOf(env), "/env.json");
  } finally { delete process.env.TC_TEST_KEY; }
});
