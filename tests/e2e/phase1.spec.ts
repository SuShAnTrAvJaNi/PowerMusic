import { expect, test, type Page } from '@playwright/test';
import { apicFrame, buildFlac, buildMp3, PNG_HEADER, textFrame, txxxFrame } from '../fixtures/audio';

const DEV = process.env.PM_TARGET === 'dev';
const APP_PATH = DEV ? '/' : '/PowerMusic/';

function mp3File() {
  const bytes = buildMp3({
    id3: {
      version: 4,
      frames: [
        textFrame('TIT2', 'Sine Wave'),
        textFrame('TPE1', 'Test Artist'),
        textFrame('TALB', 'Test Album'),
        txxxFrame('REPLAYGAIN_TRACK_GAIN', '-6.54 dB'),
        apicFrame('image/png', PNG_HEADER),
      ],
    },
    frames: 400,
    xingFrames: 400,
  });
  return { name: 'sine-wave.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from(bytes) };
}

function flacFile() {
  const bytes = buildFlac({
    sampleRate: 44100,
    channels: 2,
    bitsPerSample: 16,
    totalSamples: 441000,
    comments: ['TITLE=Chirp', 'ARTIST=Test Artist', 'ALBUM=Test Album', 'TRACKNUMBER=2'],
  });
  return { name: 'chirp.flac', mimeType: 'audio/flac', buffer: Buffer.from(bytes) };
}

function watchErrors(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  return problems;
}

const rows = (page: Page) => page.locator('[data-testid="track-row"]');

async function openLibrary(page: Page): Promise<void> {
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
}

async function importFiles(page: Page, files: Array<{ name: string; mimeType: string; buffer: Buffer }>, expected: string) {
  await page.locator('#file-input').setInputFiles(files);
  await expect(page.locator('#status')).toContainText(expected);
}

async function storeCount(page: Page, store: string): Promise<number> {
  return page.evaluate(
    (storeName) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('powermusic');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(storeName, 'readonly');
          const request = tx.objectStore(storeName).count();
          request.onsuccess = () => {
            resolve(request.result);
            db.close();
          };
          request.onerror = () => reject(request.error);
        };
      }),
    store,
  );
}

test('imports an MP3 and a FLAC with tag-derived titles and durations', async ({ page }) => {
  const problems = watchErrors(page);
  await openLibrary(page);
  await importFiles(page, [mp3File(), flacFile()], 'Added 2');

  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).filter({ hasText: 'Sine Wave' })).toBeVisible();
  await expect(rows(page).filter({ hasText: 'Chirp' })).toContainText('0:10');
  await expect(rows(page).filter({ hasText: 'Sine Wave' }).locator('img')).toHaveAttribute('src', /^blob:/);
  expect(problems).toEqual([]);
});

test('skips a re-imported file as a duplicate', async ({ page }) => {
  const problems = watchErrors(page);
  await openLibrary(page);
  await importFiles(page, [mp3File()], 'Added 1');
  await importFiles(page, [mp3File()], 'duplicate');
  await expect(rows(page)).toHaveCount(1);
  expect(problems).toEqual([]);
});

test('keeps the library across a reload', async ({ page }) => {
  const problems = watchErrors(page);
  await openLibrary(page);
  await importFiles(page, [mp3File(), flacFile()], 'Added 2');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  expect(await storeCount(page, 'tracks')).toBe(2);
  expect(await storeCount(page, 'blobs')).toBe(2);
  expect(await storeCount(page, 'artwork')).toBe(1);
  expect(problems).toEqual([]);
});

test('removes a track and keeps the removal after reload', async ({ page }) => {
  const problems = watchErrors(page);
  await openLibrary(page);
  await importFiles(page, [mp3File(), flacFile()], 'Added 2');
  await rows(page).filter({ hasText: 'Chirp' }).getByRole('button', { name: 'Remove Chirp' }).click();
  await expect(rows(page)).toHaveCount(1);
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
  expect(await storeCount(page, 'tracks')).toBe(1);
  expect(await storeCount(page, 'blobs')).toBe(1);
  expect(problems).toEqual([]);
});

test('requests only same-origin resources under the app path', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(request.url()));
  await openLibrary(page);
  const origin = new URL(page.url()).origin;
  for (const url of requested) {
    const parsed = new URL(url);
    if (parsed.protocol === 'blob:' || parsed.protocol === 'data:') continue;
    expect(parsed.origin, url).toBe(origin);
    expect(parsed.pathname.startsWith(APP_PATH), url).toBe(true);
  }
});

test('manifest and icons resolve relative to the app path', async ({ page }) => {
  await openLibrary(page);
  const result = await page.evaluate(async () => {
    const manifestUrl = new URL('./manifest.json', document.baseURI).href;
    const manifest = (await (await fetch(manifestUrl)).json()) as {
      start_url: string;
      scope: string;
      icons: Array<{ src: string }>;
    };
    const statuses = await Promise.all(
      manifest.icons.map(async (icon) => (await fetch(new URL(icon.src, manifestUrl).href)).status),
    );
    return {
      startUrl: new URL(manifest.start_url, manifestUrl).href,
      scope: new URL(manifest.scope, manifestUrl).href,
      statuses,
    };
  });
  const origin = new URL(page.url()).origin;
  expect(result.startUrl).toBe(`${origin}${APP_PATH}`);
  expect(result.scope).toBe(`${origin}${APP_PATH}`);
  expect(result.statuses).toEqual([200, 200, 200, 200]);
});

test('serves the library offline after the service worker takes control', async ({ page, context }) => {
  test.skip(DEV, 'The service worker is registered only in production builds');
  const problems = watchErrors(page);
  await openLibrary(page);
  await importFiles(page, [mp3File()], 'Added 1');

  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
  await expect(rows(page)).toHaveCount(1);

  const cacheNames = await page.evaluate(() => caches.keys());
  expect(cacheNames.some((name) => name.startsWith('powermusic-'))).toBe(true);
  await context.setOffline(false);
  expect(problems).toEqual([]);
});
