// Editor preview of chroma-keyed hotspot media: one frame of the image or
// video with the key applied. A click on it picks the key colour.

import { keyPixels } from './chromakey.js';

const MAX_SIZE = 320;
const PICK_RADIUS = 2; // pixels averaged around a click, to even out video noise
let frame = null; // { src, pixels } of the media last loaded, before keying
let shown = null; // the unkeyed pixels of what the preview shows
let requests = 0;

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

function loadVideoFrame(src) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.onerror = reject;
    // A little way in: the very first frame is often black.
    video.onloadeddata = () => {
      video.currentTime = Math.min(1, (video.duration || 0) / 2);
    };
    video.onseeked = () => resolve(video);
    video.src = src;
  });
}

async function loadFrame(kind, src) {
  if (frame?.src === src) return frame.pixels;
  const source = await (kind === 'video' ? loadVideoFrame(src) : loadImage(src));
  const width = source.videoWidth || source.naturalWidth;
  const height = source.videoHeight || source.naturalHeight;
  const scale = Math.min(1, MAX_SIZE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  frame = { src, pixels: ctx.getImageData(0, 0, canvas.width, canvas.height) };
  return frame.pixels;
}

// Draws the media with the key applied. The canvas is hidden if the media
// cannot be read (it failed to load, or is on a server that does not allow it).
export async function drawKeyPreview(canvas, kind, src, key) {
  const request = ++requests;
  let pixels = null;
  try {
    pixels = await loadFrame(kind, src);
  } catch {
    pixels = null;
  }
  if (request !== requests) return;
  shown = pixels;
  canvas.classList.toggle('hidden', !pixels);
  if (!pixels) return;
  const keyed = new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height);
  keyPixels(keyed, key);
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  canvas.getContext('2d').putImageData(keyed, 0, 0);
}

// The media's own colour under a click on the preview, as #rrggbb.
export function keyColorAt(canvas, event) {
  if (!shown) return null;
  const { data, width, height } = shown;
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor(((event.clientX - rect.left) / rect.width) * width);
  const y = Math.floor(((event.clientY - rect.top) / rect.height) * height);
  const sum = [0, 0, 0];
  let count = 0;
  for (let py = Math.max(0, y - PICK_RADIUS); py <= Math.min(height - 1, y + PICK_RADIUS); py++) {
    for (let px = Math.max(0, x - PICK_RADIUS); px <= Math.min(width - 1, x + PICK_RADIUS); px++) {
      const at = (py * width + px) * 4;
      for (let channel = 0; channel < 3; channel++) sum[channel] += data[at + channel];
      count++;
    }
  }
  if (!count) return null;
  return `#${sum.map((value) => Math.round(value / count).toString(16).padStart(2, '0')).join('')}`;
}
