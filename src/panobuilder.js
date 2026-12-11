// Create Panorama From Images or Videos.
// Left side (edit): the source media with 4 draggable corner handles that
// isolate the wall inside the photo (perspective crop), plus the composite
// equirectangular preview below — which has its own 4 draggable placement
// corners per wall (pink). Right side: the live A-Frame view — the sky is textured
// straight from the composite canvas.
//
// Pick a wall and enter its real dimensions + distance for the default
// placement; the isolated photo quad is perspective-rectified (square→quad
// homography) and projected onto the placement quad on the panorama sphere
// via a subdivided triangle grid.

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
const METERS_PER_FOOT = 0.3048;

const WALL_ORDER = ['floor', 'ceiling', 'back', 'left', 'right', 'front']; // draw order
const SURFACES = ['front', 'right', 'back', 'left', 'ceiling', 'floor'];
const WALL_NAMES = { front: 'Front', right: 'Right', back: 'Back', left: 'Left', ceiling: 'Ceiling', floor: 'Floor' };
const isPlanar = (wall) => wall === 'floor' || wall === 'ceiling';
const HANDLE_COLOR = '#4cc3ff';
const PANO_HANDLE_COLOR = '#ff5a8a';
const SELECTED_HANDLE_COLOR = '#ffd166';
const SNAP_SCREEN_PX = 18;
const POV_WALL_GAP = METERS_PER_FOOT; // how close the POV may come to a wall
const POV_MIN_PITCH = 5; // degrees from the horizon; nearer, a small drag moves the POV very far

// layer per wall:
// {
//   img (CanvasImageSource: image or video), name, width, height, distance,
//   quad: [{x,y} x4 photo px TL,TR,BR,BL]        — isolates the wall in the photo
//   sphereQuad: [{yaw,pitch} x4 TL,TR,BR,BL]     — placement on the sphere,
//     draggable in the equirect view; a POV move adds `depth`, the corner's
//     distance from the POV
// }
let layers = {};
let selectedWall = 'front';
let active = false;
let panoCtx;
let gratCtx;
let photoCtx;
let photoOverlayCtx;
let liveTexture = null;
let savedMap = null;
let dragging = null; // photo-editor corner index
let draggingPano = null; // equirect placement corner index
let movingPanoCorners = [];
let movingPanoSurface = null;
let povMode = false; // every corner is selected and a drag moves the POV
let movingPov = null; // the POV drag: grabbed room point, all corners, wall limits
let rafPending = false;
let videoRenderTimer = null;
let saving = false;
let activeVideoSource = null;
let playing = false; // wall videos run in the live view
let exportStatus = ''; // progress text while a panorama is being created
let soundOn = true;
let showingSampleGuide = false;
let handlers = { onClose: () => {} };
const videoFiles = new WeakMap(); // video element -> source File, for offline export
let exportFrames = null; // video element -> decoded frame canvas while an export renders

const el = (id) => document.getElementById(id);
const framePixels = (source) => exportFrames?.get(source) || source;
const panoCanvas = () => el('builder-canvas');
const sourceWidth = (source) => source.videoWidth || source.naturalWidth || 0;
const sourceHeight = (source) => source.videoHeight || source.naturalHeight || 0;
const isVideo = (source) => typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement;
const videoSources = () => [...new Set(Object.values(layers).map((layer) => layer?.img).filter(isVideo))];
const hasVideoLayers = () => videoSources().length > 0;

/* ---------------- Math ---------------- */

function dirFromYawPitch(yaw, pitch) {
  const y = yaw * DEG;
  const p = pitch * DEG;
  return [-Math.cos(p) * Math.sin(y), Math.sin(p), -Math.cos(p) * Math.cos(y)];
}

function dirToXY(d) {
  const len = Math.hypot(d[0], d[1], d[2]) || 1;
  const yaw = Math.atan2(-d[0], -d[2]) / DEG;
  const pitch = Math.asin(Math.max(-1, Math.min(1, d[1] / len))) / DEG;
  return [((180 - yaw) / 360) * W, ((90 - pitch) / 180) * H];
}

function xyToYawPitch(x, y) {
  let yaw = 180 - (x / W) * 360;
  yaw = ((yaw + 540) % 360) - 180;
  const pitch = Math.max(-89, Math.min(89, 90 - (y / H) * 180));
  return { yaw, pitch };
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

// Default on-sphere placement corners (yaw/pitch) for a surface.
// Walls: width x height at distance. Floor: width x depth at y=0.
// Ceiling: width x depth at y=distance (ceiling height).
function defaultSphereQuad(wall, width, height, distance) {
  const hw = width / 2;
  const hd = height / 2; // "height" input is depth for floor/ceiling
  let pts3d;
  if (wall === 'floor') {
    pts3d = [[-hw, 0, -hd], [hw, 0, -hd], [hw, 0, hd], [-hw, 0, hd]];
  } else if (wall === 'ceiling') {
    pts3d = [[hw, distance, -hd], [-hw, distance, -hd], [-hw, distance, hd], [hw, distance, hd]];
  } else {
    pts3d = wallRect3D(wall, width, height, distance);
  }
  return pts3d.map(([x, y, z]) => {
    const dy = y - CAMERA_HEIGHT;
    const len = Math.hypot(x, dy, z) || 1;
    return {
      yaw: Math.atan2(-x, -z) / DEG,
      pitch: Math.asin(Math.max(-1, Math.min(1, dy / len))) / DEG,
    };
  });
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

// Same mapping as a 3x3 homography matrix (row-major).
function squareToQuadMatrix([p0, p1, p2, p3]) {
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
  return [a, b, c, d, e, f, g, h, 1];
}

function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = c * h - b * i;
  const C = b * f - c * e;
  const det = a * A + d * B + g * C || 1e-12;
  return [
    A / det, B / det, C / det,
    (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
    (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det,
  ];
}

function applyH(m, x, y) {
  const w = m[6] * x + m[7] * y + m[8] || 1e-12;
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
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

// Equirect canvas positions over the wall's placement quad, seam-unwrapped.
// Bilinear interpolation of the corner view-directions: walls whose corners
// are snapped together share identical edges, so they connect seamlessly.
function sphereGrid(layer) {
  // Corners that know their distance are interpolated as points of the wall,
  // which keeps its perspective when it is seen from the side.
  const scaled = layer.sphereQuad.every((c) => c.depth);
  const [tl, tr, br, bl] = layer.sphereQuad.map((c) =>
    dirFromYawPitch(c.yaw, c.pitch).map((value) => value * (scaled ? c.depth : 1))
  );
  const pts = [];
  for (let j = 0; j <= SUBDIV; j++) {
    const v = j / SUBDIV;
    const row = [];
    for (let i = 0; i <= SUBDIV; i++) {
      const u = i / SUBDIV;
      const top = [tl[0] + (tr[0] - tl[0]) * u, tl[1] + (tr[1] - tl[1]) * u, tl[2] + (tr[2] - tl[2]) * u];
      const bot = [bl[0] + (br[0] - bl[0]) * u, bl[1] + (br[1] - bl[1]) * u, bl[2] + (br[2] - bl[2]) * u];
      const p = [top[0] + (bot[0] - top[0]) * v, top[1] + (bot[1] - top[1]) * v, top[2] + (bot[2] - top[2]) * v];
      let [x, y] = dirToXY(p);
      const ref = i > 0 ? row[i - 1][0] : j > 0 ? pts[j - 1][0][0] : x;
      x -= Math.round((x - ref) / W) * W;
      row.push([x, y]);
    }
    pts.push(row);
  }
  return pts;
}

function drawLayer(ctx, wall, layer) {
  const pts = sphereGrid(layer);
  const mapUV = squareToQuad(layer.quad);
  const img = framePixels(layer.img);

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

/* ------------- Floor / ceiling (per-pixel plane projection) ------------- */

let planarCanvas = null;
let planarCtx = null;
let yawSin = null; // per-column yaw trig, shared by all planar renders
let yawCos = null;

function planeYOf(wall, layer) {
  return wall === 'floor' ? 0 : layer.distance;
}

// Intersect a placement-corner ray with the horizontal plane; null if it misses.
function planePoint(c, planeY) {
  const d = dirFromYawPitch(c.yaw, c.pitch);
  const t = (planeY - CAMERA_HEIGHT) / (d[1] || 1e-9);
  if (!(t > 0)) return null;
  return { x: d[0] * t, y: d[2] * t }; // y holds the z coordinate
}

// Cached downscaled pixel data of the layer photo for sampling.
function getSampler(layer) {
  const img = layer.img;
  if (!isVideo(img) && layer._samp?.img === img) return layer._samp;
  const naturalWidth = sourceWidth(img);
  const naturalHeight = sourceHeight(img);
  const scale = Math.min(1, 1600 / Math.max(naturalWidth, naturalHeight));
  const w = Math.max(1, Math.round(naturalWidth * scale));
  const h = Math.max(1, Math.round(naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const cctx = c.getContext('2d');
  cctx.drawImage(framePixels(img), 0, 0, w, h);
  layer._samp = { img, data: cctx.getImageData(0, 0, w, h).data, w, h, scale };
  return layer._samp;
}

function planeCorners(wall, layer) {
  const planeY = planeYOf(wall, layer);
  const pts = layer.sphereQuad.map((c) => planePoint(c, planeY));
  return pts.every(Boolean) ? pts : null;
}

// Boundary of the planar quad in equirect coords (straight lines in the plane).
function planarBoundary(wall, layer) {
  const pts = planeCorners(wall, layer);
  if (!pts) return null;
  const planeY = planeYOf(wall, layer);
  const out = [];
  let prevX = null;
  for (let e = 0; e < 4; e++) {
    const a = pts[e];
    const b = pts[(e + 1) % 4];
    for (let k = 0; k < 24; k++) {
      const t = k / 24;
      const px = a.x + (b.x - a.x) * t;
      const pz = a.y + (b.y - a.y) * t;
      let [x, y] = dirToXY([px, planeY - CAMERA_HEIGHT, pz]);
      if (prevX !== null) x -= Math.round((x - prevX) / W) * W;
      prevX = x;
      out.push([x, y]);
    }
  }
  return out;
}

function drawPlanarLayer(ctx, wall, layer) {
  const pts = planeCorners(wall, layer);
  if (!pts) return;
  const planeY = planeYOf(wall, layer);
  const eyeDy = planeY - CAMERA_HEIGHT;
  const samp = getSampler(layer);

  const Mplane = squareToQuadMatrix(pts);
  const Minv = invert3(Mplane);
  const Mphoto = squareToQuadMatrix(
    layer.quad.map((p) => ({ x: p.x * samp.scale, y: p.y * samp.scale }))
  );

  // Row range: projected boundary extent, extended to the pole when the
  // point directly above/below the camera lies inside the quad.
  const boundary = planarBoundary(wall, layer);
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const [, y] of boundary) {
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const [cu, cv] = applyH(Minv, 0, 0);
  const containsPole = cu >= 0 && cu <= 1 && cv >= 0 && cv <= 1;
  if (containsPole) {
    if (wall === 'floor') y1 = H;
    else y0 = 0;
  }
  y0 = Math.max(0, Math.floor(y0));
  y1 = Math.min(H, Math.ceil(y1));
  if (y1 <= y0) return;

  if (!planarCanvas) {
    planarCanvas = document.createElement('canvas');
    planarCanvas.width = W;
    planarCanvas.height = H;
    planarCtx = planarCanvas.getContext('2d');
  }
  if (!yawSin) {
    yawSin = new Float64Array(W);
    yawCos = new Float64Array(W);
    for (let x = 0; x < W; x++) {
      const yaw = (180 - ((x + 0.5) / W) * 360) * DEG;
      yawSin[x] = Math.sin(yaw);
      yawCos[x] = Math.cos(yaw);
    }
  }

  const rows = y1 - y0;
  const out = planarCtx.createImageData(W, rows);
  const o = out.data;
  const src = samp.data;
  const sw = samp.w;
  const sh = samp.h;

  for (let y = y0; y < y1; y++) {
    const pitch = (90 - ((y + 0.5) / H) * 180) * DEG;
    const sinP = Math.sin(pitch);
    const cosP = Math.cos(pitch);
    if ((wall === 'floor' && sinP >= -1e-6) || (wall === 'ceiling' && sinP <= 1e-6)) continue;
    const t = eyeDy / sinP;
    if (!(t > 0)) continue;
    const rowOff = (y - y0) * W * 4;
    for (let x = 0; x < W; x++) {
      const hx = -cosP * yawSin[x] * t;
      const hz = -cosP * yawCos[x] * t;
      const w2 = Minv[6] * hx + Minv[7] * hz + Minv[8] || 1e-12;
      const u = (Minv[0] * hx + Minv[1] * hz + Minv[2]) / w2;
      if (u < 0 || u > 1) continue;
      const v = (Minv[3] * hx + Minv[4] * hz + Minv[5]) / w2;
      if (v < 0 || v > 1) continue;
      const w3 = Mphoto[6] * u + Mphoto[7] * v + Mphoto[8] || 1e-12;
      let sx = (Mphoto[0] * u + Mphoto[1] * v + Mphoto[2]) / w3;
      let sy = (Mphoto[3] * u + Mphoto[4] * v + Mphoto[5]) / w3;
      sx = Math.max(0, Math.min(sw - 1.001, sx));
      sy = Math.max(0, Math.min(sh - 1.001, sy));
      // Bilinear sample
      const ix = sx | 0;
      const iy = sy | 0;
      const fx = sx - ix;
      const fy = sy - iy;
      const i00 = (iy * sw + ix) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const oi = rowOff + x * 4;
      o[oi] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
      o[oi + 1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
      o[oi + 2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
      o[oi + 3] = 255;
    }
  }

  planarCtx.putImageData(out, 0, y0);
  ctx.drawImage(planarCanvas, 0, y0, W, rows, 0, y0, W, rows);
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
    if (!layer?.img) continue;
    if (isPlanar(wall)) drawPlanarLayer(ctx, wall, layer);
    else drawLayer(ctx, wall, layer);
  }
  if (liveTexture) liveTexture.needsUpdate = true;
}

// Graticule + selected wall outline on the equirect preview.
function surfaceEdge(wall, layer) {
  if (isPlanar(wall)) return planarBoundary(wall, layer);
  const pts = sphereGrid(layer);
  return [
    ...pts[0],
    ...pts.map((row) => row[SUBDIV]),
    ...[...pts[SUBDIV]].reverse(),
    ...[...pts.map((row) => row[0])].reverse(),
  ];
}

function tracePanoEdge(ctx, edge, offset = 0) {
  ctx.beginPath();
  edge.forEach(([x, y], idx) => (idx ? ctx.lineTo(x + offset, y) : ctx.moveTo(x + offset, y)));
  ctx.closePath();
}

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

  for (const wall of SURFACES) {
    const layer = layers[wall];
    if (povMode || wall === selectedWall || !layer?.img) continue;
    const edge = surfaceEdge(wall, layer);
    if (!edge) continue;
    ctx.fillStyle = 'rgba(5, 8, 14, 0.56)';
    for (const off of [-W, 0, W]) {
      tracePanoEdge(ctx, edge, off);
      ctx.fill();
    }
  }

  // Outlines: unselected walls faint, selected wall bright with handles.
  for (const wall of SURFACES) {
    const layer = layers[wall];
    if (!layer || (wall !== selectedWall && !layer.img)) continue;
    const bright = povMode || wall === selectedWall;
    ctx.strokeStyle = bright ? HANDLE_COLOR : 'rgba(255,255,255,0.35)';
    ctx.lineWidth = bright ? 3 : 2;
    const edge = surfaceEdge(wall, layer);
    if (!edge) continue;
    for (const off of [-W, 0, W]) {
      tracePanoEdge(ctx, edge, off);
      ctx.stroke();
    }
  }

  // Placement handles: the selected wall's, or every surface's in POV mode.
  for (const wall of SURFACES) {
    const layer = layers[wall];
    if (!layer || (wall !== selectedWall && !(povMode && layer.img))) continue;
    layer.sphereQuad.forEach((c, i) => {
      const [x, y] = dirToXY(dirFromYawPitch(c.yaw, c.pitch));
      for (const off of [-W, 0, W]) {
        const hx = x + off;
        if (hx < -20 || hx > W + 20) continue;
        ctx.beginPath();
        ctx.arc(hx, y, 13, 0, Math.PI * 2);
        ctx.fillStyle = povMode || draggingPano === i ? SELECTED_HANDLE_COLOR : PANO_HANDLE_COLOR;
        ctx.fill();
        ctx.strokeStyle = '#0b0e14';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    });
  }
}

/* ------------- Photo editor ------------- */

// Fit of the current photo inside the photo canvas.
function photoFit(img) {
  const scale = Math.min(PW / sourceWidth(img), PH / sourceHeight(img));
  const w = sourceWidth(img) * scale;
  const h = sourceHeight(img) * scale;
  return { scale, ox: (PW - w) / 2, oy: (PH - h) / 2, w, h };
}

function photoToCanvas(fit, p) {
  return [fit.ox + p.x * fit.scale, fit.oy + p.y * fit.scale];
}

function canvasToPhoto(fit, x, y, img) {
  return {
    x: Math.max(0, Math.min(sourceWidth(img), (x - fit.ox) / fit.scale)),
    y: Math.max(0, Math.min(sourceHeight(img), (y - fit.oy) / fit.scale)),
  };
}

function renderPhoto() {
  const ctx = photoCtx;
  const octx = photoOverlayCtx;
  ctx.clearRect(0, 0, PW, PH);
  octx.clearRect(0, 0, PW, PH);

  const layer = layers[selectedWall];
  const hint = el('photo-hint');
  if (showingSampleGuide) {
    hint.classList.add('hidden');
    drawMaskGuide(ctx, octx);
    return;
  }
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

  // Show the other surfaces using this same source as grey masks.
  for (const wall of SURFACES) {
    if (wall === selectedWall || layers[wall]?.img !== img || !layers[wall].quad) continue;
    const points = layers[wall].quad.map((p) => photoToCanvas(fit, p));
    octx.save();
    octx.beginPath();
    points.forEach(([x, y], i) => (i ? octx.lineTo(x, y) : octx.moveTo(x, y)));
    octx.closePath();
    octx.fillStyle = 'rgba(35, 40, 50, 0.58)';
    octx.fill();
    octx.strokeStyle = 'rgba(205, 210, 220, 0.45)';
    octx.lineWidth = 2;
    octx.stroke();
    const centerX = points.reduce((sum, point) => sum + point[0], 0) / points.length;
    const centerY = points.reduce((sum, point) => sum + point[1], 0) / points.length;
    octx.fillStyle = 'rgba(255,255,255,0.72)';
    octx.font = 'bold 22px sans-serif';
    octx.textAlign = 'center';
    octx.fillText(WALL_NAMES[wall], centerX, centerY);
    octx.restore();
  }

  const quadPts = layer.quad.map((p) => photoToCanvas(fit, p));
  octx.save();
  octx.globalCompositeOperation = 'destination-out';
  octx.beginPath();
  quadPts.forEach(([x, y], i) => (i ? octx.lineTo(x, y) : octx.moveTo(x, y)));
  octx.closePath();
  octx.fill();
  octx.restore();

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

function drawMaskGuide(ctx, octx) {
  ctx.fillStyle = '#111722';
  ctx.fillRect(0, 0, PW, PH);
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 2;
  for (let x = 0; x <= PW; x += 50) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, PH);
    ctx.stroke();
  }
  for (let y = 0; y <= PH; y += 50) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(PW, y);
    ctx.stroke();
  }

  const masks = [
    { wall: 'ceiling', x: 470, y: 40, w: 300, h: 230, color: '#8b6fc1' },
    { wall: 'left', x: 130, y: 310, w: 300, h: 300, color: '#4ba3c7' },
    { wall: 'front', x: 470, y: 310, w: 300, h: 300, color: '#4f9b6b' },
    { wall: 'right', x: 810, y: 310, w: 300, h: 300, color: '#c78a4b' },
    { wall: 'back', x: 1150, y: 310, w: 300, h: 300, color: '#b75f72' },
    { wall: 'floor', x: 470, y: 650, w: 300, h: 230, color: '#8f8050' },
  ];
  const labels = ['TL', 'TR', 'BR', 'BL'];
  for (const mask of masks) {
    const corners = [
      [mask.x, mask.y],
      [mask.x + mask.w, mask.y],
      [mask.x + mask.w, mask.y + mask.h],
      [mask.x, mask.y + mask.h],
    ];
    ctx.save();
    ctx.globalAlpha = 0.62;
    ctx.fillStyle = mask.color;
    ctx.fillRect(mask.x, mask.y, mask.w, mask.h);
    ctx.restore();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.strokeRect(mask.x, mask.y, mask.w, mask.h);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 30px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(WALL_NAMES[mask.wall].toUpperCase(), mask.x + mask.w / 2, mask.y + mask.h / 2);
    corners.forEach(([x, y], index) => {
      const inwardX = index === 0 || index === 3 ? 10 : -34;
      const inwardY = index < 2 ? 34 : -18;
      octx.beginPath();
      octx.arc(x, y, 13, 0, Math.PI * 2);
      octx.fillStyle = HANDLE_COLOR;
      octx.fill();
      octx.strokeStyle = '#0b0e14';
      octx.lineWidth = 3;
      octx.stroke();
      octx.fillStyle = '#ffffff';
      octx.font = 'bold 22px sans-serif';
      octx.textAlign = 'left';
      octx.fillText(labels[index], x + inwardX, y + inwardY);
    });
  }
  ctx.fillStyle = '#d7deea';
  ctx.font = '24px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Corner labels identify source-mask orientation', PW / 2, 965);
}

function requestRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    renderPhoto();
    renderPano();
    renderGraticule();
    updatePlaybackControls();
    const videoIsPlaying = videoSources().some((video) => !video.paused);
    if (active && videoIsPlaying && !videoRenderTimer) {
      videoRenderTimer = setTimeout(() => {
        videoRenderTimer = null;
        requestRender();
      }, 66);
    }
  });
}

/* ------------- Minimizing the editor ------------- */

// Hides the editor so only the live view remains, e.g. while a 360° video
// exports; a small bar keeps the progress and the way back.
function setMinimized(minimized) {
  document.body.classList.toggle('builder-minimized', minimized);
  el('builder-mini').classList.toggle('hidden', !minimized);
}

function setExportStatus(text) {
  exportStatus = text;
  el('builder-status').textContent = text || 'Create Panorama From Media';
}

/* ------------- Video playback in the live view ------------- */

// Every wall video runs together with its sound, which is how the exported
// 360° video mixes them.
function syncPlayback() {
  for (const video of videoSources()) {
    video.muted = !soundOn;
    if (playing) video.play().catch(() => {});
    else video.pause();
  }
  requestRender();
}

function setPlaying(value) {
  playing = value && hasVideoLayers();
  syncPlayback();
}

function updatePlaybackControls() {
  const available = hasVideoLayers();
  if (!available) playing = false;
  el('bw-play').classList.toggle('hidden', !available);
  el('bw-sound').classList.toggle('hidden', !available);
  el('bw-play').textContent = playing ? '⏸ Pause videos' : '▶ Play videos';
  el('bw-sound').textContent = soundOn ? '🔊 Sound on' : '🔇 Sound off';
  el('bw-sound').setAttribute('aria-pressed', String(soundOn));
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
  if (showingSampleGuide) return;
  const [x, y] = pointerToPhotoCanvas(evt);
  const idx = hitCorner(x, y);
  if (idx >= 0) {
    dragging = idx;
    el('photo-overlay').setPointerCapture(evt.pointerId);
    requestRender();
  }
}

function snapPhotoCorner(x, y) {
  const layer = layers[selectedWall];
  if (!layer?.img) return null;
  const fit = photoFit(layer.img);
  const rect = el('photo-overlay').getBoundingClientRect();
  const snapRadius = SNAP_SCREEN_PX * (PW / rect.width);
  let closest = null;
  let distance = snapRadius;
  for (const { wall, layer: candidateLayer } of sameSourceMasks()) {
    if (wall === selectedWall) continue;
    for (const point of candidateLayer.quad) {
      const [cx, cy] = photoToCanvas(fit, point);
      const nextDistance = Math.hypot(x - cx, y - cy);
      if (nextDistance <= distance) {
        closest = point;
        distance = nextDistance;
      }
    }
  }
  return closest ? { ...closest } : null;
}

function onPointerMove(evt) {
  if (dragging === null) return;
  const layer = layers[selectedWall];
  if (!layer?.img) return;
  const [x, y] = pointerToPhotoCanvas(evt);
  layer.quad[dragging] = snapPhotoCorner(x, y)
    || canvasToPhoto(photoFit(layer.img), x, y, layer.img);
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

/* ------------- Placement dragging (equirect view) ------------- */

function pointerToPanoCanvas(evt) {
  const rect = el('builder-overlay').getBoundingClientRect();
  return [((evt.clientX - rect.left) / rect.width) * W, ((evt.clientY - rect.top) / rect.height) * H];
}

function wrapDx(a, b) {
  let dx = Math.abs(a - b) % W;
  return Math.min(dx, W - dx);
}

function hitPanoCorner(x, y) {
  const layer = layers[selectedWall];
  if (!layer) return -1;
  const rect = el('builder-overlay').getBoundingClientRect();
  const tol = 15 * (W / rect.width);
  for (let i = 0; i < 4; i++) {
    const c = layer.sphereQuad[i];
    const [cx, cy] = dirToXY(dirFromYawPitch(c.yaw, c.pitch));
    if (Math.hypot(wrapDx(x, cx), y - cy) <= tol) return i;
  }
  return -1;
}

function pointInPolygon(x, y, points) {
  let inside = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
    const [ax, ay] = points[index];
    const [bx, by] = points[previous];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function hitPanoSurface(x, y, layer) {
  if (isPlanar(selectedWall)) {
    const point = planePoint(xyToYawPitch(x, y), planeYOf(selectedWall, layer));
    const corners = planeCorners(selectedWall, layer);
    return !!point && !!corners && pointInPolygon(point.x, point.y, corners.map((corner) => [corner.x, corner.y]));
  }
  const edge = surfaceEdge(selectedWall, layer);
  return !!edge && [-W, 0, W].some((offset) => pointInPolygon(x - offset, y, edge));
}

function weldedPanoCorners(point) {
  const [x, y] = dirToXY(dirFromYawPitch(point.yaw, point.pitch));
  const matches = [];
  for (const wall of SURFACES) {
    const layer = layers[wall];
    if (!layer) continue;
    layer.sphereQuad.forEach((corner, index) => {
      const [cx, cy] = dirToXY(dirFromYawPitch(corner.yaw, corner.pitch));
      if (Math.hypot(wrapDx(x, cx), y - cy) <= 0.5) matches.push({ wall, index });
    });
  }
  return matches;
}

function snapPanoCorner(x, y) {
  const rect = el('builder-overlay').getBoundingClientRect();
  const snapRadius = SNAP_SCREEN_PX * (W / rect.width);
  let closest = null;
  let distance = snapRadius;
  for (const wall of SURFACES) {
    if (wall === selectedWall) continue;
    for (const corner of layers[wall]?.sphereQuad || []) {
      const [cx, cy] = dirToXY(dirFromYawPitch(corner.yaw, corner.pitch));
      const nextDistance = Math.hypot(wrapDx(x, cx), y - cy);
      if (nextDistance <= distance) {
        closest = { ...corner };
        distance = nextDistance;
      }
    }
  }
  return closest;
}

function onPanoPointerDown(evt) {
  const [x, y] = pointerToPanoCanvas(evt);
  const idx = povMode ? -1 : hitPanoCorner(x, y);
  if (povMode) {
    movingPov = startPovMove(x, y);
    el('builder-overlay').style.cursor = 'grabbing';
  } else if (idx >= 0) {
    draggingPano = idx;
    movingPanoCorners = evt.shiftKey
      ? [{ wall: selectedWall, index: idx }]
      : weldedPanoCorners(layers[selectedWall].sphereQuad[idx]);
  } else {
    const layer = layers[selectedWall];
    if (!layer || !hitPanoSurface(x, y, layer)) return;
    movingPanoSurface = { x, y, corners: layer.sphereQuad.map((corner) => ({ ...corner })) };
    el('builder-overlay').style.cursor = 'grabbing';
  }
  el('builder-overlay').setPointerCapture(evt.pointerId);
  requestRender();
}

function onPanoPointerMove(evt) {
  const layer = layers[selectedWall];
  if (!layer) return;
  const [x, y] = pointerToPanoCanvas(evt);
  if (povMode) {
    if (movingPov) movePov(x, y);
    return;
  }
  if (draggingPano === null && !movingPanoSurface) {
    el('builder-overlay').style.cursor = hitPanoCorner(x, y) < 0 && hitPanoSurface(x, y, layer) ? 'grab' : 'crosshair';
    return;
  }
  if (movingPanoSurface) {
    const yawDelta = -(x - movingPanoSurface.x) * 360 / W;
    let pitchDelta = -(y - movingPanoSurface.y) * 180 / H;
    const minPitch = selectedWall === 'ceiling' ? 1.5 : -89;
    const maxPitch = selectedWall === 'floor' ? -1.5 : 89;
    const pitches = movingPanoSurface.corners.map((corner) => corner.pitch);
    pitchDelta = Math.max(minPitch - Math.min(...pitches), Math.min(maxPitch - Math.max(...pitches), pitchDelta));
    layer.sphereQuad = movingPanoSurface.corners.map((corner) => ({
      yaw: ((corner.yaw + yawDelta + 180) % 360 + 360) % 360 - 180,
      pitch: corner.pitch + pitchDelta,
    }));
    requestRender();
    return;
  }
  const c = evt.shiftKey ? xyToYawPitch(x, y) : snapPanoCorner(x, y) || xyToYawPitch(x, y);
  // Floor/ceiling corners must stay below/above the horizon to hit the plane.
  if (selectedWall === 'floor') c.pitch = Math.min(c.pitch, -1.5);
  if (selectedWall === 'ceiling') c.pitch = Math.max(c.pitch, 1.5);
  const moving = evt.shiftKey
    ? [{ wall: selectedWall, index: draggingPano }]
    : movingPanoCorners;
  for (const { wall, index } of moving) {
    layers[wall].sphereQuad[index] = { ...c };
  }
  requestRender();
}

function onPanoPointerUp(evt) {
  if (draggingPano === null && !movingPanoSurface && !movingPov) return;
  el('builder-overlay').style.cursor = povMode ? 'move' : movingPanoSurface ? 'grab' : 'crosshair';
  draggingPano = null;
  movingPanoCorners = [];
  movingPanoSurface = null;
  movingPov = null;
  try {
    el('builder-overlay').releasePointerCapture(evt.pointerId);
  } catch {
    /* already released */
  }
  requestRender();
}

/* ------------- POV location ------------- */

const dirToYawPitch = (d) => ({
  yaw: Math.atan2(-d[0], -d[2]) / DEG,
  pitch: Math.asin(Math.max(-1, Math.min(1, d[1] / (Math.hypot(d[0], d[1], d[2]) || 1)))) / DEG,
});

// Distance along `dir` to a horizontal plane `relY` above the POV, if it is hit.
function planeDistance(dir, relY) {
  const t = relY / dir[1];
  return t > 0 && Number.isFinite(t) ? t : null;
}

// Every placement corner as a point of the room, relative to the POV. The
// floor anchors the room: a corner below the horizon lies on it, the top of a
// wall stands above its bottom corner, the ceiling is at its entered height.
function roomCorners() {
  const corners = [];
  for (const [wall, layer] of Object.entries(layers)) {
    const dirs = layer.sphereQuad.map((c) => dirFromYawPitch(c.yaw, c.pitch));
    dirs.forEach((dir, index) => {
      // `rank`: how well the distance is known, for corners that share a spot.
      let depth = layer.sphereQuad[index].depth;
      let rank = 4;
      if (!depth && wall === 'ceiling') {
        depth = planeDistance(dir, layer.distance - CAMERA_HEIGHT);
        rank = 1;
      } else if (!depth) {
        const foot = isPlanar(wall) || index > 1 ? dir : dirs[3 - index];
        const floor = planeDistance(foot, -CAMERA_HEIGHT);
        depth = floor && (floor * Math.hypot(foot[0], foot[2])) / Math.hypot(dir[0], dir[2]);
        rank = foot === dir ? 3 : 2;
      }
      if (!depth) {
        depth = layer.distance;
        rank = 0;
      }
      corners.push({ wall, index, dir, depth, rank });
    });
  }
  // Welded corners are one point of the room, so they stay welded.
  for (const corner of corners) {
    for (const other of corners) {
      const together = corner.dir[0] * other.dir[0] + corner.dir[1] * other.dir[1] + corner.dir[2] * other.dir[2];
      if (other.rank > corner.rank && together > 1 - 1e-6) {
        corner.depth = other.depth;
        corner.rank = other.rank;
      }
    }
  }
  for (const corner of corners) corner.point = corner.dir.map((value) => value * corner.depth);
  return corners;
}

// The foot of every wall with media, as a line the POV has to stay in front of.
function povLimits(corners) {
  const limits = [];
  for (const wall of SURFACES) {
    if (isPlanar(wall) || !layers[wall]?.img) continue;
    const [, , right, left] = corners.filter((corner) => corner.wall === wall).map((corner) => corner.point);
    let nx = right[2] - left[2];
    let nz = left[0] - right[0];
    const length = Math.hypot(nx, nz);
    if (length < 1e-6) continue;
    nx /= length;
    nz /= length;
    let gap = -(nx * left[0] + nz * left[2]); // from the POV to the wall
    if (gap < 0) {
      nx = -nx;
      nz = -nz;
      gap = -gap;
    }
    limits.push({ nx, nz, gap, min: Math.min(gap, POV_WALL_GAP) });
  }
  return limits;
}

function startPovMove(x, y) {
  const corners = roomCorners();
  const rect = el('builder-overlay').getBoundingClientRect();
  const reach = 15 * (W / rect.width);
  const handle = corners.find(({ wall, dir }) => {
    if (!layers[wall].img && wall !== selectedWall) return false;
    const [cx, cy] = dirToXY(dir);
    return Math.hypot(wrapDx(x, cx), y - cy) <= reach;
  });
  let grab = handle?.point;
  if (!grab || Math.abs(handle.dir[1]) < Math.sin(POV_MIN_PITCH * DEG)) {
    // Not on a corner: the floor under the pointer, or the ceiling above it.
    const angle = xyToYawPitch(x, y);
    const up = angle.pitch > 0;
    const dir = dirFromYawPitch(
      angle.yaw,
      up ? Math.max(angle.pitch, POV_MIN_PITCH) : Math.min(angle.pitch, -POV_MIN_PITCH)
    );
    const ceiling = layers.ceiling?.distance > CAMERA_HEIGHT ? layers.ceiling.distance : CAMERA_HEIGHT * 2;
    const relY = up ? ceiling - CAMERA_HEIGHT : -CAMERA_HEIGHT;
    grab = dir.map((value) => (value * relY) / dir[1]);
  }
  return { grab, corners, limits: povLimits(corners) };
}

// Moves the POV across the room, at the same height, to where the grabbed
// point is seen under the pointer; every corner is then seen from there.
function movePov(x, y) {
  const { grab, corners, limits } = movingPov;
  const angle = xyToYawPitch(x, y);
  const pitch = grab[1] > 0 ? Math.max(angle.pitch, POV_MIN_PITCH) : Math.min(angle.pitch, -POV_MIN_PITCH);
  const dir = dirFromYawPitch(angle.yaw, pitch);
  const t = grab[1] / dir[1];
  let dx = grab[0] - dir[0] * t;
  let dz = grab[2] - dir[2] * t;
  // Twice, so that stopping at one wall cannot push the POV through another.
  for (let pass = 0; pass < 2; pass++) {
    for (const { nx, nz, gap, min } of limits) {
      const short = min - (gap + nx * dx + nz * dz);
      if (short > 0) {
        dx += nx * short;
        dz += nz * short;
      }
    }
  }
  for (const { wall, index, point } of corners) {
    const moved = [point[0] - dx, point[1], point[2] - dz];
    const corner = { ...dirToYawPitch(moved), depth: Math.hypot(...moved) };
    corner.pitch = Math.max(-89, Math.min(89, corner.pitch));
    if (wall === 'floor') corner.pitch = Math.min(corner.pitch, -1.5);
    if (wall === 'ceiling') corner.pitch = Math.max(corner.pitch, 1.5);
    layers[wall].sphereQuad[index] = corner;
  }
  requestRender();
}

function setPovMode(on) {
  povMode = on;
  el('bw-pov').classList.toggle('active', on);
  el('bw-pov').setAttribute('aria-pressed', String(on));
  el('builder-overlay').style.cursor = on ? 'move' : 'crosshair';
  if (on) toast('All corners selected — drag the panorama to move the POV around the room');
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
    width: (parseFloat(el('bw-width').value) || 13.1) * METERS_PER_FOOT,
    height: (parseFloat(el('bw-height').value) || 8.9) * METERS_PER_FOOT,
    distance: (parseFloat(el('bw-distance').value) || 6.6) * METERS_PER_FOOT,
  };
}

function fullPhotoQuad(img) {
  const w = sourceWidth(img);
  const h = sourceHeight(img);
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

function ensureLayer(wall) {
  if (!layers[wall]) {
    const dims = currentDims();
    layers[wall] = {
      img: null,
      name: '',
      ...dims,
      quad: null,
      sphereQuad: defaultSphereQuad(wall, dims.width, dims.height, dims.distance),
    };
  }
  return layers[wall];
}

function updateDimLabels() {
  const planar = isPlanar(selectedWall);
  el('lbl-bw-height').textContent = planar ? 'Depth (ft)' : 'Height (ft)';
  el('lbl-bw-distance').textContent = selectedWall === 'ceiling' ? 'Ceiling height (ft)' : 'Distance (ft)';
  el('wrap-bw-distance').classList.toggle('hidden', selectedWall === 'floor');
}

function selectWall(wall) {
  selectedWall = wall;
  el('bw-wall').value = wall;
  const layer = layers[wall];
  if (layer) {
    el('bw-width').value = (layer.width / METERS_PER_FOOT).toFixed(1);
    el('bw-height').value = (layer.height / METERS_PER_FOOT).toFixed(1);
    el('bw-distance').value = (layer.distance / METERS_PER_FOOT).toFixed(1);
  }
  if (isVideo(layer?.img)) activeVideoSource = layer.img;
  updateDimLabels();
  renderWallChips();
  renderVideoAreas();
  requestRender();
}

function onDimsChange() {
  const layer = ensureLayer(selectedWall);
  const dims = currentDims();
  Object.assign(layer, dims);
  // New dimensions redefine the default placement on the sphere.
  layer.sphereQuad = defaultSphereQuad(selectedWall, dims.width, dims.height, dims.distance);
  requestRender();
}

function renderWallChips() {
  const box = el('builder-walls');
  box.innerHTML = '';
  for (const wall of SURFACES) {
    const btn = document.createElement('button');
    btn.className = 'wall-chip';
    btn.classList.toggle('active', wall === selectedWall);
    btn.classList.toggle('has-photo', !!layers[wall]?.img);
    btn.textContent = `${WALL_NAMES[wall]}${layers[wall]?.img ? ' ✓' : ''}`;
    btn.addEventListener('click', () => selectWall(wall));
    box.appendChild(btn);
  }
}

function releaseUnusedSource(source) {
  if (!source || Object.values(layers).some((layer) => layer?.img === source)) return;
  if (isVideo(source)) {
    source.pause();
    source.remove();
  }
  if (source.src?.startsWith('blob:')) URL.revokeObjectURL(source.src);
  if (activeVideoSource === source) activeVideoSource = null;
}

function renderVideoAreas() {
  const fieldset = el('bw-video-areas');
  if (!activeVideoSource) {
    fieldset.classList.add('hidden');
    updateSnapButton();
    return;
  }
  fieldset.classList.remove('hidden');
  for (const checkbox of fieldset.querySelectorAll('input[type=checkbox]')) {
    const owner = layers[checkbox.value]?.img;
    const unavailable = !!owner && owner !== activeVideoSource;
    checkbox.checked = !unavailable && owner === activeVideoSource;
    checkbox.disabled = unavailable;
    const label = checkbox.closest('label');
    const wallName = WALL_NAMES[checkbox.value];
    label.lastChild.textContent = unavailable
      ? ` ${wallName} (another video)`
      : ` ${wallName}`;
    label.classList.toggle('unavailable', unavailable);
    checkbox.title = unavailable
      ? `Remove ${layers[checkbox.value].name} from this wall before assigning another video`
      : '';
  }
  el('bw-video-owner-hint').textContent =
    `${activeVideoSource.dataset.name || 'This video'} can use several walls, but each wall has only one video owner.`;
  updateSnapButton();
}

function sameSourceMasks() {
  const source = layers[selectedWall]?.img;
  if (!source) return [];
  return Object.entries(layers)
    .filter(([, layer]) => layer?.img === source && layer.quad)
    .map(([wall, layer]) => ({ wall, layer }));
}

function updateSnapButton() {
  const loadedSurfaces = Object.values(layers).filter((layer) => layer?.img).length;
  el('bw-snap-corners').classList.toggle(
    'hidden',
    loadedSurfaces < 2 || !layers[selectedWall]?.img
  );
}

function snapAllSourceCorners() {
  const masks = sameSourceMasks();
  let snapped = 0;
  if (masks.length >= 2) {
    const fit = photoFit(layers[selectedWall].img);
    const rect = el('photo-overlay').getBoundingClientRect();
    const snapRadius = SNAP_SCREEN_PX * (PW / rect.width);
    const pending = masks.flatMap(({ wall, layer }) =>
      layer.quad.map((point, index) => ({ wall, index, point }))
    );
    while (pending.length) {
      const group = [pending.shift()];
      let changed = true;
      while (changed) {
        changed = false;
        for (let i = pending.length - 1; i >= 0; i--) {
          const candidate = pending[i];
          const [x, y] = photoToCanvas(fit, candidate.point);
          const nearby = group.some((item) => {
            const [gx, gy] = photoToCanvas(fit, item.point);
            return Math.hypot(x - gx, y - gy) <= snapRadius;
          });
          if (!nearby) continue;
          group.push(candidate);
          pending.splice(i, 1);
          changed = true;
        }
      }
      if (new Set(group.map(({ wall }) => wall)).size < 2) continue;
      const target = group.find(({ wall }) => wall === selectedWall) || group[0];
      for (const { wall, index } of group) {
        layers[wall].quad[index] = { ...target.point };
      }
      snapped++;
    }
  }
  const placementPoints = SURFACES.flatMap((wall) => {
    const layer = layers[wall];
    if (!layer?.img) return [];
    return layer.sphereQuad.map((point, index) => ({ wall, index, point }));
  });
  const pending = [...placementPoints];
  const rect = el('builder-overlay').getBoundingClientRect();
  const snapRadius = SNAP_SCREEN_PX * (W / rect.width);
  while (pending.length) {
    const group = [pending.shift()];
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = pending.length - 1; i >= 0; i--) {
        const candidate = pending[i];
        const [x, y] = dirToXY(dirFromYawPitch(candidate.point.yaw, candidate.point.pitch));
        const nearby = group.some((item) => {
          const [gx, gy] = dirToXY(dirFromYawPitch(item.point.yaw, item.point.pitch));
          return Math.hypot(wrapDx(x, gx), y - gy) <= snapRadius;
        });
        if (!nearby) continue;
        group.push(candidate);
        pending.splice(i, 1);
        changed = true;
      }
    }
    if (group.length < 2) continue;
    const target = group.find(({ wall }) => wall === selectedWall) || group[0];
    for (const { wall, index } of group) {
      layers[wall].sphereQuad[index] = { ...target.point };
    }
    snapped++;
  }
  if (!snapped) {
    toast('No nearby corners to snap');
    return;
  }
  toast(`Snapped ${snapped} shared corner${snapped === 1 ? '' : 's'}`);
  requestRender();
}

function autoFitPlacement() {
  const loadedWalls = SURFACES.filter((wall) => layers[wall]?.img);
  if (!loadedWalls.length) {
    toast('Load media before auto-fitting the 360° placement');
    return;
  }
  for (const wall of loadedWalls) {
    const layer = layers[wall];
    layer.sphereQuad = defaultSphereQuad(wall, layer.width, layer.height, layer.distance);
  }
  toast(`Auto-fit ${loadedWalls.length} 360° surface${loadedWalls.length === 1 ? '' : 's'}`);
  requestRender();
}

function assignVideoArea(wall, checked) {
  if (!activeVideoSource) return;
  const layer = ensureLayer(wall);
  const previous = layer.img;
  if (checked) {
    if (previous === activeVideoSource) return;
    layer.img = activeVideoSource;
    layer.name = activeVideoSource.dataset.name || '';
    layer.sourceUrl = activeVideoSource.src;
    layer.quad = fullPhotoQuad(activeVideoSource);
    releaseUnusedSource(previous);
    if (isVideo(previous)) toast(`${WALL_NAMES[wall]} transferred to ${layer.name}`);
  } else if (previous === activeVideoSource) {
    layer.img = null;
    layer.name = '';
    layer.sourceUrl = null;
    layer.quad = null;
  }
  renderWallChips();
  renderVideoAreas();
  updateSnapButton();
  requestRender();
}

async function onPhotoChosen(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const videoFile = file.type.startsWith('video/');
  const img = videoFile ? document.createElement('video') : new Image();
  let loaded = false;
  if (videoFile) {
    img.muted = true;
    img.loop = true;
    img.playsInline = true;
    img.preload = 'auto';
    img.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
    document.body.appendChild(img);
    videoFiles.set(img, file);
  }
  await new Promise((resolve, reject) => {
    if (videoFile) {
      img.addEventListener('loadeddata', resolve, { once: true });
      img.addEventListener('error', reject, { once: true });
    } else {
      img.onload = resolve;
      img.onerror = reject;
    }
    img.src = url;
  }).then(() => {
    loaded = true;
  }).catch(() => toast(`Could not load that ${videoFile ? 'video' : 'image'}`));
  if (!loaded || !sourceWidth(img)) {
    if (videoFile) img.remove();
    URL.revokeObjectURL(url);
    return;
  }
  const layer = ensureLayer(selectedWall);
  const previous = layer.img;
  layer.img = img;
  layer.name = file.name;
  layer.sourceUrl = url;
  layer.quad = fullPhotoQuad(img);
  releaseUnusedSource(previous);
  if (videoFile) {
    const previousVideo = activeVideoSource;
    img.dataset.name = file.name;
    activeVideoSource = img;
    releaseUnusedSource(previousVideo);
    if (playing) syncPlayback();
  }
  renderWallChips();
  renderVideoAreas();
  updateSnapButton();
  requestRender();
  toast(`${videoFile ? 'Video' : 'Photo'} loaded — drag the corners to isolate the ${WALL_NAMES[selectedWall]} wall`);
}

/* ------------- Save ------------- */

function panoBlob() {
  return new Promise((resolve) => panoCanvas().toBlob(resolve, 'image/jpeg', 0.92));
}

async function videoPanoBlob() {
  const videos = videoSources();
  const previousTimes = videos.map((video) => video.currentTime);
  for (const video of videos) video.pause();
  let lastPercent = -1;
  try {
    // Loaded on demand: the encoder/muxer is only needed for video exports.
    const { renderPanoVideo } = await import('./panovideo.js');
    return await renderPanoVideo({
      canvas: panoCanvas(),
      sources: videos.map((video) => ({ video, file: videoFiles.get(video) })),
      drawFrame: (frames) => {
        exportFrames = frames;
        try {
          renderPano();
        } finally {
          exportFrames = null;
        }
      },
      onProgress: (fraction) => {
        const percent = Math.floor(fraction * 100);
        if (percent === lastPercent) return;
        lastPercent = percent;
        setExportStatus(`Rendering 360° video… ${percent}%`);
        toast(exportStatus);
      },
    });
  } finally {
    videos.forEach((video, index) => {
      if (video.currentTime === previousTimes[index]) return;
      video.addEventListener('seeked', requestRender, { once: true });
      video.currentTime = previousTimes[index];
    });
    requestRender();
  }
}

async function buildPanoramaOutput(action) {
  if (saving) return null;
  saving = true;
  const videoOutput = hasVideoLayers();
  const baseName = (el('builder-name').value.trim() || 'panorama').replace(/\.(jpg|jpeg|png|webm|mp4)$/i, '');
  const controls = [el('builder-save'), el('builder-export'), el('builder-add-scene')];
  controls.forEach((button) => { button.disabled = true; });
  setPlaying(false);
  try {
    if (videoOutput) {
      setExportStatus('Rendering 360° video…');
      toast('Rendering 360° video — keep this tab open…');
    }
    const { blob, warnings = [] } = videoOutput ? await videoPanoBlob() : { blob: await panoBlob() };
    const extension = videoOutput ? '.mp4' : '.jpg';
    const result = await action({ blob, name: baseName + extension, videoOutput });
    if (warnings.length) toast(`Saved, but ${warnings.join('; ')}`);
    return result;
  } catch (error) {
    toast(error instanceof Error ? error.message : 'Could not create the panorama');
    return null;
  } finally {
    saving = false;
    setExportStatus('');
    controls.forEach((button) => { button.disabled = false; });
  }
}

async function saveToMedia() {
  return buildPanoramaOutput(async ({ blob, name }) => {
    const m = await media.addBlob(name, blob);
    toast(`Panorama saved to media as “${name}”`);
    return m;
  });
}

async function exportPanorama() {
  return buildPanoramaOutput(({ blob, name, videoOutput }) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
    toast(`360° ${videoOutput ? 'video' : 'image'} exported as “${name}”`);
    return name;
  });
}

async function saveAndAddScene() {
  const m = await saveToMedia();
  if (!m) return;
  const scene = useAsScene(m);
  // closeBuilder() restores state.currentSceneId — point it at the new scene.
  state.currentSceneId = scene.id;
  closeBuilder();
}

/* ------------- Open / close ------------- */

export function initBuilder(h = {}) {
  handlers = { ...handlers, ...h };
  panoCtx = panoCanvas().getContext('2d');
  gratCtx = el('builder-overlay').getContext('2d');
  photoCtx = el('photo-canvas').getContext('2d');
  photoOverlayCtx = el('photo-overlay').getContext('2d');

  el('builder-close').addEventListener('click', () => {
    if (saving) {
      toast('Please wait for the video panorama to finish recording');
      return;
    }
    closeBuilder();
  });
  el('builder-minimize').addEventListener('click', () => setMinimized(true));
  el('builder-restore').addEventListener('click', () => setMinimized(false));
  setExportStatus('');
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
  el('bw-sample-guide').addEventListener('click', () => {
    showingSampleGuide = !showingSampleGuide;
    el('bw-sample-guide').textContent = showingSampleGuide
      ? '↩ Back to editor'
      : '🗺️ Mapping example';
    requestRender();
  });
  for (const checkbox of el('bw-video-areas').querySelectorAll('input[type=checkbox]')) {
    checkbox.addEventListener('change', () => assignVideoArea(checkbox.value, checkbox.checked));
  }
  el('bw-snap-corners').addEventListener('click', snapAllSourceCorners);
  el('bw-auto-fit').addEventListener('click', autoFitPlacement);
  el('bw-pov').addEventListener('click', () => setPovMode(!povMode));
  el('bw-play').addEventListener('click', () => {
    if (saving) {
      toast('Please wait for the video panorama to finish recording');
      return;
    }
    setPlaying(!playing);
  });
  el('bw-sound').addEventListener('click', () => {
    soundOn = !soundOn;
    syncPlayback();
  });
  el('bw-reset').addEventListener('click', () => {
    const layer = layers[selectedWall];
    if (!layer) return;
    if (layer.img) layer.quad = fullPhotoQuad(layer.img);
    layer.sphereQuad = defaultSphereQuad(selectedWall, layer.width, layer.height, layer.distance);
    requestRender();
  });
  el('bw-remove').addEventListener('click', () => {
    const layer = layers[selectedWall];
    if (layer) {
      const previous = layer.img;
      layer.img = null;
      layer.quad = null;
      layer.sourceUrl = null;
      releaseUnusedSource(previous);
    }
    renderWallChips();
    renderVideoAreas();
    updateSnapButton();
    requestRender();
  });
  el('builder-save').addEventListener('click', saveToMedia);
  el('builder-export').addEventListener('click', exportPanorama);
  el('builder-add-scene').addEventListener('click', saveAndAddScene);

  const overlay = el('photo-overlay');
  overlay.addEventListener('pointerdown', onPointerDown);
  overlay.addEventListener('pointermove', onPointerMove);
  overlay.addEventListener('pointerup', onPointerUp);
  overlay.addEventListener('pointercancel', onPointerUp);

  const panoOverlay = el('builder-overlay');
  panoOverlay.addEventListener('pointerdown', onPanoPointerDown);
  panoOverlay.addEventListener('pointermove', onPanoPointerMove);
  panoOverlay.addEventListener('pointerup', onPanoPointerUp);
  panoOverlay.addEventListener('pointercancel', onPanoPointerUp);
}

export function openBuilder() {
  if (active) return;
  active = true;
  el('builder').classList.remove('hidden');
  document.body.classList.add('builder-active');
  ensureLayer(selectedWall);
  selectWall(selectedWall);
  playing = false;
  for (const video of videoSources()) {
    video.loop = true;
    video.pause();
  }
  updatePlaybackControls();
  renderPhoto();
  renderPano();
  renderGraticule();
  updateSnapButton();
  attachLive();
  renderPano(); // first texture update after attach
}

export function closeBuilder() {
  if (!active || saving) return;
  active = false;
  el('builder').classList.add('hidden');
  document.body.classList.remove('builder-active');
  playing = false;
  for (const video of videoSources()) video.pause();
  setMinimized(false);
  setPovMode(false);
  detachLive();
  handlers.onClose();
}

export function isBuilderOpen() {
  return active;
}
