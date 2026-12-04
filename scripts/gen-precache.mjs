// Injects the precache list and a content-derived build id into dist/sw.js.
// Runs after `vite build`. Fails loudly if the placeholders are missing.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DIST = path.resolve('dist');
const LIST_TOKEN = '/*@precache*/ []';
const ID_TOKEN = "/*@build-id*/ 'dev'";

async function walk(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await walk(path.join(dir, entry.name), relative)));
    } else {
      files.push(relative);
    }
  }
  return files;
}

// Lazy Butterchurn chunks (the WebGL visualizer and its ~650 kB preset pack) are excluded. They are
// fetched on first use and stored by the service worker's runtime cache instead of being precached.
const LAZY_CHUNK = /^assets\/butterchurn/;
// AutoEQ profile shards are fetched on first use and stored by the runtime cache. Only the small
// index is precached, so the offline shell stays small and each profile costs bytes only when chosen.
const LAZY_AUTOEQ_SHARD = /^data\/autoeq\/(?!index\.json$)/;
const files = (await walk(DIST))
  .filter((file) => file !== 'sw.js')
  .filter((file) => !LAZY_CHUNK.test(file))
  .filter((file) => !LAZY_AUTOEQ_SHARD.test(file))
  .sort();

const hash = createHash('sha256');
for (const file of files) {
  hash.update(file);
  hash.update(await readFile(path.join(DIST, file)));
}
const buildId = hash.digest('hex').slice(0, 12);

const swPath = path.join(DIST, 'sw.js');
let sw = await readFile(swPath, 'utf8');
if (!sw.includes(LIST_TOKEN) || !sw.includes(ID_TOKEN)) {
  throw new Error('dist/sw.js is missing the precache placeholders');
}
sw = sw.replace(LIST_TOKEN, () => JSON.stringify(files));
sw = sw.replace(ID_TOKEN, () => JSON.stringify(buildId));
await writeFile(swPath, sw);

console.log(`precache: ${files.length} files, build ${buildId}`);
