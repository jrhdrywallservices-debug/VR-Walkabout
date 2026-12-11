// Headless test of the standalone player export (run with:
// node scripts/player_export_test.mjs — dev server on :5199). Exports the demo
// tour plus one imported panorama, then plays the downloaded file from disk.
import { chromium } from 'playwright';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE = process.env.BASE_URL || 'http://localhost:5199';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAFElEQVR4nGP8z8DwnwEJMDGgAXQBAEcWAgF7i3lDAAAAAElFTkSuQmCC',
  'base64'
);
// Padded past the end of the image so it spans several base64 pieces in the player.
const bigPng = Buffer.concat([PNG, randomBytes(3_000_000)]);
const checksum = (bytes) => bytes.reduce((sum, byte) => (sum * 31 + byte) >>> 0, 0);

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const dir = mkdtempSync(join(tmpdir(), 'vr-player-'));
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'],
});

try {
  // 1. Export from the app
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    indexedDB.deleteDatabase('vr-walkabout');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#dashboard:not(.hidden)');
  await page.setInputFiles('#import-media-file', { name: 'room.png', mimeType: 'image/png', buffer: bigPng });
  await page.click('.media-card:has-text("room.png") button:has-text("Open panorama")');
  await page.waitForSelector('#editor-panel:not(.hidden)');
  await page.click('#btn-dashboard');
  await page.click('#dash-tabs button[data-tab=projects]');
  await page.fill('#project-name', 'Show <home>');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120000 }),
    page.click('#btn-export-player'),
  ]);
  assert(download.suggestedFilename() === 'Show_home_.html', `file name: ${download.suggestedFilename()}`);
  const file = join(dir, 'player.html');
  await download.saveAs(file);
  await page.close();
  console.log(`PASS player exported (${(readFileSync(file).length / 1e6).toFixed(1)} MB)`);

  // 2. Play it from disk
  const player = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  const requests = [];
  player.on('pageerror', (e) => errors.push(e.message));
  player.on('request', (request) => requests.push(request.url()));
  const skySrc = () => player.evaluate(() => document.getElementById('pano-sky').getAttribute('src') || '');
  const skyChanges = (from) => player.waitForFunction(
    (previous) => {
      const src = document.getElementById('pano-sky').getAttribute('src') || '';
      return src.startsWith('blob:') && src !== previous;
    },
    from,
    { timeout: 15000 }
  );
  const fire = (id) => player.evaluate((hotspotId) => {
    document.querySelector(`#hotspot-root [data-hotspot-id="${hotspotId}"]`)
      .dispatchEvent(new CustomEvent('click', { bubbles: true }));
  }, id);

  await player.goto(pathToFileURL(file).href);
  await skyChanges('');
  const lobby = await skySrc();
  assert(await player.title() === 'Show <home>', `title: ${await player.title()}`);
  assert(await player.textContent('#tour-title') === 'VR Walkabout Demo', 'tour title missing');
  assert(await player.textContent('.scene-chip.active') === 'Lobby', 'the start scene is not the lobby');
  assert(await player.locator('.scene-chip').count() === 5, 'expected 5 scene chips');
  assert(await player.isVisible('#scene-list'), 'scene list hidden');
  assert(await player.isVisible('#zoom-controls'), 'zoom controls hidden');
  assert(!(await player.$('#dashboard, #editor-panel, #builder')), 'the editor is in the player');
  console.log('PASS player shows the start scene from embedded media');

  // 3. Hotspots: navigation and a popup with embedded media
  await fire('h-lobby-art');
  await player.waitForSelector('#popup:not(.hidden) #popup-media img');
  const art = await player.$eval('#popup-media img', (img) => img.decode().then(() => [img.src, img.naturalWidth]));
  assert(art[0].startsWith('blob:') && art[1] > 0, 'popup image not loaded from embedded media');
  await player.click('#popup-close');
  await fire('h-lobby-hall');
  await skyChanges(lobby);
  assert(await player.textContent('#scene-name') === 'Hall', 'navigation did not reach the hall');
  await fire('h-hall-clip');
  await player.waitForSelector('#popup:not(.hidden) #popup-media video');
  assert((await player.$eval('#popup-media video', (v) => v.src)).startsWith('blob:'), 'popup video not embedded');
  await player.click('#popup-close');
  console.log('PASS hotspot navigation and popups work');

  // 4. A 360° video scene and the imported panorama, byte for byte
  await player.click('.scene-chip:has-text("Sky Room")');
  await player.waitForFunction(() => document.getElementById('pano-video').object3D.visible);
  assert(
    (await player.$eval('#pano-video-src', (v) => v.src)).startsWith('blob:'),
    '360° video not embedded'
  );
  const before = await skySrc();
  await player.click('.scene-chip:text-is("room")');
  await skyChanges(before);
  const bytes = await player.evaluate(async () => {
    const src = document.getElementById('pano-sky').getAttribute('src');
    return [...new Uint8Array(await (await fetch(src)).arrayBuffer())];
  });
  assert(bytes.length === bigPng.length, `imported panorama is ${bytes.length} bytes, not ${bigPng.length}`);
  assert(checksum(bytes) === checksum(bigPng), 'imported panorama differs from the original');
  console.log('PASS library media and 360° video are embedded intact');

  // 5. Nothing is loaded from the app; only A-Frame's label font comes from the web
  const remote = requests.filter((url) => /^https?:/.test(url) && !url.startsWith('https://cdn.aframe.io/'));
  assert(!remote.length, `player requested ${remote.join(', ')}`);
  assert(!errors.length, `page errors: ${errors.join('; ')}`);
  console.log('ALL PLAYER EXPORT TESTS PASSED');
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
