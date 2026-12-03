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

const LRC = [
  '[00:00.50]First lyric line',
  '[00:03.00]Second lyric line',
  '[00:06.00]Third lyric line',
  '[00:09.00]Fourth lyric line',
  '[00:12.00]Fifth lyric line',
  '[00:15.00]Sixth lyric line',
].join('\n');

async function importTrack(page: Page, title: string): Promise<void> {
  await page.locator('#file-input').setInputFiles(mp3File(title));
  await expect(page.locator('[data-testid="track-row"]', { hasText: title })).toBeVisible();
}

test.describe('Liquid Glass player', () => {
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

  test('plays a track, opens Now Playing, and collapses it again', async ({ page }) => {
    await importTrack(page, 'Sine Wave');
    await page.locator('[data-testid="track-row"] .track-meta').first().click();

    const mini = page.locator('[data-testid="mini-player"]');
    await expect(mini).toBeVisible();
    await expect(mini.locator('.mini-title')).toHaveText('Sine Wave');

    // A quick tap on the MiniPlayer expands Now Playing.
    const box = await mini.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + 8);
    await expect(page.locator('[data-testid="now-playing"]')).toHaveClass(/is-open/);
    await expect(page.locator('[data-testid="np-title"]')).toHaveText('Sine Wave');

    await page.getByRole('button', { name: 'Collapse Now Playing' }).click();
    await expect(page.locator('[data-testid="now-playing"]')).not.toHaveClass(/is-open/);
  });

  test('shows the Quality Badge popover with codec telemetry', async ({ page }) => {
    await importTrack(page, 'Badge Test');
    await page.locator('[data-testid="track-row"] .track-meta').first().click();
    await page.locator('[data-testid="mini-player"] .mini-title').click({ force: true });

    const badge = page.locator('[data-testid="quality-badge"]');
    await expect(badge).toHaveText('Lossy');
    await badge.click();
    const popover = page.locator('[data-testid="quality-popover"]');
    await expect(popover).toBeVisible();
    await expect(popover).toContainText('MP3');
    await expect(popover).toContainText('Sound Check');
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
  });

  test('imports LRC lyrics, seeks on tap, and exports a 1080x1350 lyric card', async ({ page }) => {
    await importTrack(page, 'Lyric Song');
    await page.locator('[data-testid="track-row"] .track-meta').first().click();
    await page.locator('[data-testid="mini-player"] .mini-title').click({ force: true });
    await expect(page.locator('[data-testid="now-playing"]')).toHaveClass(/is-open/);

    await page.locator('.lyrics input[type="file"]').setInputFiles({
      name: 'lyric-song.lrc',
      mimeType: 'text/plain',
      buffer: Buffer.from(LRC),
    });
    const lines = page.locator('[data-testid="lyric-line"]');
    await expect(lines).toHaveCount(6);
    await expect(lines.nth(0)).toContainText('First lyric line');

    // Long press starts card sharing with the pressed line selected.
    const first = lines.nth(0);
    await first.scrollIntoViewIfNeeded();
    const firstBox = await first.boundingBox();
    expect(firstBox).not.toBeNull();
    await page.mouse.move(firstBox!.x + 20, firstBox!.y + 10);
    await page.mouse.down();
    await page.waitForTimeout(600);
    await page.mouse.up();
    await expect(page.locator('.sharing-bar')).toBeVisible();

    // Extend the selection by one adjacent line. The card button then becomes enabled.
    await lines.nth(1).click();
    await expect(page.locator('.sharing-count')).toHaveText('2 lines selected');
    const cardButton = page.getByRole('button', { name: 'Create card PNG' });
    await expect(cardButton).toBeEnabled();

    const downloadPromise = page.waitForEvent('download');
    await cardButton.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/lyric card\.png$/);
    const path = await download.path();
    const bytes = readFileSync(path!);
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(1080);
    expect(bytes.readUInt32BE(20)).toBe(1350);
  });

  test('a leftward swipe on the MiniPlayer skips to the next track', async ({ page }) => {
    // The library lists the newest import first, so the first-imported track is the next one.
    await importTrack(page, 'Swipe Target Alpha');
    await importTrack(page, 'Swipe Target Beta');
    await page.locator('[data-testid="track-row"]', { hasText: 'Swipe Target Beta' }).locator('.track-meta').click();

    const mini = page.locator('[data-testid="mini-player"]');
    await expect(mini.locator('.mini-title')).toHaveText('Swipe Target Beta');
    const box = await mini.boundingBox();
    expect(box).not.toBeNull();
    const y = box!.y + box!.height / 2;
    const startX = box!.x + box!.width * 0.7;
    await page.mouse.move(startX, y);
    await page.mouse.down();
    for (let step = 1; step <= 10; step++) {
      await page.mouse.move(startX - step * 12, y);
    }
    await page.mouse.up();
    await expect(mini.locator('.mini-title')).toHaveText('Swipe Target Alpha');
    await expect(page.locator('[data-testid="now-playing"]')).not.toHaveClass(/is-open/);
  });

  test('rejects a card selection that is not consecutive', async ({ page }) => {
    await importTrack(page, 'Selection Song');
    await page.locator('[data-testid="track-row"] .track-meta').first().click();
    await page.locator('[data-testid="mini-player"] .mini-title').click({ force: true });
    await page.locator('.lyrics input[type="file"]').setInputFiles({
      name: 'selection.lrc',
      mimeType: 'text/plain',
      buffer: Buffer.from(LRC),
    });
    const lines = page.locator('[data-testid="lyric-line"]');
    await expect(lines).toHaveCount(6);

    await page.getByRole('button', { name: 'Share card' }).click();
    await lines.nth(0).click();
    await lines.nth(2).click();
    await expect(page.locator('#status')).toHaveText('Select up to 5 consecutive lines.');
    await expect(page.locator('.sharing-count')).toHaveText('1 line selected');
  });
});
