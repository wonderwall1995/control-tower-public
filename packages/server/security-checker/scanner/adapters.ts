import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScriptRun, Step } from '@control-tower/shared/script-scan.ts';
import { execute } from './engine.ts';

const security = fileURLToPath(new URL('../../../../../../security/', import.meta.url));
const scripts = /\.[cm]?[jt]sx?$/i;
const powershell = /\.ps[dm]?1$/i;
const dependencies = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|requirements\.txt)$/;
type Check = (name: string, task: (step: Step) => Promise<void>) => Promise<boolean>;

export async function adapters(run: ScriptRun, folder: string, signal: AbortSignal, step: Check, external: boolean) {
  const work = path.dirname(folder);
  const files = run.files.filter(f => !f.excluded);
  const source = (name: string) => path.join(folder, name);
  const version = async (tool: string, args = ['--version']) => (await execute(tool, args, work, signal)).trim().split('\n')[0];
  const mark = (pattern: RegExp, tool: string) => {
    for (const file of files) if (pattern.test(file.path)) file.checked.push(tool);
  };
  const js = files.filter(f => scripts.test(f.path));
  if (js.length) await step('ESLint Security', async row => {
    const cli = path.join(security, 'eslint/node_modules/eslint/bin/eslint.js');
    row.version = await version(process.execPath, [cli, '--version']);
    const output = path.join(work, 'eslint.json');
    await execute(process.execPath, [cli, '--config', path.join(security, 'eslint/eslint.config.mjs'),
      '--no-inline-config', '--no-warn-ignored', '--format', 'json', '--output-file', output, '.'], folder, signal, [0, 1]);
    const rows = JSON.parse(await readFile(output, 'utf8')) as { filePath: string; messages: { ruleId: string; line: number; fatal?: boolean }[] }[];
    const expected = new Map(js.map(f => [f.path, f]));
    for (const result of rows) {
      const file = path.relative(folder, result.filePath).replaceAll('\\', '/');
      const entry = expected.get(file);
      if (!entry) throw new Error();
      expected.delete(file);
      if (!result.messages.some(m => m.fatal)) entry.checked.push(row.tool);
      for (const message of result.messages) {
        run.findings.push({ tool: row.tool, rule: message.ruleId ?? 'parse-error', file, line: message.line });
        if (message.fatal) row.state = 'failed';
      }
    }
    if (expected.size) throw new Error();
  });
  if (files.some(f => f.path.endsWith('.py'))) await step('Bandit', async row => {
    row.version = await version('bandit');
    const output = path.join(work, 'bandit.json');
    await execute('bandit', ['-r', folder, '-f', 'json', '-ll', '--ignore-nosec', '--ini', path.join(security, 'bandit.ini'), '-o', output], work, signal, [0, 1]);
    const report = JSON.parse(await readFile(output, 'utf8'));
    if (report.errors.length) throw new Error();
    for (const finding of report.results) run.findings.push({ tool: row.tool, rule: finding.test_id,
      file: path.relative(folder, finding.filename).replaceAll('\\', '/'), line: finding.line_number, severity: finding.issue_severity });
    mark(/\.py$/, row.tool);
  });
  if (files.some(f => powershell.test(f.path))) await step('PSScriptAnalyzer', async row => {
    const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
    const output = await execute(shell, ['-NoProfile', '-NonInteractive', '-File', path.join(security, 'scan-powershell.ps1'), '-SourceRoot', folder], work, signal);
    const report = JSON.parse(output);
    if (report.status === 'not_run') { row.state = 'unsupported'; row.detail = 'PSScriptAnalyzer 미설치'; return; }
    if (report.scanned_files !== files.filter(f => powershell.test(f.path)).length) throw new Error();
    for (const finding of report.findings) {
      const matches = files.filter(f => path.basename(f.path) === finding.file);
      run.findings.push({ tool: row.tool, rule: finding.rule, file: matches.length === 1 ? matches[0].path : undefined,
        line: finding.line, severity: finding.severity, evidence: matches.length > 1 ? '같은 파일명 여러 개' : undefined });
    }
    mark(powershell, row.tool);
  });
  const locks = files.filter(f => dependencies.test(f.path));
  for (const [index, file] of locks.entries()) await step('감사 · ' + file.path, async row => {
    if (!external) {
      row.state = 'unsupported';
      row.detail = '외부 감사 미선택';
      return;
    }
    const dir = path.join(work, 'audit-' + index);
    await mkdir(dir);
    const name = path.basename(file.path);
    await copyFile(source(file.path), path.join(dir, name));
    if (name === 'requirements.txt') {
      const text = await readFile(source(file.path), 'utf8');
      if (text.split('\n').some(line => line.trim() && !line.trim().startsWith('#') &&
        !/^(?:[a-z0-9_.-]+==[a-z0-9_.+-]+\s+)?--hash=sha256:[a-f0-9]{64}$/i.test(line.trim()))) {
        row.state = 'unsupported';
        row.detail = '고정 버전과 해시가 있는 단순 목록만 지원';
        return;
      }
      row.version = await version('pip-audit');
      const output = await execute('pip-audit', ['--require-hashes', '--disable-pip', '--no-deps', '-r', name, '--format=json', '--progress-spinner=off'], dir, signal, [0, 1]);
      for (const dep of JSON.parse(output).dependencies) for (const issue of dep.vulns) {
        run.findings.push({ tool: row.tool, rule: issue.id, file: file.path, package: dep.name, installed: dep.version, fix: issue.fix_versions.join(', ') });
      }
    } else {
      const pnpm = name === 'pnpm-lock.yaml';
      const cli = path.join(path.dirname(process.execPath), 'node_modules', pnpm ? 'corepack/dist/pnpm.js' : 'npm/bin/npm-cli.js');
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'sc-audit', version: '1.0.0', private: true, ...(pnpm ? { packageManager: 'pnpm@12.23.0' } : {}) }));
      row.version = await version(process.execPath, [cli, '--version']);
      const output = await execute(process.execPath, [cli, 'audit', '--json', ...(pnpm ? [] : ['--package-lock-only', '--ignore-scripts'])], dir, signal, [0, 1]);
      const report = JSON.parse(output);
      if (report.error || !report.metadata) throw new Error();
      if (report.advisories) {
        for (const issue of Object.values(report.advisories) as any[]) {
          run.findings.push({ tool: row.tool, rule: issue.github_advisory_id ?? String(issue.id), package: issue.module_name,
            range: issue.vulnerable_versions, fix: issue.patched_versions, severity: issue.severity, file: file.path });
        }
      } else if (report.vulnerabilities) {
        for (const item of Object.values(report.vulnerabilities) as any[]) for (const issue of item.via) {
          if (typeof issue !== 'string') run.findings.push({ tool: row.tool, rule: issue.url?.split('/').pop() ?? String(issue.source),
            package: issue.name, range: issue.range, severity: issue.severity, file: file.path });
        }
      } else throw new Error();
    }
    file.checked.push(row.tool);
  });
  const uncovered = files.filter(f => path.basename(f.path) === 'package.json' &&
    !locks.some(lock => path.posix.dirname(lock.path) === '.' || f.path.startsWith(path.posix.dirname(lock.path) + '/')));
  if (uncovered.length) run.steps.push({ tool: '잠금 파일 누락', state: 'unsupported', detail: uncovered.length + '개 package.json' });
  const unsupported = files.filter(f => /\.(java|kt|dart|go|rs|cs|vue|svelte|rb|php|c|cpp|swift|astro)$|(^|\/)(yarn.lock|pubspec.lock|go.sum|Cargo.lock|poetry.lock|uv.lock)$/i.test(f.path));
  if (unsupported.length) run.steps.push({ tool: '미지원 분석', state: 'unsupported', detail: unsupported.length + '개 파일 · 비밀값 검사만 지원' });
}
