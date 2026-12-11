// Headless test of hotspot triggers and actions, hotspot video sound, zoom,
// and the Create Panorama live view (run with:
// node scripts/hotspot_actions_test.mjs — dev server on :5199, needs ffmpeg
// on PATH to generate a short clip the test browser can decode).
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:5199';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAFElEQVR4nGP8z8DwnwEJMDGgAXQBAEcWAgF7i3lDAAAAAElFTkSuQmCC',
  'base64'
);

const dir = mkdtempSync(join(tmpdir(), 'vr-actions-'));
const clipPath = join(dir, 'clip.webm');
const made = spawnSync('ffmpeg', [
  '-hide_banner', '-nostdin', '-f', 'lavfi', '-i', 'testsrc=s=160x90:r=15',
  '-t', '1', '-c:v', 'libvpx', '-y', clipPath,
]);
if (made.status !== 0) throw new Error(`ffmpeg failed: ${String(made.stderr).slice(-400)}`);
const clip = readFileSync(clipPath);
rmSync(dir, { recursive: true, force: true });

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

const draft = () => page.evaluate(() => JSON.parse(localStorage.getItem('vr-walkabout-draft')));
const savedHotspot = async (id) =>
  (await draft()).scenes.flatMap((scene) => scene.hotspots || []).find((hotspot) => hotspot.id === id);
const fire = (id, type) =>
  page.evaluate(([hotspotId, eventType]) => {
    document.querySelector(`#hotspot-root [data-hotspot-id="${hotspotId}"]`)
      .dispatchEvent(new CustomEvent(eventType, { bubbles: true }));
  }, [id, type]);
const shown = (id) => page.evaluate(
  (hotspotId) => !!document.querySelector(`#hotspot-root [data-hotspot-id="${hotspotId}"]`),
  id
);
const waitShown = (id, visible) => page.waitForFunction(
  ([hotspotId, expected]) =>
    !!document.querySelector(`#hotspot-root [data-hotspot-id="${hotspotId}"]`) === expected,
  [id, visible],
  { timeout: 5000 }
);
const skyShows = (name) => page.evaluate(
  (text) => (document.getElementById('pano-sky').getAttribute('src') || '').includes(text),
  name
);
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    indexedDB.deleteDatabase('vr-walkabout');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#dashboard:not(.hidden)');

  // A panorama and a clip in the media library, and the panorama as a scene.
  await page.setInputFiles('#import-media-file', { name: 'room.png', mimeType: 'image/png', buffer: PNG });
  await page.waitForSelector('.media-card');
  await page.setInputFiles('#import-media-file', { name: 'clip.webm', mimeType: 'video/webm', buffer: clip });
  await page.waitForFunction(() => document.querySelectorAll('.media-card').length === 2);
  const clipRef = await page.$eval('.media-name[title*="clip.webm"]', (e) => /media:\S+/.exec(e.title)[0]);
  const openRoom = '.media-card:has-text("room.png") button:has-text("Open panorama")';
  await page.click(openRoom);
  await page.waitForSelector('#editor-panel:not(.hidden)');

  // Hotspots covering the stored forms of the new actions.
  const area = (yaw) => [
    { yaw: yaw + 12, pitch: 8 }, { yaw, pitch: 8 }, { yaw, pitch: -8 }, { yaw: yaw + 12, pitch: -8 },
  ];
  const video = { kind: 'video', src: clipRef };
  const region = (id, yaw, extra) => ({ id, type: 'info', label: id, yaw, pitch: 8, points: area(yaw), ...extra });
  const tour = await draft();
  const room = tour.scenes[tour.scenes.length - 1];
  room.hotspots = [
    region('h-video', -80, { media: video }),
    region('h-secret', -50, { hidden: true }),
    region('h-reveal', -20, { actions: { click: { do: 'show', hotspot: 'h-secret' } } }),
    region('h-vanish', 10, { actions: { click: { do: 'hide' } } }),
    region('h-hover', 40, { actions: { hover: { do: 'hide' } } }),
    region('h-player', 70, { media: video, mediaAutoplay: false, actions: { click: { do: 'toggleMedia' } } }),
    region('h-popup', 100, { media: video, actions: { end: { do: 'closePopup' } } }),
    region('h-sound', -6, { media: video, actions: { click: { do: 'none' } } }),
  ];
  await page.evaluate((json) => localStorage.setItem('vr-walkabout-draft', json), JSON.stringify(tour));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#dashboard:not(.hidden)');
  await page.click(openRoom);
  await page.click('#btn-next-stage');
  await page.waitForSelector('#hotspot-list button[data-hotspot-id="h-video"]');

  // 1. Editor: click actions are stored, the original two in the legacy fields
  await page.click('#hotspot-list button[data-hotspot-id="h-video"]');
  await page.selectOption('[name="click.do"]', 'link');
  await page.fill('[name="click.url"]', 'example.com');
  await page.press('[name="click.url"]', 'Tab');
  let saved = await savedHotspot('h-video');
  assert(
    saved.type === 'info' && saved.actions.click.do === 'link' && saved.actions.click.url === 'https://example.com',
    'link action not saved: ' + JSON.stringify(saved)
  );
  await page.selectOption('[name="click.do"]', 'nav');
  saved = await savedHotspot('h-video');
  assert(saved.type === 'nav' && saved.target && !saved.actions, 'nav not saved in legacy form: ' + JSON.stringify(saved));
  await page.selectOption('[name="click.do"]', 'none');
  saved = await savedHotspot('h-video');
  assert(saved.type === 'info' && !saved.target && saved.actions.click.do === 'none', 'none action not saved');
  console.log('PASS editor stores click actions');

  // 2. Viewer: show / hide / hover / play-pause / popup video end
  await page.click('#btn-preview-3d');
  await waitShown('h-reveal', true);
  assert(!(await shown('h-secret')), 'hidden hotspot is rendered');
  await fire('h-reveal', 'click');
  await waitShown('h-secret', true);
  await fire('h-vanish', 'click');
  await waitShown('h-vanish', false);
  await fire('h-hover', 'mouseenter');
  await waitShown('h-hover', false);
  console.log('PASS show and hide actions, click and hover triggers');

  const paused = () => page.evaluate(() =>
    document.querySelector('#hotspot-root [data-hotspot-id="h-player"]').components.hotspot.mediaVideo.paused);
  await page.waitForFunction(() =>
    !!document.querySelector('#hotspot-root [data-hotspot-id="h-player"]').components?.hotspot?.mediaVideo);
  assert(await paused(), 'video with autoplay off is playing');
  await fire('h-player', 'click');
  await page.waitForFunction(() =>
    !document.querySelector('#hotspot-root [data-hotspot-id="h-player"]').components.hotspot.mediaVideo.paused);
  await fire('h-player', 'click');
  assert(await paused(), 'second click did not pause the video');
  console.log('PASS play/pause action and autoplay switch');

  await fire('h-popup', 'click');
  await page.waitForSelector('#popup:not(.hidden) video');
  await page.waitForSelector('#popup.hidden', { state: 'attached', timeout: 8000 });
  console.log('PASS popup closes when its video ends');

  // 3. Smart sound: heard while the video is in view, in the viewer only
  const audible = (expected) => page.waitForFunction((want) => {
    const video = document.querySelector('#hotspot-root [data-hotspot-id="h-sound"]').components?.hotspot?.mediaVideo;
    return !!video && (want ? !video.muted && video.volume > 0.95 : video.muted);
  }, expected, { timeout: 5000 });
  const turnTo = (yaw) => page.evaluate((angle) => {
    document.getElementById('camera').components['look-controls'].yawObject.rotation.y = angle;
  }, yaw);
  await audible(true);
  await turnTo(Math.PI);
  await audible(false);
  await turnTo(0);
  await audible(true);
  await fire('h-popup', 'click');
  await audible(false);
  await page.waitForSelector('#popup.hidden', { state: 'attached', timeout: 8000 });
  await audible(true);
  console.log('PASS smart sound follows the view and gives way to a popup video');

  // 4. Zoom: wheel zooms in, dragging slows to match, the button resets
  const cameraZoom = () => page.evaluate(() => document.querySelector('a-scene').camera.zoom);
  const yaw = () => page.evaluate(() =>
    document.getElementById('camera').components['look-controls'].yawObject.rotation.y);
  await page.mouse.move(700, 450);
  await page.mouse.wheel(0, -300);
  await page.waitForFunction(() => document.querySelector('a-scene').camera.zoom > 1.4);
  const zoomed = await cameraZoom();
  const label = await page.textContent('#zoom-reset');
  assert(label === `${Math.round(zoomed * 100)}%`, 'zoom label not updated: ' + label);
  const yawBefore = await yaw();
  await page.mouse.down();
  await page.mouse.move(1000, 450, { steps: 10 });
  await page.mouse.up();
  const turned = Math.abs((await yaw()) - yawBefore);
  const expected = 300 * 0.002 / zoomed;
  assert(Math.abs(turned - expected) < expected * 0.15, `drag turned ${turned} rad, expected about ${expected}`);
  await page.click('#zoom-reset');
  assert((await cameraZoom()) === 1, 'zoom not reset');
  console.log('PASS wheel zoom, zoom-matched dragging and reset');

  // 5. Video end on the area: needs looping off, and only acts in the viewer
  await page.click('#btn-preview-3d');
  await audible(false);
  await page.selectOption('[name="end.do"]', 'nav');
  await page.selectOption('[name="end.target"]', 'lobby');
  const note = () => page.$eval('.action[data-trigger="end"] .hint', (e) => (e.classList.contains('hidden') ? '' : e.textContent));
  assert((await note()).includes('loops'), 'no warning for an end action on a looping video');
  await page.uncheck('[name="mediaLoop"]');
  assert((await note()) === '', 'warning still shown after looping was switched off');
  saved = await savedHotspot('h-video');
  assert(
    saved.mediaLoop === false && saved.actions.end.do === 'nav' && saved.actions.end.target === 'lobby',
    'end action not saved: ' + JSON.stringify(saved)
  );
  await page.waitForFunction(() =>
    document.querySelector('#hotspot-root [data-hotspot-id="h-video"]').components?.hotspot?.mediaVideo?.ended,
    null, { timeout: 8000 });
  await page.waitForTimeout(800);
  assert(!(await skyShows('lobby')), 'video end switched panorama while editing in 2D');
  await page.click('#btn-preview-3d');
  await page.waitForFunction(
    () => (document.getElementById('pano-sky').getAttribute('src') || '').includes('lobby'),
    null, { timeout: 8000 }
  );
  console.log('PASS area video end runs its action in the viewer only');

  // 6. Tours without the new fields behave as before
  await fire('h-lobby-art', 'click');
  await page.waitForSelector('#popup:not(.hidden) img');
  await page.click('#popup-close');
  await fire('h-lobby-hall', 'click');
  await page.waitForFunction(() => (document.getElementById('pano-sky').getAttribute('src') || '').includes('hall'));
  console.log('PASS legacy nav and info hotspots');

  // 7. Create Panorama live view: wall videos play with sound
  await page.click('#btn-dashboard');
  await page.click('#media-create-pano');
  await page.waitForSelector('#builder:not(.hidden)');
  await page.setInputFiles('#bw-photo-file', { name: 'clip.webm', mimeType: 'video/webm', buffer: clip });
  await page.waitForSelector('#bw-play:not(.hidden)');
  const wallVideo = () => page.evaluate(() => {
    const element = document.querySelector('body > video');
    return { playing: !element.paused, muted: element.muted };
  });
  assert(!(await wallVideo()).playing, 'wall video plays before Play is pressed');
  await page.click('#bw-play');
  await page.waitForFunction(() => {
    const element = document.querySelector('body > video');
    return !element.paused && !element.muted;
  });
  await page.click('#bw-sound');
  let wall = await wallVideo();
  assert(wall.playing && wall.muted, 'Sound off did not mute the playing video');
  await page.click('#bw-sound');
  await page.click('#bw-play');
  wall = await wallVideo();
  assert(!wall.playing && !wall.muted, 'Pause did not stop the video');
  console.log('PASS builder plays wall videos with sound');

  // 8. Builder zoom keeps the spot under the pointer, although the visible
  //    live view is off-centre in the canvas
  const pointer = { x: 1100, y: 300 };
  const spotAt = ({ x, y }) => page.evaluate(([px, py]) => {
    const scene = document.querySelector('a-scene');
    const rect = scene.canvas.getBoundingClientRect();
    const eye = scene.camera.getWorldPosition(new AFRAME.THREE.Vector3());
    return new AFRAME.THREE.Vector3(
      ((px - rect.left) / rect.width) * 2 - 1, 1 - ((py - rect.top) / rect.height) * 2, 0.5
    ).unproject(scene.camera).sub(eye).normalize().toArray();
  }, [x, y]);
  const screenOf = (direction) => page.evaluate((d) => {
    const scene = document.querySelector('a-scene');
    const rect = scene.canvas.getBoundingClientRect();
    const eye = scene.camera.getWorldPosition(new AFRAME.THREE.Vector3());
    const point = new AFRAME.THREE.Vector3(...d).multiplyScalar(50).add(eye).project(scene.camera);
    return { x: rect.left + (point.x + 1) / 2 * rect.width, y: rect.top + (1 - point.y) / 2 * rect.height };
  }, direction);
  await page.waitForSelector('#zoom-controls', { state: 'visible' });
  const spot = await spotAt(pointer);
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.wheel(0, -400);
  await page.waitForFunction(() => document.querySelector('a-scene').camera.zoom > 1.7);
  await page.waitForTimeout(300);
  const moved = await screenOf(spot);
  const drift = Math.hypot(moved.x - pointer.x, moved.y - pointer.y);
  assert(drift < 8, `the spot under the pointer drifted ${drift.toFixed(0)} px while zooming`);
  console.log(`PASS builder zoom is anchored on the pointer (drift ${drift.toFixed(1)} px)`);

  // 9. The editor can be minimized while a 360° video exports
  await page.evaluate(() => {
    window.statusLog = [];
    new MutationObserver(() => window.statusLog.push(document.getElementById('builder-status').textContent))
      .observe(document.getElementById('builder-status'), { childList: true, characterData: true, subtree: true });
  });
  const downloading = page.waitForEvent('download', { timeout: 60000 });
  await page.click('#builder-export');
  await page.click('#builder-minimize');
  assert(await page.isHidden('#builder-left'), 'editor still visible after Minimize');
  assert(await page.isVisible('#builder-mini'), 'no bar shown while minimized');
  await downloading;
  const statuses = await page.evaluate(() => window.statusLog);
  assert(statuses.some((text) => /Rendering 360° video… \d+%/.test(text)), 'no export progress in the bar: ' + statuses.join(' | '));
  await page.waitForFunction(() => !/Rendering/.test(document.getElementById('builder-status').textContent));
  await page.click('#builder-restore');
  assert(await page.isVisible('#builder-left'), 'editor not restored');
  console.log('PASS editor minimizes during an export and shows its progress');

  const fatal = errors.filter((e) => !/favicon|WebGL|GPU|swiftshader|Autoplay|play\(\)/i.test(e));
  if (fatal.length) {
    console.log('ERRORS:\n' + fatal.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('ALL HOTSPOT ACTION TESTS PASSED');
  }
} finally {
  await browser.close();
}
