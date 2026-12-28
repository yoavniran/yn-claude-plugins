import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { report, loadLedgers, currentSpecNumber } from '../scripts/report.mjs';

// local-time noon so the local date never shifts across a timezone boundary
const at = (day) => new Date(`${day}T12:00:00`).toISOString();
const entry = (id, day, step, total, cost = 0.01) => ({
  id, step, startedAt: at(day), endedAt: at(day), sessionId: id.split('#')[0], machine: 'laptop',
  models: { 'claude-opus-5-5': { input: total, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, costUSD: cost } },
  tokens: { input: total, output: 0, cacheWrite: 0, cacheRead: 0, total }, costUSD: cost,
});

const ledgers = new Map([
  ['001-alpha', [entry('a#0', '2026-11-28', 'specify', 100), entry('a#1', '2026-12-02', 'plan', 200)]],
  ['002-beta', [entry('b#0', '2026-12-05', 'implement', 300)]],
  ['003-gamma', [entry('c#0', '2026-12-11', 'specify', 400)]],
]);

test('defaults to the current spec, else all specs', () => {
  const cur = report(ledgers, { current: 2 });
  assert.deepEqual(cur.specs.map((s) => s.spec), ['002-beta']);
  assert.match(cur.query.scope, /current spec/);
  assert.equal(report(ledgers, {}).specs.length, 3);
  assert.equal(report(ledgers, { current: 2, all: true }).specs.length, 3, '--all overrides the current spec');
});

test('selects by spec number or name', () => {
  assert.deepEqual(report(ledgers, { spec: ['1'], current: 2 }).specs.map((s) => s.spec), ['001-alpha']);
  assert.deepEqual(report(ledgers, { spec: ['gamma', '002'] }).specs.map((s) => s.spec), ['003-gamma', '002-beta']);
});

test('filters entries by inclusive local date range and recomputes totals', () => {
  const r = report(ledgers, { since: '2026-12-01', until: '2026-12-10' });
  assert.deepEqual(r.specs.map((s) => s.spec), ['002-beta', '001-alpha']);
  assert.equal(r.specs[1].totals.tokens.total, 200, 'entry before the range is excluded');
  assert.equal(r.totals.tokens.total, 500);
  assert.equal(r.totals.costUSD, 0.02);
});

test('last N picks the highest spec numbers with usage', () => {
  const r = report(ledgers, { last: 2 });
  assert.deepEqual(r.specs.map((s) => s.spec), ['003-gamma', '002-beta']);
  assert.equal(r.totals.tokens.total, 700);
});

test('rejects malformed dates and counts', () => {
  assert.throws(() => report(ledgers, { since: 'Dec 1' }), /YYYY-MM-DD/);
  assert.throws(() => report(ledgers, { last: 0 }), /positive integer/);
});

test('merges copies of a ledger from several checkouts by entry id', () => {
  const write = (root, entries) => {
    mkdirSync(join(root, 'specs', '001-alpha'), { recursive: true });
    writeFileSync(join(root, 'specs', '001-alpha', 'token-usage.json'), JSON.stringify({ spec: '001-alpha', entries }));
  };
  const main = mkdtempSync(join(tmpdir(), 'ledger-main-'));
  const wt = mkdtempSync(join(tmpdir(), 'ledger-wt-'));
  const stale = entry('a#0', '2026-12-01', 'specify', 10);
  const fresh = { ...stale, endedAt: at('2026-12-02'), tokens: { ...stale.tokens, total: 50 } };
  write(main, [stale]);
  write(wt, [fresh, entry('a#1', '2026-12-03', 'plan', 5)]);
  const merged = loadLedgers([main, wt]).get('001-alpha');
  assert.equal(merged.length, 2);
  assert.equal(merged.find((e) => e.id === 'a#0').tokens.total, 50, 'later copy of an entry wins');
});

test('includes usage that is not committed yet', () => {
  const pending = [{ name: '009-new', entries: [entry('p#0', '2026-12-03', 'plan', 7)] }];
  assert.equal(report(loadLedgers([], pending), {}).totals.tokens.total, 7);
});

test('detects the current spec from the branch name', () => {
  const repo = mkdtempSync(join(tmpdir(), 'ledger-git-'));
  const run = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  run('init', '-q', '-b', '042-card-avatar');
  assert.equal(currentSpecNumber(repo), 42);
  run('checkout', '-q', '-b', 'main');
  assert.equal(currentSpecNumber(repo), null);
});
