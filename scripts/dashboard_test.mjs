// Headless test of dashboard, media library, projects, and the panorama
// builder (run with: node scripts/dashboard_test.mjs — dev server on :5199).
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://localhost:5199';

// Tiny valid 4x4 red PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAFElEQVR4nGP8z8DwnwEJMDGgAXQBAEcWAgF7i3lDAAAAAElFTkSuQmCC',
  'base64'
);

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.evaluate(() => {
  localStorage.clear();
  indexedDB.deleteDatabase('vr-walkabout');
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForFunction(() => document.querySelectorAll('.scene-chip').length === 4);

// 1. Open dashboard
await page.click('#btn-dashboard');
await page.waitForSelector('#dashboard:not(.hidden)');
console.log('PASS dashboard opens');

// 2. Import media
await page.click('#dash-tabs button[data-tab=media]');
await page.setInputFiles('#import-media-file', {
  name: 'red-pano.png',
  mimeType: 'image/png',
  buffer: PNG,
});
await page.waitForSelector('.media-card');
console.log('PASS media imported');

// 3. Use as scene
await page.click('.media-card button:has-text("Scene")');
await page.waitForFunction(() => document.querySelectorAll('.scene-chip').length === 5);
console.log('PASS media added as scene');

// 4. Navigate to the new media scene; sky should get a blob: URL
await page.click('#dash-close');
const chipIds = await page.$$eval('.scene-chip', (els) => els.map((e) => e.dataset.sceneId));
const newId = chipIds[4];
await page.click(`.scene-chip[data-scene-id="${newId}"]`);
await page.waitForFunction(() => {
  const src = document.getElementById('pano-sky').getAttribute('src') || '';
  return src.startsWith('blob:');
});
console.log('PASS media: scene resolves to blob URL');

// 5. Save project
await page.click('#btn-dashboard');
await page.click('#dash-tabs button[data-tab=projects]');
await page.fill('#project-name', 'Test Project');
await page.click('#btn-save-project');
await page.waitForSelector('#project-list li:not(.empty)');
const projectName = await page.$eval('#project-list li span', (e) => e.textContent);
if (projectName !== 'Test Project') throw new Error('project not listed: ' + projectName);
console.log('PASS project saved and listed');

// 6. New project resets to 4 scenes, then load Test Project restores 5
await page.click('#btn-new-project');
await page.waitForFunction(() => document.querySelectorAll('.scene-chip').length === 4);
await page.click('#btn-dashboard');
await page.click('#dash-tabs button[data-tab=projects]');
await page.click('#project-list li button:has-text("Load")');
await page.waitForFunction(() => document.querySelectorAll('.scene-chip').length === 5);
console.log('PASS project load restores scenes');

// 7. Export project file
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.click('#btn-dashboard').then(() => page.click('#btn-export-project')),
]);
const path = await download.path();
const fs = await import('fs');
const exported = JSON.parse(fs.readFileSync(path, 'utf8'));
if (exported.format !== 'vr-walkabout-project@1') throw new Error('bad export format');
if (!exported.media.length) throw new Error('export missing embedded media');
console.log('PASS project export embeds media');

// 8. Media survives reload (IndexedDB persistence)
await page.reload({ waitUntil: 'networkidle' });
await page.waitForFunction(() => document.querySelectorAll('.scene-chip').length === 5);
await page.click(`.scene-chip[data-scene-id="${newId}"]`);
await page.waitForFunction(() => (document.getElementById('pano-sky').getAttribute('src') || '').startsWith('blob:'));
console.log('PASS media persists across reload');

// 9. Panorama builder: open, load a detailed photo on the front wall
const artwork = fs.readFileSync(new URL('../public/media/artwork.jpg', import.meta.url));
await page.click('#btn-dashboard');
await page.click('#dash-tabs button[data-tab=builder]');
await page.waitForSelector('#builder:not(.hidden)');
const panoSum = () =>
  page.evaluate(() => {
    const c = document.getElementById('builder-canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let s = 0;
    for (let i = 0; i < d.length; i += 400) s += d[i];
    return s;
  });
const s0 = await panoSum();
await page.setInputFiles('#bw-photo-file', { name: 'wall.jpg', mimeType: 'image/jpeg', buffer: artwork });
await page.waitForFunction((prev) => {
  const c = document.getElementById('builder-canvas');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let s = 0;
  for (let i = 0; i < d.length; i += 400) s += d[i];
  return s !== prev;
}, s0);
// photo editor should show the photo (hint hidden)
const hintHidden = await page.$eval('#photo-hint', (e) => e.classList.contains('hidden'));
if (!hintHidden) throw new Error('photo hint still visible after load');
console.log('PASS builder photo projected onto equirect composite');

// 10. Drag the TL corner inward on the PHOTO — crops the source quad
const before = await panoSum();
const overlay = await page.$('#photo-overlay');
const box = await overlay.boundingBox();
const handle = await page.evaluate(() => {
  const c = document.getElementById('photo-overlay');
  const ctx = c.getContext('2d');
  const img = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let y = 0; y < c.height; y += 2) {
    for (let x = 0; x < c.width; x += 2) {
      const i = (y * c.width + x) * 4;
      if (img[i] === 0x4c && img[i + 1] === 0xc3 && img[i + 2] === 0xff && img[i + 3] > 200) return { x, y };
    }
  }
  return null;
});
if (!handle) throw new Error('no corner handle found on photo overlay');
const scaleX = box.width / 1600;
const scaleY = box.height / 1000;
await page.mouse.move(box.x + handle.x * scaleX, box.y + handle.y * scaleY);
await page.mouse.down();
await page.mouse.move(box.x + handle.x * scaleX + 120, box.y + handle.y * scaleY + 80, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(300);
const after = await panoSum();
if (before === after) throw new Error('corner drag did not change the projected panorama');
// quad must have moved off the photo's TL corner in app terms: verify via canvas — the
// dimmed region near TL should now be visible (alpha-blended, different from bright draw)
console.log('PASS photo corner drag re-crops the projected wall');

// 10b. Drag a pink placement corner in the bottom (equirect) view
const beforePlace = await panoSum();
const panoOverlay = await page.$('#builder-overlay');
const pbox = await panoOverlay.boundingBox();
const pinkHandle = await page.evaluate(() => {
  const c = document.getElementById('builder-overlay');
  const ctx = c.getContext('2d');
  const img = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let y = 0; y < c.height; y += 2) {
    for (let x = 0; x < c.width; x += 2) {
      const i = (y * c.width + x) * 4;
      if (img[i] === 0xff && img[i + 1] === 0x5a && img[i + 2] === 0x8a && img[i + 3] > 200) return { x, y };
    }
  }
  return null;
});
if (!pinkHandle) throw new Error('no placement handle found on equirect overlay');
const psx = pbox.width / 2048;
const psy = pbox.height / 1024;
await page.mouse.move(pbox.x + pinkHandle.x * psx, pbox.y + pinkHandle.y * psy);
await page.mouse.down();
await page.mouse.move(pbox.x + pinkHandle.x * psx - 60, pbox.y + pinkHandle.y * psy - 40, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(300);
const afterPlace = await panoSum();
if (beforePlace === afterPlace) throw new Error('placement corner drag did not change the panorama');
console.log('PASS placement corner drag moves the wall on the sphere');

// 10c. Floor surface: select floor, load photo, verify bottom region is painted
await page.selectOption('#bw-wall', 'floor');
await page.setInputFiles('#bw-photo-file', { name: 'floor.jpg', mimeType: 'image/jpeg', buffer: artwork });
await page.waitForFunction(() => {
  const c = document.getElementById('builder-canvas');
  const d = c.getContext('2d').getImageData(c.width / 2, Math.floor(c.height * 0.93), 1, 1).data;
  // background gradient down there is dark blue-gray; artwork pixels differ
  return !(Math.abs(d[0] - d[2]) < 25 && d[2] > d[0]);
});
const distanceHidden = await page.$eval('#wrap-bw-distance', (e) => e.classList.contains('hidden'));
if (!distanceHidden) throw new Error('distance input should be hidden for floor');
console.log('PASS floor photo projected around the nadir');

// 11. Save & add as scene
await page.fill('#builder-name', 'Built pano');
await page.click('#builder-add-scene');
await page.waitForFunction(() => document.querySelectorAll('.scene-chip').length === 6);
await page.waitForSelector('#builder.hidden', { state: 'attached' });
const activeScene = await page.$eval('.scene-chip.active', (e) => e.textContent);
if (!activeScene.includes('Built pano')) throw new Error('built pano scene not active: ' + activeScene);
console.log('PASS built panorama saved and loaded as scene');

const fatal = errors.filter((e) => !/favicon|WebGL|GPU|swiftshader|Autoplay|play\(\)/i.test(e));
if (fatal.length) {
  console.log('ERRORS:\n' + fatal.join('\n'));
  process.exitCode = 1;
} else {
  console.log('ALL DASHBOARD/BUILDER TESTS PASSED');
}
await browser.close();
