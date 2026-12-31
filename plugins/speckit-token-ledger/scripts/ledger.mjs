#!/usr/bin/env node
// Claude Code Stop/SessionEnd/PreToolUse hook. Re-derives this session's token usage per speckit step from its
// transcript (+ subagent transcripts) and saves it outside the repo (PENDING_DIR). On `git commit` the pending line
// items are written to specs/<feature>/token-usage.json and staged. Recomputing (not accumulating) keeps repeated runs idempotent.
import { readFileSync, writeFileSync, existsSync, readdirSync, renameSync, appendFileSync, statSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, basename, join, isAbsolute, resolve } from 'node:path';
import { hostname, homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

export const LEDGER_FILE = 'token-usage.json';
export const PENDING_DIR = join(homedir(), '.claude', 'speckit-token-ledger', 'pending');
export const ACCOUNTS_FILE = join(homedir(), '.claude', 'speckit-token-ledger', 'accounts.json');
const PRICING = JSON.parse(readFileSync(new URL('./pricing.json', import.meta.url), 'utf8'));
const PRICE_KEYS = Object.keys(PRICING.models).sort((a, b) => b.length - a.length);
// optional absolute prefix, then specs/NNN-name (relative paths resolve against the line's cwd)
const SPEC_PATH_RE = /((?:\/[^\s"'`;|&<>()]+?)?)\/?\bspecs\/(\d{3,}-[\w.-]+)/g;
const STEP_SKILL_RE = /^(?:[\w-]+:)?speckit[-.]([\w.-]+)$/;
const GIT_COMMIT_RE = /\bgit\b[^|;&\n]*?\scommit\b/;
const CHANGE_DIR_RE = /(?:\bcd|\s-C)\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g;
const FIX_BRANCH_RE = /^(?:worktree-)?(?:hot|bug)?fix[/-]/;
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const STEP_COMMAND_RE = /<command-name>\/(?:[\w-]+:)?speckit[-.]([\w.-]+)<\/command-name>/;

const emptyBuckets = () => ({ input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 });

function readJsonl(path) {
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; } // a partially written last line
  });
}

export function priceFor(model) {
  const key = PRICE_KEYS.find((k) => model.includes(k));
  return key ? PRICING.models[key] : null;
}

function messageCost(price, b, fast) {
  const perToken = (b.input * price.input
    + b.output * price.output
    + b.cacheWrite5m * price.input * PRICING.cacheWrite5mMultiplier
    + b.cacheWrite1h * price.input * PRICING.cacheWrite1hMultiplier
    + b.cacheRead * price.cacheRead) / 1e6;
  return fast ? perToken * PRICING.fastMultiplier : perToken;
}

function bucketsFromUsage(u) {
  const write = u.cache_creation_input_tokens || 0;
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens || 0;
  return {
    input: u.input_tokens || 0,
    output: u.output_tokens || 0,
    cacheWrite5m: write - w1h,
    cacheWrite1h: w1h,
    cacheRead: u.cache_read_input_tokens || 0,
  };
}

function git(cwd, ...args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null; // not a repo, or the directory is gone
  }
}

/** Identifies a repo across its worktrees: the shared git dir, or the directory itself outside git. */
export function repoId(dir) {
  const common = git(dir, 'rev-parse', '--git-common-dir');
  return realpathSync(common ? resolve(dir, common) : dir);
}

/** Specs referenced in a tool_use input, as { repo, name }. `known` holds specs seen earlier, whose worktree may be gone by now. */
function specsInToolInput(input, cwd, known, repoIds) {
  const found = [];
  for (const [, prefix, name] of JSON.stringify(input).matchAll(SPEC_PATH_RE)) {
    const root = prefix ? prefix : cwd;
    if (!root || !isAbsolute(root)) continue;
    if (existsSync(join(root, '.specify')) && existsSync(join(root, 'specs', name))) {
      if (!repoIds.has(root)) repoIds.set(root, repoId(root));
      found.push({ repo: repoIds.get(root), name });
    } else if (!existsSync(root)) {
      const spec = known.find((k) => k.name === name);
      if (spec) found.push({ repo: spec.repo, name });
    }
  }
  return found;
}

/** Whether a branch is the spec's own (042-x, feat/042-x, worktree-042-x). A fix branch never is, even one naming the spec. */
export function isSpecBranch(branch, specName) {
  if (!branch || FIX_BRANCH_RE.test(branch)) return false;
  return branch.split(/[/-]/).includes(specName.match(/^\d+/)[0]);
}

function stepFromLine(line) {
  const content = line.message?.content;
  if (line.type === 'user') {
    const text = typeof content === 'string' ? content
      : Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '';
    return text.match(STEP_COMMAND_RE)?.[1] ?? null;
  }
  if (line.type === 'assistant' && Array.isArray(content)) {
    for (const b of content) {
      if (b.type === 'tool_use' && b.name === 'Skill') {
        const step = String(b.input?.skill ?? '').match(STEP_SKILL_RE)?.[1];
        if (step) return step;
      }
    }
  }
  return null;
}

/**
 * Split one session into runs. A run starts at every speckit invocation (typed or via the Skill tool);
 * the first run (before any invocation) has step null. Returns runs with their spec and usage per model.
 * Only spec work is counted, see markSpecWork. `active` marks the run the session is in, unless it moved on to other work.
 */
export function analyzeSession(mainLines, subagentLines = [], known = []) {
  const newRun = (step, startedAt = null) => ({ step, startedAt, endedAt: null, spec: null, models: {}, items: [] });
  const runs = [newRun(null)];
  const timeline = []; // main transcript lines, each with the run and branch active at that time
  const track = (line, run) => {
    const item = { line, run, branch: line.gitBranch, counted: false };
    run.items.push(item);
    timeline.push(item);
  };

  for (const line of mainLines) {
    if (line.type !== 'user' && line.type !== 'assistant') continue;
    const step = stepFromLine(line);
    if (line.type === 'user' && step) runs.push(newRun(step, line.timestamp));
    track(line, runs.at(-1));
    // the message that calls the Skill belongs to the previous run; what follows belongs to the new step
    if (line.type === 'assistant' && step) {
      runs.push(newRun(step, line.timestamp));
      track({ timestamp: line.timestamp, gitBranch: line.gitBranch }, runs.at(-1));
    }
  }

  // subagent work goes to the run that was active when it happened, and counts if the main session's work did
  // (a subagent's own worktree has a generated branch name)
  for (const line of subagentLines) {
    if (line.type !== 'assistant') continue;
    const parent = timeline.findLast((i) => !line.timestamp || (i.line.timestamp && i.line.timestamp <= line.timestamp)) ?? timeline[0];
    if (parent) parent.run.items.push({ line, parent, branch: parent.branch });
  }

  const repoIds = new Map();
  for (const run of runs) run.spec = findSpec(run, known, repoIds);
  // a step that touched no spec path belongs to the spec worked on before it; the lead-in to the first step, to that step's spec
  for (let i = 1; i < runs.length; i++) runs[i].spec ??= runs[i - 1].spec;
  for (let i = runs.length - 2; i >= 0; i--) runs[i].spec ??= runs[i + 1].spec;

  runs.forEach((run, i) => markSpecWork(run, runs[i + 1]));
  const current = timeline.at(-1);
  const seen = new Set();
  return runs.map(({ items, ...run }) => {
    run.active = Boolean(current?.counted) && items.includes(current);
    for (const item of items) if ((item.parent ?? item).counted) addUsage(run, item.line, seen);
    return run;
  });
}

// without a step the branch is the only evidence, so the number alone (042-other-topic) isn't enough
const onSpecBranch = (run, branch, specName) => isSpecBranch(branch, specName) && (Boolean(run.step) || branch.includes(specName));

/**
 * The spec a run works on: the first it writes (specify reads an older spec as a template), else the first it
 * references on that spec's own branch, else the first it references. Without a speckit step only the branch counts.
 */
function findSpec(run, known, repoIds) {
  let onBranch = null;
  let referenced = null;
  for (const { line, branch } of run.items) {
    if (line.type !== 'assistant' || !Array.isArray(line.message?.content)) continue;
    for (const b of line.message.content) {
      if (b.type !== 'tool_use') continue;
      const specs = specsInToolInput(b.input, line.cwd, known, repoIds);
      if (!specs.length) continue;
      if (run.step && WRITE_TOOLS.has(b.name)) return specs[0];
      onBranch ??= specs.find((s) => onSpecBranch(run, branch, s.name)) ?? null;
      referenced ??= specs[0];
    }
  }
  return onBranch ?? (run.step ? referenced : null);
}

/**
 * Flag the lines that are work on the run's spec. A step counts until the session leaves the spec's branch (a later
 * fix or unrelated work in the same session), and again when it returns. Turns before any step count on the spec's
 * branch, or as the lead-in to the step that follows.
 */
function markSpecWork(run, next) {
  if (!run.spec) return;
  const leadsIn = !run.step && next?.spec?.name === run.spec.name;
  let entered = false;
  for (const item of run.items) {
    if (item.parent) continue;
    const { branch } = item;
    if (onSpecBranch(run, branch, run.spec.name)) item.counted = entered = true;
    else if (run.step) item.counted = !entered || branch === 'HEAD'; // detached during a rebase
    else item.counted = leadsIn && (!branch || /^(main|master|HEAD|worktree-(?!(hot|bug)?fix-).*)$/.test(branch) || branch === next.items[0]?.branch);
  }
}

function addUsage(run, line, seen) {
  const msg = line.message;
  if (line.type !== 'assistant' || !msg?.usage || !msg.model || msg.model === '<synthetic>' || seen.has(msg.id)) return;
  seen.add(msg.id); // one API message is written as several transcript lines with the same usage
  const b = bucketsFromUsage(msg.usage);
  const m = (run.models[msg.model] ??= { ...emptyBuckets(), costUSD: 0 });
  for (const k of Object.keys(b)) m[k] += b[k];
  const price = priceFor(msg.model);
  m.costUSD = price && m.costUSD !== null ? m.costUSD + messageCost(price, b, msg.usage.speed === 'fast') : null;
  // subagent files are read after the main transcript, so keep the earliest/latest rather than first/last seen
  if (line.timestamp) {
    if (!run.startedAt || line.timestamp < run.startedAt) run.startedAt = line.timestamp;
    if (!run.endedAt || line.timestamp > run.endedAt) run.endedAt = line.timestamp;
  }
}

function totalTokens(b) {
  const cacheWrite = b.cacheWrite5m + b.cacheWrite1h;
  return { input: b.input, output: b.output, cacheWrite, cacheRead: b.cacheRead, total: b.input + b.output + cacheWrite + b.cacheRead };
}

const round = (n) => (n === null ? null : Math.round(n * 1e4) / 1e4);

function sumModels(models) {
  const b = emptyBuckets();
  let cost = 0;
  const unpriced = [];
  for (const [model, m] of Object.entries(models)) {
    for (const k of Object.keys(b)) b[k] += m[k];
    if (m.costUSD === null) unpriced.push(model); else cost += m.costUSD;
  }
  return { buckets: b, cost, unpriced };
}

/** Each repo's own account choice on this machine, as { [repoId]: { mode, name, email } }. Kept outside the repo, so a cloned repo can't set it. */
export function loadAccountChoices(path = ACCOUNTS_FILE) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
}

/** Who to record for a repo: its own choice, else the plugin's userConfig (exported to hooks as CLAUDE_PLUGIN_OPTION_*). Null unless the user opted in. */
export function accountInfo(repo, env = process.env, accountsPath = ACCOUNTS_FILE) {
  const choice = loadAccountChoices(accountsPath)[repo] ?? {
    mode: env.CLAUDE_PLUGIN_OPTION_ACCOUNT_MODE,
    name: env.CLAUDE_PLUGIN_OPTION_ACCOUNT_NAME?.trim(),
    email: env.CLAUDE_PLUGIN_OPTION_ACCOUNT_EMAIL?.trim(),
  };
  let name, email;
  if (choice.mode === 'custom') ({ name, email } = choice);
  else if (choice.mode === 'claude') {
    const path = join(env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json');
    const login = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).oauthAccount : null; // absent with an API key, Bedrock, etc.
    name = login?.fullName || login?.displayName;
    email = login?.emailAddress;
  }
  return name || email ? { ...(name && { name }), ...(email && { email }) } : null;
}

export function machineInfo() {
  return { machine: hostname().replace(/\.local$/, ''), accountFor: (repo) => accountInfo(repo) };
}

function buildEntry(run, index, sessionId, step, continued, info) {
  const { buckets, cost, unpriced } = sumModels(run.models);
  const models = Object.fromEntries(Object.entries(run.models).map(([k, m]) => [k, { ...m, costUSD: round(m.costUSD) }]));
  return {
    id: `${sessionId}#${index}`,
    step,
    ...(continued ? { continued: true } : {}),
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    sessionId,
    machine: info.machine,
    ...(info.account ? { account: info.account } : {}),
    models,
    tokens: totalTokens(buckets),
    costUSD: round(cost),
    ...(unpriced.length ? { unpricedModels: unpriced } : {}),
  };
}

export function computeTotals(entries) {
  const all = emptyBuckets();
  let cost = 0;
  const byStep = {}, byModel = {}, byMachine = {}, byAccount = {};
  const hasAccounts = entries.some((e) => e.account);
  const add = (map, key, tokens, c) => {
    const t = (map[key] ??= { tokens: 0, costUSD: 0 });
    t.tokens += tokens; t.costUSD = round(t.costUSD + c);
  };
  for (const e of entries) {
    const { buckets, cost: c } = sumModels(e.models);
    for (const k of Object.keys(all)) all[k] += buckets[k];
    cost += c;
    add(byStep, e.step, e.tokens.total, c);
    add(byMachine, e.machine, e.tokens.total, c);
    if (hasAccounts) add(byAccount, e.account?.email || e.account?.name || 'unknown', e.tokens.total, c);
    for (const [model, m] of Object.entries(e.models)) {
      const t = (byModel[model] ??= { ...emptyBuckets(), costUSD: 0 });
      for (const k of Object.keys(all)) t[k] += m[k];
      t.costUSD = t.costUSD === null || m.costUSD === null ? null : round(t.costUSD + m.costUSD);
    }
  }
  return {
    entries: entries.length,
    sessions: new Set(entries.map((e) => e.sessionId)).size,
    tokens: totalTokens(all),
    costUSD: round(cost),
    byStep,
    byModel,
    byMachine,
    ...(hasAccounts ? { byAccount } : {}),
  };
}

function foldRuns(earlier, later) {
  const models = structuredClone(later.models);
  for (const [model, m] of Object.entries(earlier.models)) {
    const t = (models[model] ??= { ...emptyBuckets(), costUSD: 0 });
    for (const k of Object.keys(emptyBuckets())) t[k] += m[k];
    t.costUSD = t.costUSD === null || m.costUSD === null ? null : t.costUSD + m.costUSD;
  }
  return { ...later, startedAt: earlier.startedAt ?? later.startedAt, models };
}

/** This session's line items for one spec. `others` are the other sessions' items, to know which step it continues. */
function buildEntries(runsForSpec, others, sessionId, info) {
  const entries = [];
  let carry = null;
  runsForSpec.forEach(({ run, index }, i) => {
    let step = run.step;
    let continued = false;
    if (!step) {
      // no speckit command yet in this session: continue the last step recorded for this spec (e.g. "keep implementing")
      const prior = others.filter((e) => !run.startedAt || e.startedAt <= run.startedAt).sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1);
      if (!prior && i + 1 < runsForSpec.length) { carry = run; return; } // nothing to continue: fold into this session's first step
      step = prior?.step ?? 'unlabeled';
      continued = Boolean(prior);
    }
    entries.push(buildEntry(carry ? foldRuns(carry, run) : run, index, sessionId, step, continued, info));
    carry = null;
  });
  return entries;
}

export function writeJson(path, value) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, path);
}

const lastEnd = (entries) => entries.map((e) => e.endedAt ?? '').sort().at(-1) ?? '';

/** Replace each pending session's line items, unless the recorded ones are more recent. */
export function mergePending(entries, pendingItems) {
  let merged = entries;
  for (const { sessionId, entries: items } of pendingItems) {
    if (lastEnd(items) < lastEnd(merged.filter((e) => e.sessionId === sessionId))) continue;
    merged = [...merged.filter((e) => e.sessionId !== sessionId), ...items];
  }
  return merged.sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
}

const readLedgerEntries = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).entries ?? [] : []);

/** Every session's pending line items for a repo, as { sessionId, repo, name, active, entries }. */
export function loadPending(repo, dir = PENDING_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json'))
    .flatMap((f) => readPending(join(dir, f)))
    .filter((p) => p.repo === repo);
}

function readPending(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
}

export function subagentTranscripts(transcriptPath) {
  const dir = join(dirname(transcriptPath), basename(transcriptPath, '.jsonl'), 'subagents');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, f));
}

/** Recompute this session's line items and save them as pending. Never touches a checkout. */
export function processSession({ session_id: sessionId, transcript_path: transcriptPath, cwd }, info = machineInfo(), dir = PENDING_DIR) {
  if (!sessionId || !transcriptPath || !existsSync(transcriptPath) || !statSync(transcriptPath).isFile()) return [];
  const subPaths = subagentTranscripts(transcriptPath);
  const raw = [transcriptPath, ...subPaths].map((p) => readFileSync(p, 'utf8'));
  if (!raw.some((text) => text.includes('specs/'))) return []; // cheap exit for sessions that never touched a spec
  // shortcut: pending files are kept after a commit, since that commit may fail or be dropped; prune if they ever pile up
  const pendingPath = join(dir, `${sessionId}.json`);
  const previous = readPending(pendingPath);
  const runs = analyzeSession(readJsonl(transcriptPath), subPaths.flatMap(readJsonl), previous);

  const bySpec = new Map();
  runs.forEach((run, index) => {
    if (!run.spec || !Object.keys(run.models).length) return;
    const key = join(run.spec.repo, run.spec.name);
    if (!bySpec.has(key)) bySpec.set(key, { ...run.spec, items: [] });
    bySpec.get(key).items.push({ run, index });
  });
  if (!bySpec.size && !previous.length) return [];

  const activeSpec = runs.find((r) => r.active)?.spec;
  const top = cwd && git(cwd, 'rev-parse', '--show-toplevel');
  const pending = [...bySpec.values()].map(({ repo, name, items }) => {
    const recorded = top && repoId(top) === repo ? readLedgerEntries(join(top, 'specs', name, LEDGER_FILE)) : [];
    const others = mergePending(recorded, loadPending(repo, dir).filter((p) => p.name === name)).filter((e) => e.sessionId !== sessionId);
    const active = activeSpec?.repo === repo && activeSpec.name === name;
    return { sessionId, repo, name, active, entries: buildEntries(items, others, sessionId, { machine: info.machine, account: info.accountFor(repo) }) };
  });
  mkdirSync(dir, { recursive: true });
  writeJson(pendingPath, pending);
  return pending;
}

/** The checkout a `git commit` command commits in, or null when the command may target another one than cwd. */
function commitCheckout(command, cwd) {
  const match = command.match(GIT_COMMIT_RE);
  if (!match || !cwd) return null;
  const top = git(cwd, 'rev-parse', '--show-toplevel');
  const before = command.slice(0, match.index + match[0].length);
  for (const [, arg] of before.matchAll(CHANGE_DIR_RE)) {
    if (git(resolve(cwd, arg.replace(/^["']|["']$/g, '')), 'rev-parse', '--show-toplevel') !== top) return null;
  }
  return top;
}

/** Stop/SessionEnd: refresh the pending usage. PreToolUse on a `git commit`: write it to the ledgers of that checkout and stage them. */
export function handleHook(input, info = machineInfo(), dir = PENDING_DIR) {
  if (input.hook_event_name !== 'PreToolUse') { processSession(input, info, dir); return []; }
  const top = commitCheckout(input.tool_input?.command ?? '', input.cwd);
  if (!top) return [];
  const repo = repoId(top);
  const specs = processSession(input, info, dir)
    .filter((p) => p.active && p.repo === repo && existsSync(join(top, 'specs', p.name))); // a later fix's commit doesn't carry the spec's ledger
  const written = [];
  for (const { name } of specs) {
    const path = join(top, 'specs', name, LEDGER_FILE);
    // shortcut: two sessions committing at the same instant can race on read-modify-write; the next commit of either repairs it
    const pending = loadPending(repo, dir).filter((p) => p.name === name);
    // opting out also covers usage saved while an account was configured
    if (!info.accountFor(repo)) for (const p of pending) p.entries = p.entries.map(({ account, ...e }) => e);
    const entries = mergePending(readLedgerEntries(path), pending);
    writeJson(path, {
      spec: name,
      note: 'Generated by the speckit-token-ledger Claude Code plugin. costUSD is an estimate from list prices.',
      entries,
      totals: computeTotals(entries),
    });
    execFileSync('git', ['add', '--', LEDGER_FILE], { cwd: dirname(path), stdio: 'ignore' });
    written.push(path);
  }
  return written;
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  try {
    const hookInput = JSON.parse(input);
    const written = handleHook(hookInput);
    if (hookInput.hook_event_name === 'PreToolUse' && written.length) {
      // tell Claude why there is an extra staged file, so it doesn't take it for a stray change
      const additionalContext = `speckit-token-ledger staged ${written.map((w) => basename(dirname(w)) + '/' + LEDGER_FILE).join(', ')} to record the token usage of the spec work in this commit.`;
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext } }));
    }
  } catch (err) {
    // never break the Claude Code session; leave a trace instead
    appendFileSync(join(homedir(), '.claude', 'speckit-token-ledger.log'), `${new Date().toISOString()} ${err.stack}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
