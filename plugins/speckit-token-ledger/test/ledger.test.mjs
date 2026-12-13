import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { processSession, handleHook, priceFor, LEDGER_FILE } from '../scripts/ledger.mjs';

const INFO = { machine: 'laptop', account: { email: 'me@example.com', organization: 'me' } };

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'ledger-'));
  mkdirSync(join(root, '.specify'));
  mkdirSync(join(root, 'specs', '001-feature'), { recursive: true });
  return root;
}

let clock = 0;
const ts = () => new Date(Date.UTC(2026, 0, 1) + (clock += 1000)).toISOString();
const usage = (input, output, extra = {}) => ({ input_tokens: input, output_tokens: output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...extra });

const assistant = (id, u, content = [{ type: 'text', text: 'hi' }], model = 'claude-opus-5-5', cwd) =>
  ({ type: 'assistant', timestamp: ts(), cwd, message: { id, model, usage: u, content } });
const skill = (name) => ({ type: 'tool_use', name: 'Skill', input: { skill: name } });
const write = (path) => ({ type: 'tool_use', name: 'Write', input: { file_path: path, content: 'x' } });
const typed = (cmd) => ({ type: 'user', timestamp: ts(), message: { role: 'user', content: `<command-name>/${cmd}</command-name>\n<command-args></command-args>` } });

function writeSession(dir, sessionId, lines, subagentLines) {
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
  const written = processSession(writeSession(root, 'sess-a', lines, sub), INFO);
  assert.equal(written.length, 1);

  const ledger = readLedger(root);
  assert.deepEqual(ledger.entries.map((e) => e.step), ['specify', 'plan', 'implement']);
  assert.equal(ledger.entries[0].tokens.input, 5 + 10 + 100, 'pre-command turns folded in, duplicate message id counted once');
  assert.equal(ledger.entries[0].startedAt, lines[0].timestamp, 'folded item starts at the first pre-command turn');
  assert.equal(ledger.entries[1].tokens.cacheWrite, 50);
  assert.equal(ledger.entries[1].models['claude-opus-5-5'].cacheWrite1h, 50);
  assert.ok(ledger.entries[2].models['claude-sonnet-5-5'], 'subagent usage lands in the active step');
  assert.equal(ledger.entries[0].machine, 'laptop');
  assert.equal(ledger.entries[0].account.email, 'me@example.com');

  const t = ledger.totals;
  assert.equal(t.tokens.input, 5 + 10 + 100 + 200 + 300 + 1000);
  assert.equal(t.byStep.specify.tokens, 5 + 5 + 10 + 1 + 100 + 20);
  assert.equal(t.byMachine.laptop.tokens, t.tokens.total);
  assert.equal(Object.keys(ledger).at(-1), 'totals', 'totals is the bottom object');

  // re-running the hook on the same transcript is idempotent
  processSession({ session_id: 'sess-a', transcript_path: join(root, 'sess-a.jsonl') }, INFO);
  assert.deepEqual(readLedger(root), ledger);
});

test('a later session without a command continues the last step and keeps the other session entries', () => {
  const root = makeRepo();
  const spec = join(root, 'specs', '001-feature');
  processSession(writeSession(root, 's1', [assistant('a1', usage(1, 1), [skill('speckit-implement')]), assistant('a2', usage(10, 10), [write(`${spec}/tasks.md`)])]), INFO);
  // relative path resolved against the line cwd
  const read = { type: 'tool_use', name: 'Bash', input: { command: 'cat specs/001-feature/tasks.md' } };
  processSession(writeSession(root, 's2', [assistant('b1', usage(7, 7), [read], 'claude-opus-5-5', root)]), { ...INFO, machine: 'desktop' });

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
  processSession(writeSession(root, 's1', [
    assistant('c0', usage(3, 3)), // lead-in turn touching no spec: inherits specify's
    assistant('c1', usage(1, 1), [skill('speckit-specify')]),
    assistant('c2', usage(5, 5), [read]),
    assistant('c3', usage(9, 9), [write(`${root}/specs/002-next/spec.md`)]),
  ]), INFO);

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
  processSession(writeSession(root, 's1', lines, sub), INFO);
  assert.equal(readLedger(root).entries[0].endedAt, late);
});

test('sessions that never touch a spec folder write nothing', () => {
  const root = makeRepo();
  const written = processSession(writeSession(root, 'x', [assistant('c1', usage(9, 9), [write(join(root, 'src', 'a.js'))])]), INFO);
  assert.deepEqual(written, []);
  assert.equal(existsSync(join(root, 'specs', '001-feature', LEDGER_FILE)), false);
});

test('pricing: longest id match, unknown models are null not guessed, fast mode doubles', () => {
  assert.equal(priceFor('claude-opus-5-5').input, 4);
  assert.equal(priceFor('us.anthropic.claude-opus-5-20260101').input, 5);
  assert.equal(priceFor('some-other-model'), null);

  const root = makeRepo();
  const spec = join(root, 'specs', '001-feature');
  processSession(writeSession(root, 'p', [
    assistant('d1', usage(1_000_000, 0), [write(`${spec}/spec.md`)]),
    assistant('d2', usage(1_000_000, 0, { speed: 'fast' })),
    assistant('d3', usage(5, 5), [], 'mystery-model'),
  ]), INFO);
  const [entry] = readLedger(root).entries;
  assert.equal(entry.models['claude-opus-5-5'].costUSD, 4 + 8);
  assert.equal(entry.models['mystery-model'].costUSD, null);
  assert.deepEqual(entry.unpricedModels, ['mystery-model']);
  assert.equal(entry.costUSD, 12);
});

test('a git commit tool call refreshes and stages the ledger; other Bash calls do nothing', () => {
  const root = makeRepo();
  execFileSync('git', ['init', '-q'], { cwd: root });
  const spec = join(root, 'specs', '001-feature');
  const hook = (command) => ({ ...writeSession(root, 'sess-c', [assistant('d1', usage(3, 3), [write(`${spec}/plan.md`)])]), hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  const staged = () => execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: root, encoding: 'utf8' }).trim();

  assert.deepEqual(handleHook(hook('git status'), INFO), []);
  assert.equal(existsSync(join(spec, LEDGER_FILE)), false);

  handleHook(hook('git add -A && git commit -m "plan"'), INFO);
  assert.equal(staged(), `specs/001-feature/${LEDGER_FILE}`);
  assert.equal(readLedger(root).totals.tokens.total, 6);
});
