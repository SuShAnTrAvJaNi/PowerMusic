// Fails the build if dist/ contains root-absolute ("/...") URLs, which break GitHub Pages
// project subpaths. Also checks that the generated sw.js has no unreplaced placeholders.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const DIST = path.resolve('dist');
const MARKUP_OR_MANIFEST = new Set(['.html', '.webmanifest', '.json']);
const CODE = new Set(['.js', '.mjs', '.css']);
const ASSET_EXTENSION = /\.(?:js|mjs|css|json|html|svg|png|jpe?g|webp|webmanifest|wasm|woff2?|ttf|otf|mp3|flac)$/i;
// A quote, backtick, '(' or '=' immediately followed by a single leading slash.
const ROOT_REFERENCE = /(["'`(=])\/(?!\/)([^"'`\s)<>]*)/g;

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else files.push(full);
  }
  return files;
}

const violations = [];
for (const file of await walk(DIST)) {
  const ext = path.extname(file).toLowerCase();
  const isMarkup = MARKUP_OR_MANIFEST.has(ext);
  if (!isMarkup && !CODE.has(ext)) continue;

  const text = await readFile(file, 'utf8');
  for (const match of text.matchAll(ROOT_REFERENCE)) {
    const value = match[2] ?? '';
    // Markup and manifests: any root-absolute reference is a violation.
    // Code: only references that look like asset paths, to avoid flagging division or regex text.
    if (isMarkup || ASSET_EXTENSION.test(value)) {
      const line = text.slice(0, match.index).split('\n').length;
      violations.push(`${path.relative(process.cwd(), file)}:${line}  /${value}`);
    }
  }
}

const sw = await readFile(path.join(DIST, 'sw.js'), 'utf8');
for (const token of ['/*@precache*/', '/*@build-id*/']) {
  if (sw.includes(token)) violations.push(`dist/sw.js still contains placeholder ${token}`);
}

if (violations.length > 0) {
  console.error('Root-absolute or unresolved references found:');
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
console.log('relative paths: ok');
