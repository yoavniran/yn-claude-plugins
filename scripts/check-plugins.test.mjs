import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkMarketplace } from './check-plugins.mjs';

const VALID = {
  '.claude-plugin/marketplace.json': '{"plugins":[{"name":"demo","source":"./plugins/demo"}]}',
  'plugins/demo/.claude-plugin/plugin.json': '{"name":"demo","version":"1.0.0"}',
  'plugins/demo/hooks/hooks.json': '{"command":"node \\"${CLAUDE_PLUGIN_ROOT}/scripts/run.mjs\\""}',
  'plugins/demo/scripts/run.mjs': 'export const ok = 1;',
};

const check = (overrides = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'check-plugins-'));
  for (const [path, content] of Object.entries({ ...VALID, ...overrides })) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return checkMarketplace(root);
};

test('accepts a valid marketplace', () => assert.deepEqual(check(), []));

test('skips remote plugins', () => {
  const marketplace = JSON.parse(VALID['.claude-plugin/marketplace.json']);
  marketplace.plugins.push({ name: 'remote', source: { source: 'github', repo: 'a/b' } });
  assert.deepEqual(check({ '.claude-plugin/marketplace.json': JSON.stringify(marketplace) }), []);
});

for (const [title, overrides, expected] of [
  ['source without a plugin', { 'plugins/demo/.claude-plugin/plugin.json': null }, /no plugin manifest/],
  ['name mismatch', { 'plugins/demo/.claude-plugin/plugin.json': '{"name":"other","version":"1.0.0"}' }, /name is "other"/],
  ['invalid version', { 'plugins/demo/.claude-plugin/plugin.json': '{"name":"demo","version":"abc"}' }, /not semver/],
  ['missing hook script', { 'plugins/demo/scripts/run.mjs': null }, /missing file scripts\/run\.mjs/],
  ['JS syntax error', { 'plugins/demo/scripts/run.mjs': 'const = ;' }, /syntax error/],
  ['unlisted plugin', { 'plugins/extra/README.md': '' }, /plugins\/extra: not listed/],
]) {
  test(`rejects: ${title}`, () => {
    const errors = check(overrides);
    assert.equal(errors.length, 1);
    assert.match(errors[0], expected);
  });
}
