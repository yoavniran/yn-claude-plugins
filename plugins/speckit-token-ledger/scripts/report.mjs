#!/usr/bin/env node
// Query the token-usage.json ledgers of a spec-kit repo (and its git worktrees), plus usage not committed yet.
// Usage: report.mjs [--spec <number|name>]... [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--last N] [--all] [--cwd <dir>]
// With no selector it reports the spec of the current branch/worktree, or every spec if there is none.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { LEDGER_FILE, computeTotals, loadPending, repoId } from './ledger.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SPEC_NUM_RE = /(?:^|[/\\])(\d{3,})-[\w.-]+/;

function git(cwd, ...args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** The checkout roots to scan: every worktree of the repo containing cwd, or cwd itself outside git. */
function checkoutRoots(cwd) {
  const list = git(cwd, 'worktree', 'list', '--porcelain');
  if (!list) return [git(cwd, 'rev-parse', '--show-toplevel') ?? cwd];
  return list.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length));
}

/** Ledgers by spec name; copies of one spec from several worktrees are merged by entry id (the later copy of an entry wins). `pending` is this machine's uncommitted usage. */
export function loadLedgers(roots, pending = []) {
  const specs = new Map();
  const add = (name, entries) => {
    const byId = specs.get(name) ?? new Map();
    for (const e of entries) {
      const prev = byId.get(e.id);
      if (!prev || (e.endedAt ?? '') > (prev.endedAt ?? '')) byId.set(e.id, e);
    }
    specs.set(name, byId);
  };
  for (const root of roots) {
    const specsDir = join(root, 'specs');
    if (!existsSync(specsDir)) continue;
    for (const name of readdirSync(specsDir)) {
      const path = join(specsDir, name, LEDGER_FILE);
      if (!existsSync(path)) continue;
      add(name, JSON.parse(readFileSync(path, 'utf8')).entries ?? []);
    }
  }
  for (const { name, entries } of pending) add(name, entries);
  return new Map([...specs].map(([name, byId]) => [name, [...byId.values()]]));
}

/** The spec the current branch, worktree or directory belongs to (spec-kit names them NNN-short-name). */
export function currentSpecNumber(cwd) {
  for (const hint of [git(cwd, 'branch', '--show-current'), git(cwd, 'rev-parse', '--show-toplevel'), cwd]) {
    const m = hint && hint.match(SPEC_NUM_RE);
    if (m) return Number(m[1]);
  }
  return null;
}

const specNumber = (name) => Number(name.match(/^(\d+)/)?.[1] ?? NaN);
const localDate = (iso) => new Date(iso).toLocaleDateString('sv'); // sv locale formats as YYYY-MM-DD in local time

function matchesSpec(name, selector) {
  return /^\d+$/.test(selector) ? specNumber(name) === Number(selector) : name.includes(selector);
}

export function report(ledgers, { spec = [], since, until, last, all = false, current = null }) {
  for (const d of [since, until]) if (d && !DATE_RE.test(d)) throw new Error(`dates must be YYYY-MM-DD, got "${d}"`);
  if (last !== undefined && !(Number.isInteger(last) && last > 0)) throw new Error(`--last must be a positive integer, got "${last}"`);

  const useCurrent = !spec.length && !since && !until && !last && !all && current !== null;
  let names = [...ledgers.keys()].sort((a, b) => specNumber(b) - specNumber(a));
  if (spec.length) names = names.filter((n) => spec.some((s) => matchesSpec(n, s)));
  if (useCurrent) names = names.filter((n) => specNumber(n) === current);

  const specs = [];
  for (const name of names) {
    const entries = ledgers.get(name).filter((e) => {
      const day = localDate(e.startedAt);
      return (!since || day >= since) && (!until || day <= until);
    });
    if (!entries.length) continue;
    const started = entries.map((e) => e.startedAt).sort();
    specs.push({ spec: name, firstAt: started[0], lastAt: started.at(-1), totals: computeTotals(entries), entries });
  }
  const selected = last ? specs.slice(0, last) : specs;
  return {
    query: { spec, since, until, last, scope: useCurrent ? `current spec (${current})` : spec.length || last || since || until ? 'filtered' : 'all specs' },
    specs: selected.map(({ entries, ...rest }) => rest),
    totals: computeTotals(selected.flatMap((s) => s.entries)),
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      spec: { type: 'string', multiple: true, default: [] },
      since: { type: 'string' },
      until: { type: 'string' },
      last: { type: 'string' },
      all: { type: 'boolean', default: false },
      cwd: { type: 'string', default: process.cwd() },
    },
  });
  const cwd = resolve(values.cwd);
  const ledgers = loadLedgers(checkoutRoots(cwd), loadPending(repoId(cwd)));
  if (!ledgers.size) {
    console.log(JSON.stringify({ error: `no token usage recorded for the specs in ${cwd} or its git worktrees` }));
    return;
  }
  const result = report(ledgers, {
    spec: values.spec,
    since: values.since,
    until: values.until,
    last: values.last === undefined ? undefined : Number(values.last),
    all: values.all,
    current: currentSpecNumber(cwd),
  });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(`token report: ${err.message}`);
    process.exitCode = 1;
  }
}
