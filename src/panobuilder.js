// Create Panorama From Photos.
// Left side (edit): the source photo with 4 draggable corner handles that
// isolate the wall inside the photo (perspective crop), plus the composite
// equirectangular preview below. Right side: the live A-Frame view — the sky
// is textured straight from the composite canvas.
//
// Pick a wall and enter its real dimensions + distance; the isolated photo
// quad is perspective-rectified (square→quad homography) and projected onto
// that wall rectangle on the panorama sphere via a subdivided triangle grid.

import { CAMERA_HEIGHT } from './util.js';
import { state } from './state.js';
import * as media from './media.js';
import { toast } from './ui.js';
import { loadScene } from './scene.js';
import { useAsScene } from './dashboard.js';

const W = 2048; // equirect composite size
const H = 1024;
const PW = 1600; // photo editor canvas size
const PH = 1000;
const SUBDIV = 20;
const DEG = Math.PI / 180;

const WALL_ORDER = ['back', 'left', 'right', 'front'];
const WALL_NAMES = { front: 'Front', right: 'Right', back: 'Back', left: 'Left' };
const HANDLE_COLOR = '#4cc3ff';

// layer per wall:
// { img, name, width, height, distance, quad: [{x,y} x4 photo px: TL,TR,BR,BL] }
let layers = {};
let selectedWall = 'front';
let active = false;
let panoCtx;
let gratCtx;
let photoCtx;
let photoOverlayCtx;
let liveTexture = null;
let savedMap = null;
let dragging = null;
let rafPending = false;

const el = (id) => document.getElementById(id);
const panoCanvas = () => el('builder-canvas');

/* ---------------- Math ---------------- */

function dirToXY(d) {
  const len = Math.hypot(d[0], d[1], d[2]) || 1;
  const yaw = Math.atan2(-d[0], -d[2]) / DEG;
  const pitch = Math.asin(Math.max(-1, Math.min(1, d[1] / len))) / DEG;
  return [((180 - yaw) / 360) * W, ((90 - pitch) / 180) * H];
}

// Wall rectangle corners in 3D (TL, TR, BR, BL as seen from inside the room).
function wallRect3D(wall, width, height, distance) {
  const hw = width / 2;
  return {
    front: [[-hw, height, -distance], [hw, height, -distance], [hw, 0, -distance], [-hw, 0, -distance]],
    right: [[distance, height, -hw], [distance, height, hw], [distance, 0, hw], [distance, 0, -hw]],
    back: [[hw, height, distance], [-hw, height, distance], [-hw, 0, distance], [hw, 0, distance]],
    left: [[-distance, height, hw], [-distance, height, -hw], [-distance, 0, -hw], [-distance, 0, hw]],
  }[wall];
}

// Heckbert square→quad perspective mapping: (u,v) in [0,1]² → photo px.
function squareToQuad([p0, p1, p2, p3]) {
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  let a, b, c, d, e, f, g, h;
  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) {
    a = p1.x - p0.x; b = p2.x - p1.x; c = p0.x;
    d = p1.y - p0.y; e = p2.y - p1.y; f = p0.y;
    g = 0; h = 0;
  } else {
    const dx1 = p1.x - p2.x;
    const dx2 = p3.x - p2.x;
    const dy1 = p1.y - p2.y;
    const dy2 = p3.y - p2.y;
    const den = dx1 * dy2 - dy1 * dx2 || 1e-9;
    g = (sx * dy2 - sy * dx2) / den;
    h = (dx1 * sy - dy1 * sx) / den;
    a = p1.x - p0.x + g * p1.x;
    b = p3.x - p0.x + h * p3.x;
    c = p0.x;
    d = p1.y - p0.y + g * p1.y;
    e = p3.y - p0.y + h * p3.y;
    f = p0.y;
  }
  return (u, v) => {
    const w = g * u + h * v + 1;
    return [(a * u + b * v + c) / w, (d * u + e * v + f) / w];
  };
}

/* ------------- Warp rendering ------------- */

// Affine-map triangle t0,t1,t2 (photo px) onto p0,p1,p2 (canvas px).
function texTri(ctx, img, p0, p1, p2, t0, t1, t2) {
  const [x0, y0] = p0;
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  const [u0, v0] = t0;
  const [u1, v1] = t1;
  const [u2, v2] = t2;

  const delta = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
  if (!delta) return;

  const a = ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) / delta;
  const c = ((x2 - x0) * (u1 - u0) - (x1 - x0) * (u2 - u0)) / delta;
  const e = x0 - a * u0 - c * v0;
  const b = ((y1 - y0) * (v2 - v0) - (y2 - y0) * (v1 - v0)) / delta;
  const d = ((y2 - y0) * (u1 - u0) - (y1 - y0) * (u2 - u0)) / delta;
  const f = y0 - b * u0 - d * v0;

  // Slightly inflated clip hides hairline seams between triangles.
  const cx = (x0 + x1 + x2) / 3;
  const cy = (y0 + y1 + y2) / 3;
  const grow = (x, y) => [cx + (x - cx) * 1.03, cy + (y - cy) * 1.03];

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(...grow(x0, y0));
  ctx.lineTo(...grow(x1, y1));
  ctx.lineTo(...grow(x2, y2));
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

// Equirect canvas positions over the wall rectangle, seam-unwrapped.
function wallGrid(wall, width, height, distance) {
  const [tl, tr, br, bl] = wallRect3D(wall, width, height, distance);
  const pts = [];
  for (let j = 0; j <= SUBDIV; j++) {
    const v = j / SUBDIV;
    const row = [];
    for (let i = 0; i <= SUBDIV; i++) {
      const u = i / SUBDIV;
      // Linear interpolation is exact on a flat rectangle.
      const top = [tl[0] + (tr[0] - tl[0]) * u, tl[1] + (tr[1] - tl[1]) * u, tl[2] + (tr[2] - tl[2]) * u];
      const bot = [bl[0] + (br[0] - bl[0]) * u, bl[1] + (br[1] - bl[1]) * u, bl[2] + (br[2] - bl[2]) * u];
      const p = [top[0] + (bot[0] - top[0]) * v, top[1] + (bot[1] - top[1]) * v, top[2] + (bot[2] - top[2]) * v];
      let [x, y] = dirToXY([p[0], p[1] - CAMERA_HEIGHT, p[2]]);
      const ref = i > 0 ? row[i - 1][0] : j > 0 ? pts[j - 1][0][0] : x;
      x -= Math.round((x - ref) / W) * W;
      row.push([x, y]);
    }
    pts.push(row);
  }
  return pts;
}

function drawLayer(ctx, wall, layer) {
  const pts = wallGrid(wall, layer.width, layer.height, layer.distance);
  const mapUV = squareToQuad(layer.quad);
  const img = layer.img;

  let minX = Infinity;
  let maxX = -Infinity;
  for (const row of pts) {
    for (const [x] of row) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
  }

  for (const off of [-W, 0, W]) {
    if (maxX + off < 0 || minX + off > W) continue;
    for (let j = 0; j < SUBDIV; j++) {
      for (let i = 0; i < SUBDIV; i++) {
        const p00 = [pts[j][i][0] + off, pts[j][i][1]];
        const p10 = [pts[j][i + 1][0] + off, pts[j][i + 1][1]];
        const p01 = [pts[j + 1][i][0] + off, pts[j + 1][i][1]];
        const p11 = [pts[j + 1][i + 1][0] + off, pts[j + 1][i + 1][1]];
        const t00 = mapUV(i / SUBDIV, j / SUBDIV);
        const t10 = mapUV((i + 1) / SUBDIV, j / SUBDIV);
        const t01 = mapUV(i / SUBDIV, (j + 1) / SUBDIV);
        const t11 = mapUV((i + 1) / SUBDIV, (j + 1) / SUBDIV);
        texTri(ctx, img, p00, p10, p11, t00, t10, t11);
        texTri(ctx, img, p00, p11, p01, t00, t11, t01);
      }
    }
  }
}

function renderPano() {
  const ctx = panoCtx;
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#2a3242');
  grad.addColorStop(0.5, '#3c4557');
  grad.addColorStop(0.52, '#2e3340');
  grad.addColorStop(1, '#1c2029');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  for (const wall of WALL_ORDER) {
    const layer = layers[wall];
    if (layer?.img) drawLayer(ctx, wall, layer);
  }
  if (liveTexture) liveTexture.needsUpdate = true;
}

// Graticule + selected wall outline on the equirect preview.
function renderGraticule() {
  const ctx = gratCtx;
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 1;
  ctx.font = '26px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  for (let yaw = -180; yaw <= 180; yaw += 30) {
    const x = ((180 - yaw) / 360) * W;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let pitch = -60; pitch <= 60; pitch += 30) {
    const y = ((90 - pitch) / 180) * H;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.3)';
  ctx.beginPath();
  ctx.moveTo(0, H / 2);
  ctx.lineTo(W, H / 2);
  ctx.stroke();
  for (const [yaw, name] of [[0, 'FRONT'], [-90, 'RIGHT'], [180, 'BACK'], [-180, 'BACK'], [90, 'LEFT']]) {
    const x = ((180 - yaw) / 360) * W;
    ctx.fillText(name, Math.min(Math.max(x + 8, 8), W - 100), 34);
  }

  const layer = layers[selectedWall];
  if (!layer) return;
  const pts = wallGrid(selectedWall, layer.width, layer.height, layer.distance);
  ctx.strokeStyle = HANDLE_COLOR;
  ctx.lineWidth = 3;
  for (const off of [-W, 0, W]) {
    ctx.beginPath();
    const edge = [
      ...pts[0],
      ...pts.map((row) => row[SUBDIV]),
      ...[...pts[SUBDIV]].reverse(),
      ...[...pts.map((row) => row[0])].reverse(),
    ];
    edge.forEach(([x, y], idx) => (idx ? ctx.lineTo(x + off, y) : ctx.moveTo(x + off, y)));
    ctx.closePath();
    ctx.stroke();
  }
}

/* ------------- Photo editor ------------- */

// Fit of the current photo inside the photo canvas.
function photoFit(img) {
  const scale = Math.min(PW / img.naturalWidth, PH / img.naturalHeight);
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;
  return { scale, ox: (PW - w) / 2, oy: (PH - h) / 2, w, h };
}

function photoToCanvas(fit, p) {
  return [fit.ox + p.x * fit.scale, fit.oy + p.y * fit.scale];
}

function canvasToPhoto(fit, x, y, img) {
  return {
    x: Math.max(0, Math.min(img.naturalWidth, (x - fit.ox) / fit.scale)),
    y: Math.max(0, Math.min(img.naturalHeight, (y - fit.oy) / fit.scale)),
  };
}

function renderPhoto() {
  const ctx = photoCtx;
  const octx = photoOverlayCtx;
  ctx.clearRect(0, 0, PW, PH);
  octx.clearRect(0, 0, PW, PH);

  const layer = layers[selectedWall];
  const hint = el('photo-hint');
  if (!layer?.img) {
    hint.classList.remove('hidden');
    return;
  }
  hint.classList.add('hidden');

  const img = layer.img;
  const fit = photoFit(img);

  // Dimmed photo, then the isolated quad redrawn bright.
  ctx.save();
  ctx.globalAlpha = 0.35;
  ctx.drawImage(img, fit.ox, fit.oy, fit.w, fit.h);
  ctx.restore();

  const quadPts = layer.quad.map((p) => photoToCanvas(fit, p));
  ctx.save();
  ctx.beginPath();
  quadPts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(img, fit.ox, fit.oy, fit.w, fit.h);
  ctx.restore();

  // Outline + handles + corner labels on the overlay.
  octx.strokeStyle = HANDLE_COLOR;
  octx.lineWidth = 3;
  octx.beginPath();
  quadPts.forEach(([x, y], i) => (i ? octx.lineTo(x, y) : octx.moveTo(x, y)));
  octx.closePath();
  octx.stroke();

  const labels = ['TL', 'TR', 'BR', 'BL'];
  octx.font = 'bold 26px sans-serif';
  quadPts.forEach(([x, y], i) => {
    octx.beginPath();
    octx.arc(x, y, 14, 0, Math.PI * 2);
    octx.fillStyle = dragging === i ? '#ffd166' : HANDLE_COLOR;
    octx.fill();
    octx.strokeStyle = '#0b0e14';
    octx.lineWidth = 3;
    octx.stroke();
    octx.fillStyle = '#fff';
    octx.fillText(labels[i], x + 18, y - 10);
  });
}

function requestRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    renderPhoto();
    renderPano();
    renderGraticule();
  });
}

/* ------------- Corner dragging (photo editor) ------------- */

function pointerToPhotoCanvas(evt) {
  const rect = el('photo-overlay').getBoundingClientRect();
  return [((evt.clientX - rect.left) / rect.width) * PW, ((evt.clientY - rect.top) / rect.height) * PH];
}

function hitCorner(x, y) {
  const layer = layers[selectedWall];
  if (!layer?.img) return -1;
  const fit = photoFit(layer.img);
  const rect = el('photo-overlay').getBoundingClientRect();
  const tol = 16 * (PW / rect.width);
  for (let i = 0; i < 4; i++) {
    const [cx, cy] = photoToCanvas(fit, layer.quad[i]);
    if (Math.hypot(x - cx, y - cy) <= tol) return i;
  }
  return -1;
}

function onPointerDown(evt) {
  const [x, y] = pointerToPhotoCanvas(evt);
  const idx = hitCorner(x, y);
  if (idx >= 0) {
    dragging = idx;
    el('photo-overlay').setPointerCapture(evt.pointerId);
    requestRender();
  }
}

function onPointerMove(evt) {
  if (dragging === null) return;
  const layer = layers[selectedWall];
  if (!layer?.img) return;
  const [x, y] = pointerToPhotoCanvas(evt);
  layer.quad[dragging] = canvasToPhoto(photoFit(layer.img), x, y, layer.img);
  requestRender();
}

function onPointerUp(evt) {
  if (dragging === null) return;
  dragging = null;
  try {
    el('photo-overlay').releasePointerCapture(evt.pointerId);
  } catch {
    /* already released */
  }
  requestRender();
}

/* ------------- Live view ------------- */

function attachLive() {
  const THREE = window.AFRAME.THREE;
  const sky = el('pano-sky');
  el('pano-video').setAttribute('visible', false);
  el('hotspot-root').setAttribute('visible', false);
  sky.setAttribute('visible', true);
  sky.setAttribute('color', '#ffffff');
  const mesh = sky.getObject3D('mesh');
  if (!mesh) return;
  savedMap = mesh.material.map;
  liveTexture = new window.AFRAME.THREE.CanvasTexture(panoCanvas());
  if ('colorSpace' in liveTexture) liveTexture.colorSpace = window.AFRAME.THREE.SRGBColorSpace;
  mesh.material.map = liveTexture;
  mesh.material.needsUpdate = true;
}

function detachLive() {
  const sky = el('pano-sky');
  const mesh = sky.getObject3D('mesh');
  if (mesh && savedMap !== null) {
    mesh.material.map = savedMap;
    mesh.material.needsUpdate = true;
  }
  liveTexture?.dispose();
  liveTexture = null;
  savedMap = null;
  el('hotspot-root').setAttribute('visible', true);
  if (state.currentSceneId) loadScene(state.currentSceneId, { instant: true });
}

/* ------------- UI wiring ------------- */

function currentDims() {
  return {
    width: parseFloat(el('bw-width').value) || 4,
    height: parseFloat(el('bw-height').value) || 2.7,
    distance: parseFloat(el('bw-distance').value) || 2,
  };
}

function fullPhotoQuad(img) {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

function ensureLayer(wall) {
  if (!layers[wall]) {
    layers[wall] = { img: null, name: '', ...currentDims(), quad: null };
  }
  return layers[wall];
}

function selectWall(wall) {
  selectedWall = wall;
  el('bw-wall').value = wall;
  const layer = layers[wall];
  if (layer) {
    el('bw-width').value = layer.width;
    el('bw-height').value = layer.height;
    el('bw-distance').value = layer.distance;
  }
  renderWallChips();
  requestRender();
}

function onDimsChange() {
  Object.assign(ensureLayer(selectedWall), currentDims());
  requestRender();
}

function renderWallChips() {
  const box = el('builder-walls');
  box.innerHTML = '';
  for (const wall of ['front', 'right', 'back', 'left']) {
    const btn = document.createElement('button');
    btn.className = 'wall-chip';
    btn.classList.toggle('active', wall === selectedWall);
    btn.classList.toggle('has-photo', !!layers[wall]?.img);
    btn.textContent = `${WALL_NAMES[wall]}${layers[wall]?.img ? ' ✓' : ''}`;
    btn.addEventListener('click', () => selectWall(wall));
    box.appendChild(btn);
  }
}

async function onPhotoChosen(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = url;
  }).catch(() => toast('Could not load that image'));
  if (!img.naturalWidth) return;
  const layer = ensureLayer(selectedWall);
  layer.img = img;
  layer.name = file.name;
  layer.quad = fullPhotoQuad(img);
  renderWallChips();
  requestRender();
  toast(`Photo loaded — drag the corners to isolate the ${WALL_NAMES[selectedWall]} wall`);
}

/* ------------- Save ------------- */

function panoBlob() {
  return new Promise((resolve) => panoCanvas().toBlob(resolve, 'image/jpeg', 0.92));
}

async function saveToMedia() {
  const name = (el('builder-name').value.trim() || 'panorama') + '.jpg';
  const blob = await panoBlob();
  const m = await media.addBlob(name, blob);
  toast(`Panorama saved to media as “${name}”`);
  return m;
}

async function saveAndAddScene() {
  const m = await saveToMedia();
  const scene = useAsScene(m);
  // closeBuilder() restores state.currentSceneId — point it at the new scene.
  state.currentSceneId = scene.id;
  closeBuilder();
}

/* ------------- Open / close ------------- */

export function initBuilder() {
  panoCtx = panoCanvas().getContext('2d');
  gratCtx = el('builder-overlay').getContext('2d');
  photoCtx = el('photo-canvas').getContext('2d');
  photoOverlayCtx = el('photo-overlay').getContext('2d');

  el('builder-close').addEventListener('click', closeBuilder);
  el('bw-wall').addEventListener('change', (e) => {
    ensureLayer(e.target.value);
    selectWall(e.target.value);
  });
  for (const id of ['bw-width', 'bw-height', 'bw-distance']) {
    el(id).addEventListener('change', onDimsChange);
  }
  el('bw-photo').addEventListener('click', () => el('bw-photo-file').click());
  el('bw-photo-file').addEventListener('change', (e) => {
    onPhotoChosen(e.target.files[0]);
    e.target.value = '';
  });
  el('bw-reset').addEventListener('click', () => {
    const layer = layers[selectedWall];
    if (!layer?.img) return;
    layer.quad = fullPhotoQuad(layer.img);
    requestRender();
  });
  el('bw-remove').addEventListener('click', () => {
    if (layers[selectedWall]) {
      layers[selectedWall].img = null;
      layers[selectedWall].quad = null;
    }
    renderWallChips();
    requestRender();
  });
  el('builder-save').addEventListener('click', saveToMedia);
  el('builder-add-scene').addEventListener('click', saveAndAddScene);

  const overlay = el('photo-overlay');
  overlay.addEventListener('pointerdown', onPointerDown);
  overlay.addEventListener('pointermove', onPointerMove);
  overlay.addEventListener('pointerup', onPointerUp);
  overlay.addEventListener('pointercancel', onPointerUp);
}

export function openBuilder() {
  if (active) return;
  active = true;
  el('builder').classList.remove('hidden');
  document.body.classList.add('builder-active');
  ensureLayer(selectedWall);
  selectWall(selectedWall);
  renderPhoto();
  renderPano();
  renderGraticule();
  attachLive();
  renderPano(); // first texture update after attach
}

export function closeBuilder() {
  if (!active) return;
  active = false;
  el('builder').classList.add('hidden');
  document.body.classList.remove('builder-active');
  detachLive();
}

export function isBuilderOpen() {
  return active;
}
