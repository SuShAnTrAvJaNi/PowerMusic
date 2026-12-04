import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { buildMp3, textFrame, PNG_HEADER, apicFrame } from '../fixtures/audio';

const DEV = process.env.PM_TARGET === 'dev';
const APP_PATH = DEV ? '/' : '/PowerMusic/';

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

const APO_TEXT = ['Preamp: -3.0 dB', 'Filter 1: ON PK Fc 1000 Hz Gain 4.0 dB Q 1.00', 'Filter 2: ON LSC Fc 105 Hz Gain -2.0 dB Q 0.71', ''].join('\n');

// Mirrors curve-model.freqToX so the test can aim at a node.
function xForHz(hz: number, width: number): number {
  return ((Math.log10(hz) - Math.log10(20)) / (Math.log10(24000) - Math.log10(20))) * width;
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

async function canvasBox(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.getByTestId('spline-canvas').boundingBox();
  if (!box) throw new Error('Spline canvas is not laid out');
  return box;
}

// Screen point for a frequency and a gain fraction (0 = centre, 1 = top of the ±range).
async function pointFor(page: Page, hz: number, fraction = 0): Promise<{ x: number; y: number }> {
  const box = await canvasBox(page);
  return { x: box.x + xForHz(hz, box.width), y: box.y + box.height / 2 - fraction * (box.height / 2) };
}

async function canvasAttr(page: Page, name: string): Promise<string | undefined> {
  return (await page.getByTestId('spline-canvas').getAttribute(`data-${name}`)) ?? undefined;
}

test.describe('Phase 4: DSP cockpit, scheduler, and visualizer', () => {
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

  test('library rows have no nested interactive elements', async ({ page }) => {
    await importTrack(page, 'Markup Check');
    const row = page.locator('[data-testid="track-row"]', { hasText: 'Markup Check' });
    await expect(row.locator('xpath=self::li')).toHaveCount(1);
    await expect(row).not.toHaveAttribute('role', 'button');
    await expect(row.locator('button button, [role="button"] button')).toHaveCount(0);
    await expect(row.locator('button.track-play')).toHaveCount(1);
    await expect(row.getByRole('button', { name: 'Remove Markup Check' })).toHaveCount(1);
  });

  test('swipes between the three decks', async ({ page }) => {
    await importTrack(page, 'Deck Swipe');
    await playTrack(page, 'Deck Swipe');
    await openCockpit(page);
    await expect(page.getByTestId('deck-tab-0')).toHaveAttribute('aria-selected', 'true');
    const title = await page.getByTestId('band-title').boundingBox();
    if (!title) throw new Error('band title not laid out');
    const startX = title.x + title.width / 2;
    const y = title.y + title.height / 2;
    await page.mouse.move(startX, y);
    await page.mouse.down();
    await page.mouse.move(startX - 60, y, { steps: 6 });
    await page.mouse.move(startX - 160, y, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId('deck-tab-1')).toHaveAttribute('aria-selected', 'true');
  });

  test('dragging a node changes its frequency and gain', async ({ page }) => {
    await importTrack(page, 'Node Drag');
    await playTrack(page, 'Node Drag');
    await openCockpit(page);
    await page.getByTestId('add-band').click();
    await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-bands', '1');

    const start = await pointFor(page, 1000, 0);
    const end = { x: start.x + 60, y: start.y - 40 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 10 });
    await page.mouse.up();

    expect(Number(await canvasAttr(page, 'gain-sum'))).toBeGreaterThan(0);
    await expect(page.getByTestId('band-title')).not.toHaveText(/\+0\.0 dB/);
    await expect(page.getByTestId('band-title')).toContainText('dB');
  });

  test('wheel changes Q, and double-tap resets the gain to 0.0 dB', async ({ page }) => {
    await importTrack(page, 'Wheel Q');
    await playTrack(page, 'Wheel Q');
    await openCockpit(page);
    await page.getByTestId('add-band').click();
    const node = await pointFor(page, 1000, 0);
    await page.mouse.move(node.x, node.y);
    await page.mouse.down();
    await page.mouse.move(node.x, node.y - 50, { steps: 8 });
    await page.mouse.up();
    const lifted = await pointFor(page, 1000, 0.5);

    const qInput = page.getByTestId('band-q');
    const before = await qInput.inputValue();
    await page.mouse.move(lifted.x, lifted.y);
    await page.mouse.wheel(0, -200);
    await expect.poll(() => qInput.inputValue()).not.toBe(before);

    expect(Number(await canvasAttr(page, 'gain-sum'))).toBeGreaterThan(0);
    await page.mouse.dblclick(lifted.x, lifted.y);
    await expect.poll(async () => Number(await canvasAttr(page, 'gain-sum'))).toBeCloseTo(0, 2);
  });

  test('long press opens the filter and routing menu', async ({ page }) => {
    await importTrack(page, 'Long Press');
    await playTrack(page, 'Long Press');
    await openCockpit(page);
    await page.getByTestId('add-band').click();
    const node = await pointFor(page, 1000, 0);
    await page.mouse.move(node.x, node.y);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    const menu = page.getByTestId('eq-menu');
    await expect(menu).toBeVisible();
    await menu.locator('[data-routing="right"]').click();
    await expect(menu.locator('[data-routing="right"]')).toHaveAttribute('aria-checked', 'true');
  });

  test('double-tapping empty canvas toggles the ±15 / ±6 dB zoom', async ({ page }) => {
    await importTrack(page, 'Zoom');
    await playTrack(page, 'Zoom');
    await openCockpit(page);
    await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-zoom', '15');
    const box = await canvasBox(page);
    await page.mouse.dblclick(box.x + 14, box.y + 14);
    await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-zoom', '6');
  });

  test('graphic swipe-draw paints band gains along the stroke', async ({ page }) => {
    await importTrack(page, 'Swipe Draw');
    await playTrack(page, 'Swipe Draw');
    await openCockpit(page);
    await page.getByTestId('mode-graphic').click();
    await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-eq-mode', 'graphic');
    await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-bands', '10');
    expect(Number(await canvasAttr(page, 'gain-sum'))).toBeCloseTo(0, 2);

    const box = await canvasBox(page);
    const y = box.y + box.height * 0.25;
    await page.mouse.move(box.x + 12, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 12, y, { steps: 30 });
    await page.mouse.up();
    expect(Number(await canvasAttr(page, 'gain-sum'))).toBeGreaterThan(0);
  });

  test('applies an Apple preset and imports and exports Equalizer APO', async ({ page }) => {
    await importTrack(page, 'Presets');
    await playTrack(page, 'Presets');
    await openCockpit(page);
    await page.getByTestId('open-presets').click();
    await expect(page.getByTestId('presets-drawer')).toBeVisible();
    await page.getByTestId('apple-preset-rock').click();
    await page.getByTestId('presets-close').click();
    await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-bands', '10');

    await page.getByTestId('open-presets').click();
    await page.getByTestId('apo-import').setInputFiles({ name: 'Test.txt', mimeType: 'text/plain', buffer: Buffer.from(APO_TEXT) });
    await expect(page.getByTestId('apo-apply')).toBeVisible();
    await page.getByTestId('apo-apply').click();
    await expect(page.getByTestId('spline-canvas')).toHaveAttribute('data-bands', '2');

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('apo-export').click()]);
    expect(download.suggestedFilename()).toBe('powermusic.txt');
    const exported = readFileSync(await download.path(), 'utf8');
    expect(exported).toContain('Filter');
    expect(exported).toContain('Preamp');
  });

  test('hold-to-scan on Next scans without changing the track', async ({ page }) => {
    await importTrack(page, 'Scan One');
    await importTrack(page, 'Scan Two');
    await playTrack(page, 'Scan One');
    await openNowPlaying(page);
    const title = page.getByTestId('np-title');
    await expect(title).toHaveText('Scan One');

    await expect(page.locator('[data-testid="now-playing"]')).toHaveAttribute('data-playing', 'true');
    const next = page.getByTestId('next');
    // Wait for the sheet's slide animation to finish, then confirm the button is what sits under the point.
    await page.waitForFunction(() => document.getAnimations().length === 0);
    const box = await next.boundingBox();
    if (!box) throw new Error('Next button is not laid out');
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await expect
      .poll(() => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-testid="next"]') !== null, [cx, cy] as [number, number]))
      .toBe(true);
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await expect(page.locator('[data-testid="now-playing"]')).toHaveAttribute('data-scanning', 'true', { timeout: 3000 });
    await page.waitForTimeout(400);
    await page.mouse.up();
    await expect(page.locator('[data-testid="now-playing"]')).toHaveAttribute('data-scanning', 'false');
    await expect(title).toHaveText('Scan One');
  });

  test('visualizer opens, toggles the HUD on tap, and switches modes', async ({ page }) => {
    await importTrack(page, 'Visual');
    await playTrack(page, 'Visual');
    await openNowPlaying(page);
    await page.getByTestId('open-visualizer').click();
    const viz = page.getByTestId('visualizer');
    await expect(viz).toBeVisible();
    await expect(viz).toHaveAttribute('data-mode', 'spectrum');

    await page.getByTestId('viz-mode-scope').click();
    await expect(viz).toHaveAttribute('data-mode', 'scope');

    const hud = page.getByTestId('viz-hud');
    await expect(hud).toBeVisible();
    const canvas = page.getByTestId('viz-canvas');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('visualizer canvas is not laid out');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 4);
    await expect(hud).toBeHidden();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 4);
    await expect(hud).toBeVisible();

    await page.getByTestId('viz-mode-milkdrop').click();
    await expect(viz).toHaveAttribute('data-mode', 'milkdrop');
    // Milkdrop needs WebGL2. Where it is missing, the visualizer reports that and falls back.
    await expect
      .poll(async () => (await viz.getAttribute('data-mode')) === 'milkdrop' || (await page.getByTestId('viz-message').textContent())?.includes('unavailable') === true, {
        timeout: 30000,
      })
      .toBe(true);
    await page.getByRole('button', { name: 'Close visualizer' }).click();
    await expect(viz).toBeHidden();
  });

  test('offline reload keeps the library, playback, and cockpit working', async ({ page, context }) => {
    // The service worker is registered only in production builds, so offline reload needs the prod target.
    test.skip(DEV, 'service worker is production-only');
    await importTrack(page, 'Offline Mix');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('[data-testid="track-row"]', { hasText: 'Offline Mix' })).toBeVisible();
    await playTrack(page, 'Offline Mix');
    await openCockpit(page);
    await expect(page.getByTestId('eq-cockpit')).toBeVisible();
    await context.setOffline(false);
  });
});
