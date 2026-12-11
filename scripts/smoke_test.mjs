// Headless smoke test for the VR Walkabout app (run with: node scripts/smoke_test.mjs)
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://localhost:5199';
const errors = [];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push('console: ' + m.text());
});

await page.goto(BASE, { waitUntil: 'networkidle' });

// 1. Scene loads, sky gets the lobby panorama
await page.waitForFunction(() => {
  const sky = document.getElementById('pano-sky');
  return sky && (sky.getAttribute('src') || '').includes('lobby');
}, { timeout: 15000 });
console.log('PASS scene loaded with lobby panorama');

// 2. Scene list built with 4 chips, lobby active
const chips = await page.$$eval('.scene-chip', (els) => els.map((e) => e.textContent));
if (chips.length !== 4) throw new Error('expected 4 scene chips, got ' + chips.length);
const activeChip = await page.$eval('.scene-chip.active', (e) => e.dataset.sceneId);
if (activeChip !== 'lobby') throw new Error('expected lobby active, got ' + activeChip);
console.log('PASS scene list:', chips.join(', '));

// 3. Hotspots spawned for lobby (3 in config)
const hotspotCount = await page.evaluate(() => document.getElementById('hotspot-root').children.length);
if (hotspotCount !== 3) throw new Error('expected 3 hotspots, got ' + hotspotCount);
console.log('PASS 3 hotspots rendered');

// 4. Navigate via scene list chip to hall
await page.click('.scene-chip[data-scene-id="hall"]');
await page.waitForFunction(() => {
  const sky = document.getElementById('pano-sky');
  return (sky.getAttribute('src') || '').includes('hall');
}, { timeout: 10000 });
console.log('PASS navigation to hall via scene list');

// 5. Open info popup programmatically through the hotspot click path
await page.evaluate(() => {
  const els = document.querySelectorAll('#hotspot-root [data-hotspot-id]');
  for (const el of els) {
    if (el.dataset.hotspotId === 'h-hall-clip') el.dispatchEvent(new CustomEvent('click', { bubbles: true }));
  }
});
await page.waitForSelector('#popup:not(.hidden)', { timeout: 5000 });
const popupTitle = await page.$eval('#popup-title', (e) => e.textContent);
const hasVideo = await page.$('#popup-media video');
if (!hasVideo) throw new Error('expected video element in popup');
console.log('PASS info popup with video opened:', popupTitle);
await page.click('#popup-close');

// 6. Navigate via nav hotspot to lobby
await page.evaluate(() => {
  document.querySelector('#hotspot-root [data-hotspot-id="h-hall-lobby"]')
    .dispatchEvent(new CustomEvent('click', { bubbles: true }));
});
await page.waitForFunction(() => {
  const sky = document.getElementById('pano-sky');
  return (sky.getAttribute('src') || '').includes('lobby');
}, { timeout: 10000 });
console.log('PASS nav hotspot navigation back to lobby');

// 7. Video panorama scene
await page.click('.scene-chip[data-scene-id="skyroom"]');
await page.waitForFunction(() => {
  const vs = document.getElementById('pano-video');
  return vs.getAttribute('visible') !== 'false' && vs.object3D.visible;
}, { timeout: 10000 });
const videoSrcOk = await page.evaluate(() => {
  const v = document.getElementById('pano-video-src');
  return !!v && v.src.includes('skyroom.mp4');
});
if (!videoSrcOk) throw new Error('videosphere video element missing/incorrect');
console.log('PASS 360 video panorama active');

// 8. Editor mode: toggle, simulate pano click placing a hotspot
await page.click('.scene-chip[data-scene-id="lobby"]');
await page.waitForFunction(() => (document.getElementById('pano-sky').getAttribute('src') || '').includes('lobby'));
await page.click('#btn-editor');
await page.waitForSelector('#editor-panel:not(.hidden)');
const before = await page.evaluate(() => document.getElementById('hotspot-root').children.length);
await page.evaluate(() => {
  const sky = document.getElementById('pano-sky');
  sky.dispatchEvent(new CustomEvent('click', {
    detail: { intersection: { point: { x: 20, y: 5, z: -40 } } },
  }));
});
await page.waitForFunction(
  (n) => document.getElementById('hotspot-root').children.length === n + 1,
  before,
  { timeout: 5000 }
);
console.log('PASS editor placed a new hotspot');

// Edit it to info type and save
await page.waitForSelector('#hotspot-form:not(.hidden)');
await page.selectOption('#hotspot-form [name=type]', 'info');
await page.fill('#hotspot-form [name=label]', 'Test info');
await page.fill('#hotspot-form [name=text]', 'Hello');
await page.click('#hotspot-form button[type=submit]');
const draft = await page.evaluate(() => JSON.parse(localStorage.getItem('vr-walkabout-draft')));
const added = draft.scenes.find((s) => s.id === 'lobby').hotspots.find((h) => h.label === 'Test info');
if (!added || added.type !== 'info' || added.text !== 'Hello') throw new Error('draft not saved correctly');
console.log('PASS hotspot edit saved to draft');

// Delete it again and verify
await page.click('#btn-delete');
const draft2 = await page.evaluate(() => JSON.parse(localStorage.getItem('vr-walkabout-draft')));
if (draft2.scenes.find((s) => s.id === 'lobby').hotspots.some((h) => h.label === 'Test info')) {
  throw new Error('hotspot not deleted');
}
console.log('PASS hotspot deleted');

const fatal = errors.filter((e) => !/favicon|WebGL|GPU|swiftshader|Autoplay|play\(\)/i.test(e));
if (fatal.length) {
  console.log('ERRORS:\n' + fatal.join('\n'));
  process.exitCode = 1;
} else {
  console.log('ALL SMOKE TESTS PASSED');
}
await browser.close();
