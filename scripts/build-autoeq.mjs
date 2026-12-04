// Regenerates public/data/autoeq from scripts/autoeq-src. Run after changing the manifest or sources.
import { readFileSync, readdirSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, buildProfile } from './autoeq-lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'scripts', 'autoeq-src');
const outDir = join(root, 'public', 'data', 'autoeq');

const entries = JSON.parse(readFileSync(join(srcDir, 'manifest.json'), 'utf8'));
const ids = new Set();
for (const entry of entries) {
  if (ids.has(entry.id)) throw new Error(`Duplicate AutoEQ id ${entry.id}`);
  ids.add(entry.id);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
for (const entry of entries) {
  const text = readFileSync(join(srcDir, entry.file), 'utf8');
  writeFileSync(join(outDir, `${entry.id}.json`), JSON.stringify(buildProfile(entry, text)) + '\n');
}
writeFileSync(join(outDir, 'index.json'), JSON.stringify(buildIndex(entries)) + '\n');
console.log(`AutoEQ: wrote index and ${entries.length} profiles to public/data/autoeq`);
