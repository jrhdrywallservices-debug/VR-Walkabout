// Headless test of Edit panorama POV location in Create Panorama (run with:
// node scripts/panobuilder_pov_test.mjs — dev server on :5199). A front wall
// and a floor are placed, the POV is dragged across the room, and the corner
// handles are compared with where the room's corners are seen from there.
import { chromium } from 'playwright';

const W = 2048;
const H = 1024;
const DEG = Math.PI / 180;
const FOOT = 0.3048;
const EYE = 1.6;
const HALF_WIDTH = (13.1 * FOOT) / 2;
const WALL_TOP = 8.9 * FOOT - EYE;
const DISTANCE = 6.6 * FOOT;
const HALF_DEPTH = (8.9 * FOOT) / 2;
const PINK = [0xff, 0x5a, 0x8a];
const YELLOW = [0xff, 0xd1, 0x66];

const dirOf = (x, y) => {
  const yaw = (180 - (x / W) * 360) * DEG;
  const pitch = (90 - (y / H) * 180) * DEG;
  return [-Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), -Math.cos(pitch) * Math.cos(yaw)];
};
const canvasOf = ([x, y, z]) => [
  ((180 - Math.atan2(-x, -z) / DEG) / 360) * W,
  ((90 - Math.asin(y / Math.hypot(x, y, z)) / DEG) / 180) * H,
];
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5199', { waitUntil: 'networkidle' });
  await page.click('#media-create-pano');
  await page.waitForSelector('#builder:not(.hidden)');
  const artwork = new URL('../public/media/artwork.jpg', import.meta.url).pathname;
  for (const wall of ['front', 'floor']) {
    await page.selectOption('#bw-wall', wall);
    await page.setInputFiles('#bw-photo-file', artwork);
    await page.waitForSelector(`.wall-chip.active.has-photo:has-text("${wall === 'front' ? 'Front' : 'Floor'}")`);
  }
  const overlay = page.locator('#builder-overlay');
  await overlay.scrollIntoViewIfNeeded();
  const box = await overlay.boundingBox();

  // Centres of the handles drawn in a colour, in canvas pixels.
  const handles = async (color) => {
    // The editor redraws in an animation frame; ours run after it.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    return page.evaluate(([r, g, b]) => {
      const canvas = document.getElementById('builder-overlay');
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      const found = [];
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          const offset = (y * canvas.width + x) * 4;
          if (pixels[offset] !== r || pixels[offset + 1] !== g || pixels[offset + 2] !== b) continue;
          let handle = found.find((item) => Math.hypot(item.seedX - x, item.seedY - y) < 30);
          if (!handle) found.push(handle = { seedX: x, seedY: y, sumX: 0, sumY: 0, count: 0 });
          handle.sumX += x;
          handle.sumY += y;
          handle.count++;
        }
      }
      return found.map((item) => [item.sumX / item.count, item.sumY / item.count]);
    }, color);
  };
  const panoSum = () => page.evaluate(() => {
    const canvas = document.getElementById('builder-canvas');
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    for (let i = 0; i < pixels.length; i += 400) sum += pixels[i];
    return sum;
  });
  // Drags between canvas positions; returns where the pointer really was.
  const drag = async (from, to) => {
    const screen = ([x, y]) => [Math.round(box.x + (x / W) * box.width), Math.round(box.y + (y / H) * box.height)];
    const canvas = ([x, y]) => [((x - box.x) / box.width) * W, ((y - box.y) / box.height) * H];
    const [start, end] = [screen(from), screen(to)];
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...end, { steps: 5 });
    await page.mouse.up();
    return [canvas(start), canvas(end)];
  };
  // How far a drag of a floor point moves the POV: [dx, dz].
  const povMove = ([from, to]) => {
    const grab = dirOf(...from).map((value, _, dir) => (value * -EYE) / dir[1]);
    const dir = dirOf(...to);
    const t = grab[1] / dir[1];
    return [grab[0] - dir[0] * t, grab[2] - dir[2] * t];
  };

  // The room, relative to the POV. The floor's front-left corner is welded
  // to the foot of the wall first, to see that it stays there.
  const wallFootLeft = [-HALF_WIDTH, -EYE, -DISTANCE];
  await drag(canvasOf([-HALF_WIDTH, -EYE, -HALF_DEPTH]), canvasOf(wallFootLeft));
  const room = [
    [-HALF_WIDTH, WALL_TOP, -DISTANCE], [HALF_WIDTH, WALL_TOP, -DISTANCE],
    [HALF_WIDTH, -EYE, -DISTANCE], wallFootLeft,
    wallFootLeft, [HALF_WIDTH, -EYE, -HALF_DEPTH],
    [HALF_WIDTH, -EYE, HALF_DEPTH], [-HALF_WIDTH, -EYE, HALF_DEPTH],
  ];
  const seenFrom = async ([dx, dz], label) => {
    const shown = await handles(YELLOW);
    assert(shown.length === 7, `${label}: expected 7 handles (two welded), got ${shown.length}`);
    for (const [x, y, z] of room) {
      const [ex, ey] = canvasOf([x - dx, y, z - dz]);
      const near = shown.some(([sx, sy]) => Math.hypot(sx - ex, sy - ey) < 3);
      assert(near, `${label}: no handle at ${ex.toFixed(0)}, ${ey.toFixed(0)}: ${JSON.stringify(shown.map((p) => p.map(Math.round)))}`);
    }
  };

  // 1. The mode selects every corner
  assert((await handles(PINK)).length === 4, 'expected the four handles of the selected surface');
  const before = await panoSum();
  await page.click('#bw-pov');
  assert(await page.getAttribute('#bw-pov', 'aria-pressed') === 'true', 'POV mode is not on');
  assert((await handles(PINK)).length === 0, 'single-surface handles still shown');
  await seenFrom([0, 0], 'POV mode');
  console.log('PASS POV mode selects the corners of every surface');

  // 2. Dragging the floor towards you walks the POV forward
  const floorAt = (pitch) => [W / 2, ((90 + pitch) / 180) * H];
  const first = povMove(await drag(floorAt(45), floorAt(60)));
  assert(first[1] < -0.5 && first[1] > -0.9, `unexpected test move ${first}`);
  await seenFrom(first, 'after a move');
  assert(await panoSum() !== before, 'the panorama was not redrawn');
  console.log(`PASS dragging the floor moves the POV ${(-first[1] / FOOT).toFixed(1)} ft forward, corners follow`);

  // 3. The POV stops a foot from the wall, and can still move along it
  const second = povMove(await drag(floorAt(20), floorAt(80)));
  const total = [first[0] + second[0], Math.max(first[1] + second[1], -(DISTANCE - FOOT))];
  assert(first[1] + second[1] < total[1], 'the test move does not reach the wall');
  await seenFrom(total, 'at the wall');
  console.log('PASS the POV stops a foot from the wall');

  // 4. Leaving the mode gives the single-surface handles back, where the move left them
  await page.click('#bw-pov');
  assert((await handles(YELLOW)).length === 0, 'corners still selected after leaving POV mode');
  const floor = await handles(PINK);
  assert(floor.length === 4, 'expected the four floor handles again');
  for (const [x, y, z] of room.slice(4)) {
    const [ex, ey] = canvasOf([x - total[0], y, z - total[1]]);
    assert(floor.some(([sx, sy]) => Math.hypot(sx - ex, sy - ey) < 3), 'floor corners did not keep the moved POV');
  }
  console.log('PASS leaving POV mode keeps the new placement');

  if (errors.length) throw new Error(errors.join('\n'));
  console.log('ALL POV LOCATION TESTS PASSED');
} finally {
  await browser.close();
}
