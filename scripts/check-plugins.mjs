// Catches what `claude plugin validate --strict` lets through.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

const listFiles = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes('node_modules'))
    .map((entry) => join(entry.parentPath, entry.name));

function checkPlugin(root, { name, source }) {
  const dir = join(root, source);
  const manifestPath = join(dir, '.claude-plugin/plugin.json');
  if (!existsSync(manifestPath)) return [`${name}: no plugin manifest at source ${source}`];

  const errors = [];
  const manifest = readJson(manifestPath);
  if (manifest.name !== name) errors.push(`${name}: plugin.json name is "${manifest.name}"`);
  if (!/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(manifest.version)) {
    errors.push(`${name}: version "${manifest.version}" is not semver`);
  }

  for (const file of listFiles(dir)) {
    const label = relative(root, file);
    if (/\.(json|md)$/.test(file)) {
      for (const [, path] of readFileSync(file, 'utf8').matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]*\w)/g)) {
        if (!existsSync(join(dir, path))) errors.push(`${label}: references missing file ${path}`);
      }
    } else if (/\.[cm]?js$/.test(file)) {
      const { status, stderr } = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      if (status !== 0) errors.push(`${label}: syntax error\n${stderr}`);
    }
  }
  return errors;
}

export function checkMarketplace(root) {
  // remote plugins have an object source and nothing to check here
  const plugins = readJson(join(root, '.claude-plugin/marketplace.json'))
    .plugins.filter(({ source }) => typeof source === 'string');
  const listed = new Set(plugins.map(({ source }) => join(source)));
  const unlisted = readdirSync(join(root, 'plugins'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !listed.has(join('plugins', entry.name)))
    .map((entry) => `plugins/${entry.name}: not listed in marketplace.json`);
  return [...unlisted, ...plugins.flatMap((plugin) => checkPlugin(root, plugin))];
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = checkMarketplace(process.cwd());
  errors.forEach((error) => console.error(`✘ ${error}`));
  if (errors.length) process.exit(1);
  console.log('✔ plugin checks passed');
}
