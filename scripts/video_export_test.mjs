// Headless test of the 360° video export: every source frame must reach the
// output exactly once, in order, with the source audio in sync.
// Run with: node scripts/video_export_test.mjs — dev server on :5199, needs
// ffmpeg/ffprobe on PATH to generate the source clip and inspect the result.
import { chromium } from 'playwright';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:5199';
const FPS = 30;
const SECONDS = 2;
const FRAMES = FPS * SECONDS;
const TONE_START = 0.5;

const dir = mkdtempSync(join(tmpdir(), 'vr-export-'));
const sourcePath = join(dir, 'source.mp4');

const ffmpeg = (args) => {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', ...args], { maxBuffer: 1 << 28 });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr.toString().slice(-600)}`);
  return result;
};
const meanVolume = (path) =>
  Number(/mean_volume: (-?[\d.]+) dB/.exec(
    ffmpeg(['-i', path, '-af', 'volumedetect', '-vn', '-f', 'null', '-']).stderr.toString()
  )[1]);

try {
  // Source: a white bar that advances 6 px per frame, and a 440 Hz tone that
  // is only audible for one second starting at TONE_START.
  ffmpeg([
    '-f', 'lavfi', '-i', `color=black:s=640x360:r=${FPS},format=gray,geq=lum='255*between(X,40+N*6,45+N*6)'`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-af', `volume=0:enable='lt(t,${TONE_START})+gt(t,${TONE_START + 1})'`,
    '-t', String(SECONDS), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-y', sourcePath,
  ]);

  for (const mode of ['decoded frames', 'seek fallback']) {
    const outputPath = join(dir, `export-${mode.replace(' ', '-')}.mp4`);
    const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    if (mode === 'seek fallback') {
      // Sources the browser can play but WebCodecs cannot decode are read by seeking the element.
      await page.addInitScript(() => {
        VideoDecoder.isConfigSupported = async (config) => ({ supported: false, config });
      });
    }
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.click('#media-create-pano');
    await page.waitForSelector('#builder:not(.hidden)');
    await page.setInputFiles('#bw-photo-file', sourcePath);
    await page.waitForSelector('#bw-video-areas:not(.hidden)');
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 180_000 }),
      page.click('#builder-export'),
    ]);
    await download.saveAs(outputPath);
    if (!download.suggestedFilename().endsWith('.mp4')) throw new Error('export is not an .mp4');
    await browser.close();
    if (errors.length) throw new Error(`page errors:\n${errors.join('\n')}`);

    const probe = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', outputPath,
    ]).toString());
    const video = probe.streams.find((s) => s.codec_type === 'video');
    const audio = probe.streams.find((s) => s.codec_type === 'audio');
    if (video?.codec_name !== 'h264') throw new Error(`video codec is ${video?.codec_name}`);
    if (Number(video.nb_read_frames) !== FRAMES) {
      throw new Error(`expected ${FRAMES} video frames, got ${video.nb_read_frames}`);
    }
    if (video.avg_frame_rate !== `${FPS}/1`) throw new Error(`frame rate is ${video.avg_frame_rate}`);
    console.log(`PASS [${mode}] ${video.nb_read_frames} H.264 frames at ${video.avg_frame_rate} fps, ${video.width}x${video.height}`);

    // The bar must move right on every single output frame: no drops, no repeats.
    const width = Number(video.width);
    const row = ffmpeg([
      '-i', outputPath, '-vf', `format=gray,crop=${width}:1:0:${Number(video.height) / 2}`,
      '-f', 'rawvideo', '-',
    ]).stdout;
    const positions = [];
    for (let frame = 0; frame < FRAMES; frame++) {
      let sum = 0;
      let weight = 0;
      for (let x = 0; x < width; x++) {
        const value = row[frame * width + x];
        if (value < 128) continue;
        sum += x * value;
        weight += value;
      }
      if (!weight) throw new Error(`frame ${frame} shows no source content`);
      positions.push(sum / weight);
    }
    const stuck = positions.findIndex((x, i) => i > 0 && x <= positions[i - 1]);
    if (stuck >= 0) {
      throw new Error(`frame ${stuck} does not advance (${positions[stuck - 1]} -> ${positions[stuck]})`);
    }
    console.log(`PASS [${mode}] every output frame shows the next source frame`);

    if (!audio) throw new Error('export has no audio stream');
    const drift = Math.abs(meanVolume(outputPath) - meanVolume(sourcePath));
    if (drift > 1.5) throw new Error(`audio level differs from the source by ${drift.toFixed(1)} dB`);
    const onset = Number(/silence_end: ([\d.]+)/.exec(
      ffmpeg(['-i', outputPath, '-af', 'silencedetect=noise=-50dB:d=0.2', '-vn', '-f', 'null', '-']).stderr.toString()
    )?.[1]);
    if (!(Math.abs(onset - TONE_START) < 0.05)) throw new Error(`audio starts at ${onset}s, expected ${TONE_START}s`);
    console.log(`PASS [${mode}] ${audio.codec_name} audio at source level, tone onset ${onset.toFixed(3)}s`);

    const duration = Number(probe.format.duration);
    if (Math.abs(duration - SECONDS) > 0.1) throw new Error(`duration is ${duration}s`);
  }
  console.log('ALL VIDEO EXPORT TESTS PASSED');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
