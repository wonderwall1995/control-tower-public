// What the test-writing agents must not see (DEC-0049, DEC-0051): developer tests, test tooling and agent instructions.
import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

const HIDDEN_DIRS = /^(tests?|__tests?__|__mocks__|e2e|cypress|playwright|test-results|coverage|\.claude|\.codex|\.agents|\.cursor|\.git)$/i;
/** `spec`/`specs` hold tests in some projects and API contracts in others: only code is taken from them. */
const SPEC_DIRS = /^specs?$/i;
const AGENT_FILES = ['claude.md', 'agents.md', 'gemini.md', '.mcp.json'];
const CODE = ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'vue', 'svelte', 'py', 'rb', 'go', 'java', 'kt', 'cs', 'php'];
const CONTRACT = ['yaml', 'yml', 'json', 'graphql', 'gql', 'proto'];
const TEST_MODULES = ['@playwright/test', 'playwright', 'vitest', '@jest/globals', 'cypress', 'node:test', '@testing-library/react', '@testing-library/dom', 'supertest'];

export function isTestFile(name: string): boolean {
  const lower = name.toLowerCase(), parts = lower.split('.');
  const ext = parts.length > 1 ? parts.at(-1)! : '', stem = parts[0]!;
  if (AGENT_FILES.includes(lower)) return true;
  if (CONTRACT.includes(ext) && /openapi|swagger|schema/.test(lower)) return false;
  // x.test.ts, x.spec.d.ts, x.stories.tsx
  if (parts.slice(1, -1).some(p => ['test', 'spec', 'cy', 'e2e', 'stories'].includes(p))) return true;
  // client_test.go, client_spec.rb, test_client.py
  if (CODE.includes(ext) && (/_(test|spec)$/.test(stem) || (ext === 'py' && stem.startsWith('test_')))) return true;
  if (['vitest', 'jest', 'playwright', 'cypress'].includes(stem) && CODE.includes(ext)) return true;
  // A list of test ids is test material; `testId.ts` is product code.
  return lower.includes('testid') && ['md', 'txt', 'json', 'csv'].includes(ext);
}

/** By path only, for names that come from a diff. */
export function isHidden(file: string): boolean {
  const parts = file.split('/'), name = parts.pop()!;
  const ext = name.toLowerCase().split('.').at(-1)!;
  return parts.some(p => HIDDEN_DIRS.test(p) || (SPEC_DIRS.test(p) && CODE.includes(ext))) || isTestFile(name);
}

export const usesTestTools = (name: string, text: string) => CODE.includes(name.toLowerCase().split('.').at(-1)!)
  && TEST_MODULES.some(m => [`from '${m}'`, `from "${m}"`, `require('${m}')`, `require("${m}")`].some(s => text.includes(s)));

async function importsTestTools(file: string, size: number) {
  return size <= 512 * 1024 && CODE.includes(file.toLowerCase().split('.').at(-1)!) && usesTestTools(file, await readFile(file, 'utf8'));
}

/** Removes them from an exported copy and returns what was removed, so the person can see what the agents did not get. */
export async function sanitize(root: string, dir = root, inSpec = false): Promise<string[]> {
  const removed: string[] = [];
  for (const name of await readdir(dir)) {
    const file = path.join(dir, name);
    const info = await lstat(file);
    const gone = info.isSymbolicLink() || (info.isDirectory() ? HIDDEN_DIRS.test(name)
      : isTestFile(name) || (inSpec && CODE.includes(name.toLowerCase().split('.').at(-1)!)) || await importsTestTools(file, info.size));
    if (gone) { await rm(file, { recursive: true, force: true }); removed.push(path.relative(root, file).replaceAll('\\', '/') + (info.isDirectory() ? '/' : '')); }
    else if (info.isDirectory()) removed.push(...await sanitize(root, file, inSpec || SPEC_DIRS.test(name)));
  }
  return removed;
}

/** A pull request description without its testing notes: sections about tests, and code blocks that are tests. */
export function cleanRequirement(body: string): string {
  const out: string[] = [];
  let skipLevel = 0, fence: string[] | null = null;
  for (const line of body.split(/\r?\n/)) {
    if (fence) {
      fence.push(line);
      if (line.trimStart().startsWith('```')) {
        const code = fence.join('\n');
        if (!skipLevel && !['expect(', 'test(', 'it(', 'describe(', 'cy.', 'assert'].some(s => code.includes(s))) out.push(...fence);
        fence = null;
      }
      continue;
    }
    if (line.trimStart().startsWith('```')) { fence = [line]; continue; }
    const level = line.length - line.replace(/^#+/, '').length;
    if (level) {
      if (skipLevel && level > skipLevel) continue;
      skipLevel = /test|테스트|e2e|검증 방법/i.test(line) ? level : 0;
    }
    if (!skipLevel) out.push(line);
  }
  return out.join('\n');
}
