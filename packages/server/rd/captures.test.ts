import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { element, record } from '../../rd/test/qa-helpers.ts';
import { CaptureStore, plainAddress } from './captures.ts';

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);

test('addresses lose their secrets', () => {
  assert.equal(plainAddress('http://user:pw@127.0.0.1:7201/reset?token=abc#x'), 'http://127.0.0.1:7201/reset');
  assert.equal(plainAddress('app:com.example?x=1'), 'app:com.example');
});

test('collect copies captures once, golden is protected, and the product repository is only read', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'rd-captures-'));
  try {
    const shop = path.join(root, 'shop'), dir = path.join(shop, 'qa-captures');
    mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', shop, ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base');
    const signin = record('signin@1440x900', [element(0)]);
    signin.environment.url = 'http://127.0.0.1/signin?token=SECRET';
    writeFileSync(path.join(dir, 'signin@1440x900.json'), JSON.stringify(signin));
    writeFileSync(path.join(dir, 'signin@1440x900.png'), png);
    writeFileSync(path.join(dir, 'broken.json'), '{');
    const before = git('status', '--porcelain', '-uall');

    const store = new CaptureStore(path.join(root, 'store'), async () => [{ name: 'shop', path: shop }]);
    const first = await store.collect('shop');
    assert.deepEqual([first.added, first.known, first.problems.length], [1, 0, 1]);
    assert.match(first.warnings.join(), /\.gitignore/);
    assert.equal(git('status', '--porcelain', '-uall'), before);
    writeFileSync(path.join(shop, '.gitignore'), 'qa-captures/\n');
    const second = await store.collect('shop');
    assert.deepEqual([second.added, second.known, second.warnings], [0, 1, []]);

    const [capture] = (await store.list()).captures;
    assert.equal(capture!.branch, 'main');
    assert.ok(!(await store.record('shop', capture!.id)).includes('SECRET'));
    await store.setGolden('shop', capture!.id, true);
    assert.deepEqual((await store.list()).golden, { 'shop/signin@1440x900': capture!.id });
    await assert.rejects(store.remove('shop', capture!.id), /Golden/);
    await store.setGolden('shop', capture!.id, false);
    await store.remove('shop', capture!.id);
    assert.equal((await store.list()).captures.length, 0);

    await assert.rejects(store.collect('../shop'), /연결된 프로젝트/);
    await assert.rejects(store.record('..', capture!.id), /잘못된/);
    // A link in place of the folder is not followed.
    rmSync(dir, { recursive: true });
    const outside = path.join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'signin@1440x900.json'), JSON.stringify(signin));
    symlinkSync(outside, dir, 'junction');
    assert.equal((await store.collect('shop')).added, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
