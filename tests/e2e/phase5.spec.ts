import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { buildMp3, textFrame, PNG_HEADER, apicFrame } from '../fixtures/audio';

const DEV = process.env.PM_TARGET === 'dev';
const APP_PATH = DEV ? '/' : '/PowerMusic/';

const APO_TWO_BANDS = ['Preamp: -3.0 dB', 'Filter 1: ON PK Fc 1000 Hz Gain 4.0 dB Q 1.00', 'Filter 2: ON LSC Fc 105 Hz Gain -2.0 dB Q 0.71', ''].join('\n');

function mp3File(title: string) {
  const bytes = buildMp3({
    id3: {
      version: 4,
      frames: [textFrame('TIT2', title), textFrame('TPE1', 'Test Artist'), textFrame('TALB', 'Test Album'), apicFrame('image/png', PNG_HEADER)],
    },
    frames: 400,
    xingFrames: 400,
  });
  return { name: `${title}.mp3`, mimeType: 'audio/mpeg', buffer: Buffer.from(bytes) };
}

async function importTrack(page: Page, title: string): Promise<void> {
  await page.locator('#file-input').setInputFiles(mp3File(title));
  await expect(page.locator('[data-testid="track-row"]', { hasText: title })).toBeVisible();
}

async function playTrack(page: Page, title: string): Promise<void> {
  await page.locator('[data-testid="track-row"]', { hasText: title }).locator('.track-meta').click();
  await expect(page.locator('[data-testid="mini-player"]')).toBeVisible();
}

async function openNowPlaying(page: Page): Promise<void> {
  await page.locator('[data-testid="mini-player"] .mini-title').click();
  await expect(page.locator('[data-testid="now-playing"]')).toHaveClass(/is-open/);
}

async function openCockpit(page: Page): Promise<void> {
  await openNowPlaying(page);
  await page.getByTestId('open-dsp').click();
  await expect(page.getByTestId('eq-cockpit')).toBeVisible();
}

// Opens the presets drawer and applies a two-band APO preset, so later AutoEQ loads visibly change the band count.
async function applyTwoBandPreset(page: Page): Promise<void> {
  await page.getByTestId('open-presets').click();
  await expect(page.getByTestId('presets-drawer')).toBeVisible();
  await page.getByTestId('apo-import').setInputFiles({ name: 'Two.txt', mimeType: 'text/plain', buffer: Buffer.from(APO_TWO_BANDS) });
  await page.getByTestId('apo-apply').click();
  await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-bands', '2');
  await page.getByTestId('presets-close').click();
}

test.describe('Phase 5: AutoEQ starter set, analysis cache, and spectrum caps', () => {
  let pageErrors: string[];

  test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(message.text());
    });
    await page.goto(APP_PATH);
    await expect(page.locator('[data-testid="track-list"]')).toBeAttached();
  });

  test.afterEach(() => {
    expect(pageErrors).toEqual([]);
  });

  test('loads the AutoEQ index with attribution and fetches a profile only when chosen', async ({ page }) => {
    const shardRequests: string[] = [];
    page.on('request', (request) => {
      const url = request.url();
      if (url.includes('/data/autoeq/')) shardRequests.push(url.split('/data/autoeq/')[1] ?? '');
    });

    await importTrack(page, 'Profiles');
    await playTrack(page, 'Profiles');
    await openCockpit(page);
    await applyTwoBandPreset(page);

    await page.getByTestId('open-presets').click();
    await expect(page.getByTestId('autoeq-profile').first()).toBeVisible();
    await expect(page.getByTestId('autoeq-profile')).toHaveCount(36);
    await expect(page.getByTestId('presets-drawer')).toContainText('MIT licence');
    expect(shardRequests).toEqual(['index.json']);

    await page.getByTestId('autoeq-search').fill('HD 650');
    const profile = page.getByTestId('autoeq-profile');
    await expect(profile).toHaveCount(1);
    await expect(profile.first()).toContainText('Sennheiser HD 650');

    await page.getByTestId('autoeq-profile').first().click();
    await expect(page.getByTestId('presets-drawer')).toContainText('Loaded Sennheiser HD 650.');
    await page.getByTestId('presets-close').click();
    await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-bands', '10');
    expect(shardRequests.filter((name) => name !== 'index.json')).toEqual(['sennheiser-hd-650.json']);
  });

  test('stores the loudness analysis in IndexedDB keyed by the track fingerprint', async ({ page }) => {
    // A silent fixture has no finite loudness, so the test uses a generated 440 Hz tone (see tests/fixtures).
    const tone = readFileSync(join(process.cwd(), 'tests', 'fixtures', 'tone-2s.mp3'));
    await page.locator('#file-input').setInputFiles({ name: 'tone-2s.mp3', mimeType: 'audio/mpeg', buffer: tone });
    await expect(page.locator('[data-testid="track-row"]', { hasText: 'tone-2s' })).toBeVisible();
    await playTrack(page, 'tone-2s');

    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              new Promise<{ hasStore: boolean; rows: { version: number; lufs: number | null }[] }>((resolve, reject) => {
                const request = indexedDB.open('powermusic');
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                  const db = request.result;
                  const hasStore = db.objectStoreNames.contains('analysis');
                  if (!hasStore) {
                    db.close();
                    resolve({ hasStore, rows: [] });
                    return;
                  }
                  const tx = db.transaction('analysis', 'readonly');
                  const getAll = tx.objectStore('analysis').getAll();
                  getAll.onsuccess = () => {
                    const rows = (getAll.result as { version: number; lufs: number }[]).map((row) => ({
                      version: row.version,
                      lufs: Number.isFinite(row.lufs) ? row.lufs : null,
                    }));
                    db.close();
                    resolve({ hasStore, rows });
                  };
                  getAll.onerror = () => reject(getAll.error);
                };
              }),
          ),
        { timeout: 20_000 },
      )
      .toEqual(expect.objectContaining({ hasStore: true, rows: [expect.objectContaining({ version: 1, lufs: expect.any(Number) })] }));
  });

  test('spectrum mode draws with peak caps and no errors', async ({ page }) => {
    await importTrack(page, 'Spectrum');
    await playTrack(page, 'Spectrum');
    await openNowPlaying(page);
    await page.getByTestId('open-visualizer').click();
    const viz = page.getByTestId('visualizer');
    await expect(viz).toHaveAttribute('data-mode', 'spectrum');
    await expect(page.getByTestId('viz-canvas')).toBeVisible();
    // Let several frames run so the caps update and draw.
    await page.waitForTimeout(500);
    await expect(viz).toHaveAttribute('data-mode', 'spectrum');
  });

  test('a previously loaded AutoEQ profile still applies offline', async ({ page, context }) => {
    // The service worker is registered only in production builds.
    test.skip(DEV, 'service worker is production-only');
    await importTrack(page, 'Offline Profile');
    await playTrack(page, 'Offline Profile');
    await openCockpit(page);
    await applyTwoBandPreset(page);
    await page.getByTestId('open-presets').click();
    await page.getByTestId('autoeq-search').fill('HD 650');
    await page.getByTestId('autoeq-profile').first().click();
    await expect(page.getByTestId('presets-drawer')).toContainText('Loaded Sennheiser HD 650.');
    await page.getByTestId('presets-close').click();

    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('[data-testid="track-row"]', { hasText: 'Offline Profile' })).toBeVisible();
    await playTrack(page, 'Offline Profile');
    await openCockpit(page);
    await applyTwoBandPreset(page);
    await page.getByTestId('open-presets').click();
    await page.getByTestId('autoeq-search').fill('HD 650');
    await page.getByTestId('autoeq-profile').first().click();
    await expect(page.getByTestId('presets-drawer')).toContainText('Loaded Sennheiser HD 650.');
    await page.getByTestId('presets-close').click();
    await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-bands', '10');
    await context.setOffline(false);
  });
});
