// Headless test of the chroma key on hotspot media (run with:
// node scripts/hotspot_chromakey_test.mjs — dev server on :5199, needs ffmpeg
// on PATH to generate a short green-screen clip the test browser can decode).
// The media is a subject on a plain background, on a grey panorama: with the
// key on, the viewer has to show grey where the background was. The image's
// background is a dull blue and its subject white, which is as near to that
// blue as grey is: picking the blue must not take the subject with it.
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:5199';
const DEG = Math.PI / 180;
const WIDTH = 16; // degrees, of each hotspot area

const dir = mkdtempSync(join(tmpdir(), 'vr-key-'));
const clipPath = join(dir, 'clip.webm');
const made = spawnSync('ffmpeg', [
  '-hide_banner', '-nostdin', '-f', 'lavfi',
  '-i', 'color=c=0x00ff00:s=160x90:r=15,drawbox=x=50:y=25:w=60:h=40:color=red:t=fill',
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
page.on('console', (message) => {
  if (message.type() === 'error' && /shader|WebGLProgram/i.test(message.text())) errors.push(message.text());
});

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const savedHotspot = (id) => page.evaluate((hotspotId) =>
  JSON.parse(localStorage.getItem('vr-walkabout-draft')).scenes
    .flatMap((scene) => scene.hotspots || []).find((hotspot) => hotspot.id === hotspotId), id);
const isRed = ([r, g, b]) => r > 180 && g < 80 && b < 80;
const isWhite = (pixel) => pixel.slice(0, 3).every((value) => value > 200);
const isBlue = ([r, , b]) => b > 150 && r < 100;
const isGrey = (pixel) => pixel.slice(0, 3).every((value) => Math.abs(value - 128) < 25);

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    indexedDB.deleteDatabase('vr-walkabout');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#dashboard:not(.hidden)');

  // A grey panorama; the subject as an image (white on blue) and as a clip (red on green).
  const [room, subject] = (await page.evaluate(() => {
    const paint = (width, height, draw) => {
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      draw(canvas.getContext('2d'));
      return canvas.toDataURL('image/png').split(',')[1];
    };
    return [
      paint(64, 32, (ctx) => {
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, 64, 32);
      }),
      paint(160, 90, (ctx) => {
        ctx.fillStyle = '#3060c0';
        ctx.fillRect(0, 0, 160, 90);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(50, 25, 60, 40);
      }),
    ];
  })).map((text) => Buffer.from(text, 'base64'));
  const files = [
    { name: 'room.png', mimeType: 'image/png', buffer: room },
    { name: 'subject.png', mimeType: 'image/png', buffer: subject },
    { name: 'clip.webm', mimeType: 'video/webm', buffer: clip },
  ];
  for (const [index, file] of files.entries()) {
    await page.setInputFiles('#import-media-file', file);
    await page.waitForFunction((count) => document.querySelectorAll('.media-card').length === count, index + 1);
  }
  const refOf = (name) => page.$eval(`.media-name[title*="${name}"]`, (e) => /media:\S+/.exec(e.title)[0]);
  const image = { kind: 'image', src: await refOf('subject.png') };
  const video = { kind: 'video', src: await refOf('clip.webm') };
  const openRoom = '.media-card:has-text("room.png") button:has-text("Open panorama")';
  await page.click(openRoom);
  await page.waitForSelector('#editor-panel:not(.hidden)');

  // Three areas side by side in the starting view; `yaw` is the right edge.
  const yaws = { 'h-plain': 16, 'h-image': -8, 'h-video': -32 };
  const region = (id, media) => {
    const yaw = yaws[id];
    const points = [
      { yaw: yaw + WIDTH, pitch: 8 }, { yaw, pitch: 8 }, { yaw, pitch: -8 }, { yaw: yaw + WIDTH, pitch: -8 },
    ];
    return { id, type: 'info', label: id, yaw, pitch: 8, points, media };
  };
  const tour = await page.evaluate(() => JSON.parse(localStorage.getItem('vr-walkabout-draft')));
  tour.scenes[tour.scenes.length - 1].hotspots = [
    region('h-plain', image), region('h-image', image), region('h-video', video),
  ];
  await page.evaluate((json) => localStorage.setItem('vr-walkabout-draft', json), JSON.stringify(tour));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#dashboard:not(.hidden)');
  await page.click(openRoom);
  await page.click('#btn-next-stage');

  // The preview once it shows the subject, with the background removed or not.
  const previewShows = (removed) => page.waitForFunction((expectRemoved) => {
    const canvas = document.getElementById('hotspot-key-preview');
    if (!canvas.checkVisibility()) return false;
    const ctx = canvas.getContext('2d');
    const at = (x, y) => ctx.getImageData(Math.round(x * canvas.width), Math.round(y * canvas.height), 1, 1).data;
    return at(0.5, 0.5)[3] === 255 && at(0.1, 0.1)[3] === (expectRemoved ? 0 : 255);
  }, removed, { timeout: 8000 });
  const select = async (id) => {
    if (await page.isVisible('#hotspot-back')) await page.click('#hotspot-back');
    await page.click(`#hotspot-list button[data-hotspot-id="${id}"]`);
  };

  // 1. Editor: the switch stores the key and shows its settings; defaults are not stored
  await select('h-video');
  assert(await page.isHidden('[name="mediaKeyColor"]'), 'key settings shown while the key is off');
  await page.check('[name="mediaKey"]');
  assert(await page.isVisible('[name="mediaKeyColor"]'), 'key settings not shown');
  let saved = await savedHotspot('h-video');
  assert(
    saved.mediaKey === true && !('mediaKeyColor' in saved) && !('mediaKeyTolerance' in saved),
    'key not saved, or defaults saved with it: ' + JSON.stringify(saved)
  );
  await previewShows(true);
  console.log('PASS chroma key switch is stored, the preview removes the green of a video');

  // 2. Editor: a click on the preview picks the key colour, and the subject stays
  await select('h-image');
  await page.check('[name="mediaKey"]');
  await previewShows(false);
  await page.click('#hotspot-key-preview', { position: { x: 8, y: 6 } });
  saved = await savedHotspot('h-image');
  assert(saved.mediaKeyColor === '#3060c0', 'picked colour not saved: ' + JSON.stringify(saved));
  assert(await page.inputValue('[name="mediaKeyColor"]') === '#3060c0', 'picked colour not shown in the field');
  await previewShows(true);
  console.log('PASS clicking the preview picks the key colour');

  // 3. Viewer: the key colour shows the panorama, the subject stays
  await page.click('#btn-preview-3d');
  await page.waitForFunction((ids) => ids.every((id) => {
    const hotspot = document.querySelector(`#hotspot-root [data-hotspot-id="${id}"]`)?.components?.hotspot;
    const material = hotspot?.el.getObject3D('mesh')?.children[0].material;
    const playing = !hotspot?.mediaVideo || hotspot.mediaVideo.currentTime > 0.1;
    return !!material?.map && material.visible && playing;
  }), Object.keys(yaws), { timeout: 8000 });
  await page.waitForTimeout(300);
  // Colours on screen at the centre of an area and near its top-left corner.
  const seen = (id) => page.evaluate(([yaw, pitch, deg]) => {
    const scene = document.querySelector('a-scene');
    const gl = scene.renderer.getContext();
    scene.renderer.render(scene.object3D, scene.camera);
    return [[yaw, 0], [yaw + 6, pitch]].map(([y, p]) => {
      const point = new AFRAME.THREE.Vector3(
        -Math.cos(p * deg) * Math.sin(y * deg), Math.sin(p * deg), -Math.cos(p * deg) * Math.cos(y * deg)
      ).multiplyScalar(96).project(scene.camera);
      const pixel = new Uint8Array(4);
      gl.readPixels(
        Math.round((point.x + 1) / 2 * gl.drawingBufferWidth),
        Math.round((point.y + 1) / 2 * gl.drawingBufferHeight),
        1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel
      );
      return [...pixel];
    });
  }, [yaws[id] + WIDTH / 2, 6, DEG]);
  const [plainCentre, plainCorner] = await seen('h-plain');
  assert(isWhite(plainCentre) && isBlue(plainCorner), `media without a key is not shown whole: ${plainCentre} / ${plainCorner}`);
  for (const [id, isSubject] of [['h-image', isWhite], ['h-video', isRed]]) {
    const [centre, corner] = await seen(id);
    assert(isSubject(centre), `${id}: the subject is not shown: ${centre}`);
    assert(isGrey(corner), `${id}: the panorama does not show through the key colour: ${corner}`);
  }
  console.log('PASS the viewer keys an image and a video, and leaves unkeyed media whole');

  if (errors.length) throw new Error(errors.join('\n'));
  console.log('ALL CHROMA KEY TESTS PASSED');
} finally {
  await browser.close();
}
