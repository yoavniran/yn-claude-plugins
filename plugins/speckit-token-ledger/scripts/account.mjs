#!/usr/bin/env node
// Show or change whom the ledger records for the repo containing cwd (shared by its worktrees, on this machine only).
// Usage: account.mjs [none|custom|claude|default] [--name <name>] [--email <email>]
// "default" removes the repo's own choice, so the plugin's options apply again. Without arguments it prints the choice.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ACCOUNTS_FILE, loadAccountChoices, repoId, writeJson } from './ledger.mjs';

export function setAccount(repo, mode, { name, email } = {}, path = ACCOUNTS_FILE) {
  if (!['none', 'custom', 'claude', 'default'].includes(mode)) throw new Error(`mode must be none, custom, claude or default, got "${mode}"`);
  name = name?.trim();
  email = email?.trim();
  if (mode === 'custom' && !name && !email) throw new Error('custom needs --name and/or --email');
  if (mode !== 'custom' && (name || email)) throw new Error('--name and --email only go with custom');
  const choices = loadAccountChoices(path);
  if (mode === 'default') delete choices[repo];
  else choices[repo] = { mode, ...(name && { name }), ...(email && { email }) };
  mkdirSync(dirname(path), { recursive: true });
  writeJson(path, choices);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { name: { type: 'string' }, email: { type: 'string' } } });
    const repo = repoId(process.cwd());
    if (positionals.length || values.name || values.email) setAccount(repo, positionals[0], values);
    console.log(JSON.stringify({ repo, choice: loadAccountChoices()[repo] ?? 'default (the plugin options)' }));
  } catch (err) {
    console.error(`token ledger account: ${err.message}`);
    process.exitCode = 1;
  }
}
