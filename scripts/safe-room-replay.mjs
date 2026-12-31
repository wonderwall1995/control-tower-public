// Insight 002. Keep the historical corpus independent of later edits and local notes.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { context, terms } from '../packages/server/safe-room/context.ts';
import { blocks, findIds, inVault, plain, withoutCode } from '../packages/shared/safe-room/links.ts';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const revision = '4fad5d29f033d2dd271546ea39187e8ea9ea1d3b';
const git = (args, input) => execFileSync('git', args, { cwd, input, maxBuffer: 64 * 1024 ** 2 });
const paths = git(['ls-tree', '-rz', '--name-only', revision]).toString().split('\0').filter(inVault).sort();
const data = git(['cat-file', '--batch'], paths.map(p => revision + ':' + p + '\n').join(''));
let offset = 0;
const files = paths.map(path => {
  const end = data.indexOf(10, offset);
  const [oid, type, size] = data.toString('utf8', offset, end).split(' ');
  if (type !== 'blob') throw new Error(path);
  offset = end + 1 + Number(size) + 1;
  return { path, oid, text: data.toString('utf8', end + 1, offset - 1) };
});
const manifest = files.map(({ path, oid }) => [path, oid]);
const digest = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
const groups = JSON.parse(readFileSync(new URL('../packages/server/safe-room/rewordings.json', import.meta.url)));
const variants = [];
for (const [expected, topics] of Object.entries(groups)) {
  for (const [topic, questions] of Object.entries(topics)) {
    for (const question of questions) {
      const answer = context(question, files);
      const pass = (answer.result === 'supported') === (expected === 'supported');
      variants.push({ topic, question, expected, actual: answer.result, pass, top: answer.evidence[0]?.path });
    }
  }
}

const ids = text => [...new Set(findIds(withoutCode(text)).filter(i => !i.prefix).map(i => i.kind + '-' + i.number))];
const clean = text => plain(text).replace(/(REQ|DEC)-\d{4}/g, ' ').replace(/\d{4}-\d{2}-\d{2}/g, ' ');
const words = text => terms(clean(text)).map(w => w.toLowerCase());
const task = path => /REQ-\d{4}/.exec(path)?.[0] ?? path;
const summary = path => /handoff\.md|context\.md/.test(path);
const units = [];
for (const { path, text } of files) {
  if (path.startsWith('docs/legacy/') || path.includes('insight001')) continue;
  let unit;
  for (const block of blocks(text)) {
    const heading = block.kind === 'heading';
    if (!unit || (heading && (!path.endsWith('decisions.md') || block.level <= 2))) {
      const id = /^DEC-\d{4}/.exec(plain(block.text))?.[0] ?? (/REQ-\d{4}\/README/.test(path) ? task(path) : null);
      unit = { path, id, title: heading ? plain(block.text).toLowerCase() : '', lines: [] };
      units.push(unit);
    }
    unit.lines.push(...block.text.split('\n'));
  }
}
const queries = new Map();
const reasons = new Map();
const decisions = new Map();
for (const unit of units) {
  const text = unit.lines.join('\n');
  unit.text = clean(text).toLowerCase();
  unit.cites = ids(text).filter(id => id !== unit.id);
  unit.bags = unit.lines.map(line => new Set(words(line)));
  if (unit.id?.startsWith('DEC') && !decisions.has(unit.id)) decisions.set(unit.id, unit);
  for (const line of unit.lines) {
    const targets = ids(line).filter(id => id.startsWith('DEC'));
    for (const target of targets) {
      if (target === unit.id) continue;
      if (!reasons.has(target)) reasons.set(target, []);
      reasons.get(target).push({ path: unit.path, line, bag: new Set(words(line)) });
    }
    if (unit.path.endsWith('decisions.md') || targets.length !== 1) continue;
    const tokens = words(line).slice(0, 12);
    const key = targets[0] + tokens.join();
    if (tokens.length >= 4 && !queries.has(key)) queries.set(key, { path: unit.path, line, target: targets[0], tokens });
  }
}

function overlap(a, b) {
  const shared = [...a].filter(word => b.has(word)).length;
  return shared / Math.max(1, Math.min(a.size, b.size));
}

function lexical(tokens, pool, extra) {
  const weights = tokens.map(word => {
    const df = units.filter(unit => unit.text.includes(word)).length;
    return Math.log(1 + units.length / Math.max(1, df));
  });
  return pool.map(unit => {
    const text = extra && unit.id ? unit.text + ' ' + extra(unit) : unit.text;
    let score = 0;
    tokens.forEach((word, i) => {
      const count = text.split(word).length - 1;
      score += weights[i] * count * 2.2 / (count + 1.2) * (unit.title.includes(word) ? 1.5 : 1);
    });
    return [unit, score];
  }).filter(([, score]) => score > 0).sort((a, b) => b[1] - a[1]);
}

function spread(base, pool) {
  const byId = new Map();
  for (const unit of pool) if (unit.id && !byId.has(unit.id)) byId.set(unit.id, unit);
  let active = new Map(base.slice(0, 5).map(([unit, score]) => [unit, score / base[0][1]]));
  const total = new Map();
  for (let step = 0; step < 2; step++) {
    const next = new Map();
    for (const [unit, score] of active) {
      const targets = unit.cites.map(id => byId.get(id)).filter(Boolean);
      for (const target of targets) {
        next.set(target, (next.get(target) ?? 0) + 0.6 * score / targets.length);
      }
    }
    for (const [target, score] of next) total.set(target, (total.get(target) ?? 0) + score);
    active = next;
  }
  return [...total].sort((a, b) => b[1] - a[1]);
}

function fuse(base, graph) {
  const scores = new Map();
  for (const list of [base.slice(0, 50), graph]) {
    list.forEach(([unit], i) => scores.set(unit, (scores.get(unit) ?? 0) + 1 / (61 + i)));
  }
  return [...scores].sort((a, b) => b[1] - a[1]);
}

const rows = [];
for (const query of queries.values()) {
  const { path, target, tokens, line } = query;
  const decision = decisions.get(target);
  if (!decision || summary(path)) continue;
  const bag = new Set(words(line));
  const exclude = source => summary(source) || task(source) === task(path);
  const pool = units.filter(u => !exclude(u.path) && (u.id?.startsWith('DEC') ||
    !u.bags.some(other => other.size >= 3 && overlap(bag, other) >= 0.5)));
  const extra = unit => (reasons.get(unit.id) ?? [])
    .filter(r => !exclude(r.path) && overlap(bag, r.bag) < 0.5)
    .map(r => clean(r.line)).join(' ').toLowerCase();
  const base = lexical(tokens, pool);
  const enriched = lexical(tokens, pool, extra);
  const graph = spread(base, pool);
  const methods = { base, enriched, graph, fused: fuse(base, graph), enrichedFused: fuse(enriched, spread(enriched, pool)) };
  const ranks = {};
  for (const [method, list] of Object.entries(methods)) {
    ranks[method] = list.findIndex(([unit]) => unit.id === target) + 1;
  }
  const share = tokens.filter(word => decision.text.includes(word)).length / tokens.length;
  rows.push({ ...query, share, ranks });
}

const failures = variants.filter(v => !v.pass);
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ revision, digest, manifest, variants, rows }, null, 2));
} else {
  console.log(revision, digest, '표현 변경 오판', failures.length, '/', variants.length);
  for (const failure of failures) console.log(failure.question, failure.actual);
  for (const subset of [rows, rows.filter(r => r.share >= 0.5), rows.filter(r => r.share < 1/3)]) {
    console.log('문항', subset.length);
    for (const method of Object.keys(rows[0].ranks)) {
      const ranks = subset.map(r => r.ranks[method]);
      const hits = ranks.filter(rank => rank > 0 && rank <= 3).length;
      const mrr = ranks.reduce((sum, rank) => sum + (rank ? 1 / rank : 0), 0) / ranks.length;
      console.log(method, hits, Math.round(100 * hits / ranks.length) + '%', 'MRR', mrr.toFixed(3));
    }
  }
}
if (failures.length || variants.length !== 62 || rows.length !== 130) process.exitCode = 1;
