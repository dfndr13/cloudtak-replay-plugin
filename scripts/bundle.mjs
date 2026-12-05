/**
 * Packs the built bundle for upload to CloudTAK (Admin -> Plugins -> Upload Plugin, or
 * POST /api/plugin/bundle): dist-bundle/index.js -> release/replay-<version>.tar.gz
 * holding exactly manifest.json and index.js.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const meta = pkg.cloudtakBundle ?? {};
if (!meta.name) throw new Error('package.json needs cloudtakBundle.name');
if (!/^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/.test(pkg.version)) throw new Error(`Invalid version ${pkg.version}`);

const out = resolve(root, 'dist-bundle');
const index = readFileSync(resolve(out, 'index.js'));
const manifest = {
    name: meta.name,
    version: pkg.version,
    sha256: createHash('sha256').update(index).digest('hex'),
    api_version: 1,
    description: meta.description,
    license: pkg.license,
    homepage: meta.homepage,
};
writeFileSync(resolve(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

mkdirSync(resolve(root, 'release'), { recursive: true });
const file = `${meta.name}-${pkg.version}.tar.gz`;
rmSync(resolve(root, 'release', file), { force: true });
execFileSync('tar', ['-czf', `../release/${file}`, 'manifest.json', 'index.js'], { cwd: out });
console.log(`release/${file}  sha256 ${manifest.sha256}  ${(index.length / 1024).toFixed(0)} KiB`);
