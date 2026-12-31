import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { accountInfo, computeTotals, processSession, handleHook, priceFor, isSpecBranch, loadPending, repoId, LEDGER_FILE } from '../scripts/ledger.mjs';
import { setAccount } from '../scripts/account.mjs';

const INFO = { machine: 'laptop', accountFor: () => null };
const SPEC_BRANCH = '001-feature';
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'ledger-'));
  mkdirSync(join(root, '.specify'));
  mkdirSync(join(root, 'specs', '001-feature'), { recursive: true });
  writeFileSync(join(root, '.specify', 'keep'), '');
  writeFileSync(join(root, 'specs', '001-feature', 'spec.md'), 'spec');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'init');
  return root;
}

// each repo gets its own pending dir, so tests never touch ~/.claude
const pendingDir = (root) => `${root}-pending`;
const stop = (root, session, info = INFO) => processSession({ cwd: root, ...session }, info, pendingDir(root));
const commitHook = (root, session, { cwd = root, command = 'git commit -m x', info = INFO } = {}) =>
  handleHook({ ...session, cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }, info, pendingDir(root));
const on = (branch, lines) => lines.map((l) => ({ ...l, gitBranch: branch }));
const inputTokens = (root, name = '001-feature') =>
  loadPending(repoId(root), pendingDir(root)).filter((p) => p.name === name).flatMap((p) => p.entries).reduce((n, e) => n + e.tokens.input, 0);

let clock = 0;
const ts = () => new Date(Date.UTC(2026, 0, 1) + (clock += 1000)).toISOString();
const usage = (input, output, extra = {}) => ({ input_tokens: input, output_tokens: output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...extra });

const assistant = (id, u, content = [{ type: 'text', text: 'hi' }], model = 'claude-opus-5-5', cwd) =>
  ({ type: 'assistant', timestamp: ts(), cwd, message: { id, model, usage: u, content } });
const skill = (name) => ({ type: 'tool_use', name: 'Skill', input: { skill: name } });
const write = (path) => ({ type: 'tool_use', name: 'Write', input: { file_path: path, content: 'x' } });
const typed = (cmd) => ({ type: 'user', timestamp: ts(), message: { role: 'user', content: `<command-name>/${cmd}</command-name>\n<command-args></command-args>` } });

function writeSession(dir, sessionId, lines, subagentLines) {
  dir = `${dir}-transcripts`;
  mkdirSync(dir, { recursive: true });
  const transcript = join(dir, `${sessionId}.jsonl`);
  writeFileSync(transcript, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  if (subagentLines) {
    const sub = join(dir, sessionId, 'subagents');
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, 'agent-1.jsonl'), subagentLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  }
  return { session_id: sessionId, transcript_path: transcript };
}

const readLedger = (root) => JSON.parse(readFileSync(join(root, 'specs', '001-feature', LEDGER_FILE), 'utf8'));

test('splits a session into speckit steps, dedupes message ids, counts subagents and pre-command turns', () => {
  const root = makeRepo();
  const spec = join(root, 'specs', '001-feature');
  const lines = [
    assistant('m0', usage(5, 5)), // chatter before the first command -> folded into the first step
    assistant('m1', usage(10, 1), [skill('speckit-specify')]),
    assistant('m2', usage(100, 20), [write(`${spec}/spec.md`)]),
    assistant('m2', usage(100, 20), [{ type: 'text', text: 'same message, second block' }]),
    typed('speckit-plan'),
    assistant('m3', usage(200, 30, { cache_creation_input_tokens: 50, cache_creation: { ephemeral_1h_input_tokens: 50, ephemeral_5m_input_tokens: 0 } })),
    typed('speckit-implement'),
    assistant('m4', usage(300, 40)),
  ];
  const sub = [{ type: 'assistant', timestamp: ts(), isSidechain: true, message: { id: 's1', model: 'claude-sonnet-5-5', usage: usage(1000, 100), content: [] } }];
  const session = writeSession(root, 'sess-a', lines, sub);
  assert.equal(commitHook(root, session).length, 1);

  const ledger = readLedger(root);
  assert.deepEqual(ledger.entries.map((e) => e.step), ['specify', 'plan', 'implement']);
  assert.equal(ledger.entries[0].tokens.input, 5 + 10 + 100, 'pre-command turns folded in, duplicate message id counted once');
  assert.equal(ledger.entries[0].startedAt, lines[0].timestamp, 'folded item starts at the first pre-command turn');
  assert.equal(ledger.entries[1].tokens.cacheWrite, 50);
  assert.equal(ledger.entries[1].models['claude-opus-5-5'].cacheWrite1h, 50);
  assert.ok(ledger.entries[2].models['claude-sonnet-5-5'], 'subagent usage lands in the active step');
  assert.equal(ledger.entries[0].machine, 'laptop');

  const t = ledger.totals;
  assert.equal(t.tokens.input, 5 + 10 + 100 + 200 + 300 + 1000);
  assert.equal(t.byStep.specify.tokens, 5 + 5 + 10 + 1 + 100 + 20);
  assert.equal(t.byMachine.laptop.tokens, t.tokens.total);
  assert.equal(Object.keys(ledger).at(-1), 'totals', 'totals is the bottom object');

  // re-running the hook on the same transcript is idempotent
  commitHook(root, session);
  assert.deepEqual(readLedger(root), ledger);
});

test('a later session without a command continues the last step and keeps the other session entries', () => {
  const root = makeRepo();
  const spec = join(root, 'specs', '001-feature');
  commitHook(root, writeSession(root, 's1', [assistant('a1', usage(1, 1), [skill('speckit-implement')]), assistant('a2', usage(10, 10), [write(`${spec}/tasks.md`)])]));
  // relative path resolved against the line cwd
  const read = { type: 'tool_use', name: 'Bash', input: { command: 'cat specs/001-feature/tasks.md' } };
  commitHook(root, writeSession(root, 's2', on(SPEC_BRANCH, [assistant('b1', usage(7, 7), [read], 'claude-opus-5-5', root)])), { info: { ...INFO, machine: 'desktop' } });

  const ledger = readLedger(root);
  const last = ledger.entries.at(-1);
  assert.equal(last.step, 'implement');
  assert.equal(last.continued, true);
  assert.equal(last.machine, 'desktop');
  assert.equal(ledger.totals.sessions, 2);
  assert.deepEqual(Object.keys(ledger.totals.byMachine).sort(), ['desktop', 'laptop']);
});

test('specify that reads an older spec as a template is recorded on the spec it writes', () => {
  const root = makeRepo();
  mkdirSync(join(root, 'specs', '002-next'));
  const read = { type: 'tool_use', name: 'Bash', input: { command: `cat ${root}/specs/001-feature/spec.md` } };
  commitHook(root, writeSession(root, 's1', [
    assistant('c0', usage(3, 3)), // lead-in turn touching no spec: inherits specify's
    assistant('c1', usage(1, 1), [skill('speckit-specify')]),
    assistant('c2', usage(5, 5), [read]),
    assistant('c3', usage(9, 9), [write(`${root}/specs/002-next/spec.md`)]),
  ]));

  assert.equal(existsSync(join(root, 'specs', '001-feature', LEDGER_FILE)), false, 'nothing lands on the template spec');
  const ledger = JSON.parse(readFileSync(join(root, 'specs', '002-next', LEDGER_FILE), 'utf8'));
  assert.deepEqual(ledger.entries.map((e) => e.step), ['specify'], 'lead-in folds into specify, not a continued step');
  assert.equal(ledger.totals.tokens.input, 3 + 1 + 5 + 9);
});

test('startedAt/endedAt span the run even when subagent lines are read out of order', () => {
  const root = makeRepo();
  const spec = join(root, 'specs', '001-feature');
  const lines = [assistant('d1', usage(1, 1), [skill('speckit-implement')]), assistant('d2', usage(1, 1), [write(`${spec}/tasks.md`)])];
  const late = ts();
  const sub = [
    { type: 'assistant', timestamp: late, message: { id: 'x1', model: 'claude-sonnet-5-5', usage: usage(1, 1), content: [] } },
    { type: 'assistant', timestamp: lines[1].timestamp, message: { id: 'x2', model: 'claude-sonnet-5-5', usage: usage(1, 1), content: [] } },
  ];
  commitHook(root, writeSession(root, 's1', lines, sub));
  assert.equal(readLedger(root).entries[0].endedAt, late);
});

test('sessions that never touch a spec folder write nothing', () => {
  const root = makeRepo();
  const session = writeSession(root, 'x', on(SPEC_BRANCH, [assistant('c1', usage(9, 9), [write(join(root, 'src', 'a.js'))])]));
  assert.deepEqual(stop(root, session), []);
  assert.deepEqual(commitHook(root, session), []);
  assert.equal(existsSync(join(root, 'specs', '001-feature', LEDGER_FILE)), false);
});

test('pricing: longest id match, unknown models are null not guessed, fast mode doubles', () => {
  assert.equal(priceFor('claude-opus-5-5').input, 4);
  assert.equal(priceFor('us.anthropic.claude-opus-5-20260101').input, 5);
  assert.equal(priceFor('some-other-model'), null);

  const root = makeRepo();
  const spec = join(root, 'specs', '001-feature');
  commitHook(root, writeSession(root, 'p', on(SPEC_BRANCH, [
    assistant('d1', usage(1_000_000, 0), [write(`${spec}/spec.md`)]),
    assistant('d2', usage(1_000_000, 0, { speed: 'fast' })),
    assistant('d3', usage(5, 5), [], 'mystery-model'),
  ])));
  const [entry] = readLedger(root).entries;
  assert.equal(entry.models['claude-opus-5-5'].costUSD, 4 + 8);
  assert.equal(entry.models['mystery-model'].costUSD, null);
  assert.deepEqual(entry.unpricedModels, ['mystery-model']);
  assert.equal(entry.costUSD, 12);
});

test('a git commit tool call writes and stages the ledger; other Bash calls do nothing', () => {
  const root = makeRepo();
  const spec = join(root, 'specs', '001-feature');
  const session = writeSession(root, 'sess-c', on(SPEC_BRANCH, [assistant('d1', usage(3, 3), [write(`${spec}/plan.md`)])]));

  assert.deepEqual(commitHook(root, session, { command: 'git status' }), []);
  assert.equal(existsSync(join(spec, LEDGER_FILE)), false);

  commitHook(root, session, { command: 'git add -A && git commit -m "plan"' });
  assert.equal(git(root, 'diff', '--cached', '--name-only'), `specs/001-feature/${LEDGER_FILE}`);
  const [entry] = readLedger(root).entries;
  assert.equal(entry.tokens.total, 6);
  assert.equal('account' in entry, false, 'no account unless configured');
});

test('account is recorded only as configured', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-config-'));
  const account = (mode, extra = {}) => accountInfo('/repo', { CLAUDE_CONFIG_DIR: dir, CLAUDE_PLUGIN_OPTION_ACCOUNT_MODE: mode, ...extra }, join(dir, 'accounts.json'));
  const NAME = { CLAUDE_PLUGIN_OPTION_ACCOUNT_NAME: 'Me' };
  const EMAIL = { CLAUDE_PLUGIN_OPTION_ACCOUNT_EMAIL: 'me@example.com' };

  assert.equal(account('claude'), null, 'no config file');
  writeFileSync(join(dir, '.claude.json'), '{}');
  assert.equal(account('claude'), null, 'not logged in with a Claude account');
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'login@example.com', displayName: 'Lo', fullName: 'Lo Gin', organizationName: 'Org' } }));
  for (const mode of [undefined, '', 'none', 'other']) assert.equal(account(mode, { ...NAME, ...EMAIL }), null, String(mode));
  assert.deepEqual(account('claude', NAME), { name: 'Lo Gin', email: 'login@example.com' });
  assert.deepEqual(account('custom', { ...NAME, ...EMAIL }), { name: 'Me', email: 'me@example.com' });
  assert.deepEqual(account('custom', NAME), { name: 'Me' });
  assert.deepEqual(account('custom', EMAIL), { email: 'me@example.com' });
  assert.equal(account('custom'), null, 'nothing filled in');
});

test("a repo's own account choice wins over the plugin options until it is reset", () => {
  const path = join(mkdtempSync(join(tmpdir(), 'ledger-accounts-')), 'sub', 'accounts.json');
  const env = { CLAUDE_PLUGIN_OPTION_ACCOUNT_MODE: 'custom', CLAUDE_PLUGIN_OPTION_ACCOUNT_NAME: 'Global' };
  setAccount('/a', 'custom', { email: 'a@example.com' }, path);
  assert.deepEqual(accountInfo('/a', env, path), { email: 'a@example.com' });
  assert.deepEqual(accountInfo('/b', env, path), { name: 'Global' }, 'other repos are unaffected');
  setAccount('/a', 'none', {}, path);
  assert.equal(accountInfo('/a', env, path), null);
  setAccount('/a', 'default', {}, path);
  assert.deepEqual(accountInfo('/a', env, path), { name: 'Global' });

  assert.throws(() => setAccount('/a', 'custom', { name: ' ' }, path), /needs --name/);
  assert.throws(() => setAccount('/a', 'claude', { name: 'x' }, path), /only go with custom/);
  assert.throws(() => setAccount('/a', undefined, {}, path), /mode must be/);
});

test('a configured account is on each entry; opting out also drops it from usage saved earlier', () => {
  const root = makeRepo();
  const info = { ...INFO, accountFor: (repo) => (repo === repoId(root) ? { name: 'Me' } : null) };
  const session = (id) => writeSession(root, id, on(SPEC_BRANCH, [assistant(id, usage(1, 0), [write(`${root}/specs/001-feature/plan.md`)])]));
  commitHook(root, session('s1'), { info });
  assert.deepEqual(readLedger(root).entries.map((e) => e.account), [{ name: 'Me' }]);
  commitHook(root, session('s2'));
  assert.deepEqual(readLedger(root).entries.map((e) => 'account' in e), [false, false]);
});

test('totals are split by account only when one is recorded', () => {
  const entry = (total, account) => ({ step: 'plan', sessionId: 's', machine: 'laptop', models: {}, tokens: { total }, ...(account && { account }) });
  assert.equal('byAccount' in computeTotals([entry(1)]), false);
  const { byAccount } = computeTotals([
    entry(1, { name: 'Me', email: 'me@example.com' }), entry(10, { email: 'me@example.com' }), entry(100, { name: 'Jane' }), entry(1000),
    entry(10_000, { email: null, organization: null, auth: 'api-key' }), // written before 0.4.0
  ]);
  assert.deepEqual(Object.fromEntries(Object.entries(byAccount).map(([k, t]) => [k, t.tokens])), { 'me@example.com': 11, Jane: 100, unknown: 11_000 });
});

test('usage after the last commit leaves the checkout clean and lands in the next commit, from any session', () => {
  const root = makeRepo();
  const edit = write(`${root}/specs/001-feature/tasks.md`);
  const first = on(SPEC_BRANCH, [assistant('a1', usage(1, 0), [skill('speckit-implement')]), assistant('a2', usage(10, 0), [edit])]);
  commitHook(root, writeSession(root, 's1', first));
  git(root, 'commit', '-qm', 'work');
  stop(root, writeSession(root, 's1', [...first, ...on(SPEC_BRANCH, [assistant('a3', usage(100, 0))])]));
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(readLedger(root).totals.tokens.input, 11);

  commitHook(root, writeSession(root, 's2', on(SPEC_BRANCH, [assistant('b1', usage(1000, 0), [edit])])));
  assert.equal(readLedger(root).totals.tokens.input, 1111);
});

test('a worktree session naming the main checkout path writes and stages only in the worktree', () => {
  const root = makeRepo();
  const wt = `${root}-wt`;
  git(root, 'worktree', 'add', '-q', '-b', SPEC_BRANCH, wt);
  const session = writeSession(root, 's1', on(SPEC_BRANCH, [assistant('a1', usage(5, 0), [write(`${root}/specs/001-feature/plan.md`)])]));

  assert.deepEqual(commitHook(root, session, { cwd: wt, command: `git -C ${root} commit -m x` }), [], 'commit in another checkout is skipped');
  assert.deepEqual(commitHook(root, session, { cwd: wt, command: `cd "${wt}" && git commit -m x` }).length, 1, 'cd to the same checkout is fine');
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(git(wt, 'diff', '--cached', '--name-only'), `specs/001-feature/${LEDGER_FILE}`);

  git(root, 'worktree', 'remove', '--force', wt);
  const gone = writeSession(root, 's2', on(SPEC_BRANCH, [assistant('b1', usage(7, 0), [write(`${wt}/specs/001-feature/plan.md`)])]));
  writeFileSync(join(pendingDir(root), 's2.json'), JSON.stringify([{ sessionId: 's2', repo: repoId(root), name: '001-feature', entries: [] }]));
  stop(root, gone);
  assert.equal(inputTokens(root), 5 + 7, 'usage survives removal of the worktree it happened in');
});

test('a fix for a finished spec is not charged to it, even when it edits the spec or names it in the branch', () => {
  for (const branch of ['fix/crash', 'fix/001-feature-crash', '001-other-topic', 'main', undefined]) {
    const root = makeRepo();
    const session = writeSession(root, 's1', on(branch, [assistant('a1', usage(5, 0), [write(`${root}/specs/001-feature/spec.md`)])]));
    assert.deepEqual(stop(root, session), [], String(branch));
    assert.deepEqual(commitHook(root, session), []);
    assert.equal(git(root, 'status', '--porcelain'), '');
  }
});

test('a fix made later in the session that implemented the spec is not charged, and its commit leaves the ledger alone', () => {
  const root = makeRepo();
  const edit = write(`${root}/specs/001-feature/tasks.md`);
  const work = [
    ...on('main', [assistant('a1', usage(1, 0), [skill('speckit-implement')])]),
    ...on('worktree-x', [assistant('a2', usage(10, 0))]),
    ...on(SPEC_BRANCH, [assistant('a3', usage(100, 0), [edit])]),
  ];
  const fix = on('fix/crash', [assistant('a4', usage(1000, 0), [edit])]);
  const subs = [
    { type: 'assistant', timestamp: work[2].timestamp, gitBranch: 'worktree-agent-1', message: { id: 'x1', model: 'claude-opus-5-5', usage: usage(10_000, 0), content: [] } },
    { type: 'assistant', timestamp: fix[0].timestamp, gitBranch: 'worktree-agent-2', message: { id: 'x2', model: 'claude-opus-5-5', usage: usage(100_000, 0), content: [] } },
  ];
  assert.deepEqual(commitHook(root, writeSession(root, 's1', [...work, ...fix], subs)), []);
  assert.equal(inputTokens(root), 10_111);

  const back = on(SPEC_BRANCH, [assistant('a5', usage(1_000_000, 0))]);
  assert.equal(commitHook(root, writeSession(root, 's1', [...work, ...fix, ...back], subs)).length, 1, 'back on the spec branch');
  assert.deepEqual(readLedger(root).entries.map((e) => [e.step, e.tokens.input]), [['implement', 1_010_111]]);
});

test('a step that reads a second spec stays on the spec of its branch', () => {
  const root = makeRepo();
  mkdirSync(join(root, 'specs', '002-next'));
  const read = (name) => ({ type: 'tool_use', name: 'Read', input: { file_path: `${root}/specs/${name}/spec.md` } });
  stop(root, writeSession(root, 's1', on('feat/002-next', [
    assistant('a1', usage(1, 0), [skill('speckit-analyze')]), assistant('a2', usage(10, 0), [read('001-feature')]), assistant('a3', usage(100, 0), [read('002-next')]),
  ])));
  assert.equal(inputTokens(root, '002-next'), 111);
  assert.equal(inputTokens(root, '001-feature'), 0);
});

test('recognizes spec branches', () => {
  for (const b of ['042-login', 'feat/042-login', 'worktree-042-login', 'spec-042-decisions', '042-login-pr2']) assert.ok(isSpecBranch(b, '042-login'), b);
  for (const b of ['main', 'HEAD', 'fix/042-login', 'fix-042-conflicts', 'hotfix/042-x', '043-search', 'feat/1042-x', undefined]) assert.equal(isSpecBranch(b, '042-login'), false, String(b));
  assert.ok(isSpecBranch('044-fix-login', '044-fix-login'));
});
