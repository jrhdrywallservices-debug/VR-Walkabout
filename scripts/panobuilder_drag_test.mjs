import { chromium } from 'playwright';

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));

try {
  await page.goto(process.env.BASE_URL || 'http://localhost:5199', { waitUntil: 'networkidle' });
  await page.click('#media-create-pano');
  await page.waitForSelector('#builder:not(.hidden)');
  await page.setInputFiles('#bw-photo-file', new URL('../public/media/artwork.jpg', import.meta.url).pathname);
  await page.waitForFunction(() => document.getElementById('photo-hint').classList.contains('hidden'));
  const overlay = page.locator('#builder-overlay');
  await overlay.scrollIntoViewIfNeeded();
  const box = await overlay.boundingBox();
  const scaleX = box.width / 2048;
  const scaleY = box.height / 1024;
  const handles = () => page.evaluate(() => {
    const canvas = document.getElementById('builder-overlay');
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const points = [];
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const offset = (y * canvas.width + x) * 4;
        if (pixels[offset] !== 0xff || pixels[offset + 1] !== 0x5a || pixels[offset + 2] !== 0x8a) continue;
        if (!points.some((point) => Math.hypot(point.x - x, point.y - y) < 30)) points.push({ x, y });
      }
    }
    return points;
  });
  const before = await handles();
  if (before.length !== 4) throw new Error('expected four placement handles');
  const center = before.reduce((sum, point) => ({ x: sum.x + point.x / 4, y: sum.y + point.y / 4 }), { x: 0, y: 0 });
  await page.mouse.move(box.x + center.x * scaleX, box.y + center.y * scaleY);
  await page.mouse.down();
  await page.mouse.move(box.x + center.x * scaleX + 30, box.y + center.y * scaleY + 15, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const after = await handles();
  if (after.length !== 4 || before.some((point, index) => {
    const moved = after[index];
    return Math.abs((moved.x - point.x) * scaleX - 30) > 2 || Math.abs((moved.y - point.y) * scaleY - 15) > 2;
  })) throw new Error('dragging the placement interior did not move all four corners together');
  console.log('PASS placement interior drag moves all four corners together');

  await page.mouse.move(box.x + after[0].x * scaleX, box.y + after[0].y * scaleY);
  await page.mouse.down();
  await page.mouse.move(box.x + after[0].x * scaleX - 20, box.y + after[0].y * scaleY - 10, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const afterCorner = await handles();
  const unchanged = after.filter((point) => afterCorner.some((other) => Math.hypot(point.x - other.x, point.y - other.y) < 4));
  if (afterCorner.length !== 4 || unchanged.length !== 3) throw new Error('corner drag did not move exactly one handle');
  console.log('PASS placement corner remains independently draggable');

  for (const [wall, x, y, dx, dy] of [
    ['back', 40, 512, 15, 0],
    ['floor', 1024, 950, 15, 8],
    ['ceiling', 1024, 74, 15, -8],
  ]) {
    await page.selectOption('#bw-wall', wall);
    await overlay.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const currentBox = await overlay.boundingBox();
    const wallBefore = await handles();
    if (wallBefore.length !== 4) throw new Error(`${wall}: expected four placement handles`);
    await page.mouse.move(currentBox.x + x * scaleX, currentBox.y + y * scaleY);
    if (await overlay.evaluate((element) => element.style.cursor) !== 'grab') throw new Error(`${wall}: surface is not draggable at the expected point`);
    await page.mouse.down();
    await page.mouse.move(currentBox.x + x * scaleX + dx, currentBox.y + y * scaleY + dy, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    const wallAfter = await handles();
    if (wallAfter.length !== 4 || wallBefore.some((point) => !wallAfter.some((moved) => {
      const distanceX = ((moved.x - point.x) * scaleX - dx + currentBox.width * 1.5) % currentBox.width - currentBox.width / 2;
      return Math.abs(distanceX) < 2 && Math.abs((moved.y - point.y) * scaleY - dy) < 2;
    }))) throw new Error(`${wall}: surface drag did not move all four handles together`);
    console.log(`PASS ${wall} surface drag moves all four corners together`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
} finally {
  await browser.close();
}