// 2D hotspot map: the flat panorama with every hotspot of the scene drawn on
// it. Regions are created by clicking their corners, and hotspots are
// selected, moved and reshaped here. Region edges are drawn as great-circle
// arcs, so they curve exactly like straight edges do in the panorama.

import { anglesToMap, arc, centroid, dirToAngles, isRegion, mapToAngles, orderCorners } from './region.js';

const CORNERS = 4;
const HANDLE_RADIUS = 7;
const HIT_RADIUS = 12;
const MARKER_RADIUS = 9;
const DRAG_THRESHOLD = 3;
const COLORS = { nav: '56, 169, 255', info: '255, 182, 77' };
const CARDINALS = [[0, 'Back'], [0.25, 'Left'], [0.5, 'Front'], [0.75, 'Right']];

let viewport;
let content;
let canvas;
let ctx;
let handlers = {
  onSelect: () => {},
  onCreate: () => {},
  onCommit: () => {},
  onDrawingChange: () => {},
};
let hotspots = [];
let selected = null;
let drawing = null; // corners placed so far while creating a region
let cursor = null; // map position of the pointer while drawing
let drag = null;
let zoom = 1;
let grid = true;
let interactive = false;

export function initHotspotMap(h) {
  handlers = { ...handlers, ...h };
  viewport = document.getElementById('hotspot-map-viewport');
  content = document.getElementById('hotspot-map-content');
  canvas = document.getElementById('hotspot-map-overlay');
  ctx = canvas.getContext('2d');
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('pointerleave', () => {
    if (!cursor) return;
    cursor = null;
    render();
  });
  new ResizeObserver(layout).observe(viewport);
}

export function setMapHotspots(list, selection = null) {
  hotspots = list;
  selected = selection;
  render();
}

export function setMapSelection(hotspot) {
  selected = hotspot;
  render();
}

export function setMapInteractive(value) {
  interactive = value;
  if (!value) stopDrawing();
  canvas.style.pointerEvents = value ? 'auto' : 'none';
  render();
}

export function setMapZoom(value) {
  zoom = value;
  layout();
}

export function setMapGrid(value) {
  grid = value;
  render();
}

export const isDrawing = () => !!drawing;

export function startDrawing() {
  drawing = [];
  cursor = null;
  handlers.onDrawingChange(0);
  render();
}

export function stopDrawing() {
  if (!drawing) return;
  drawing = null;
  cursor = null;
  handlers.onDrawingChange(-1);
  render();
}

// Fits the whole panorama (2:1) inside the viewport, then applies the zoom.
function layout() {
  const width = Math.floor(Math.min(viewport.clientWidth, viewport.clientHeight * 2) * zoom);
  if (!(width > 0)) return;
  const height = Math.round(width / 2);
  content.style.width = `${width}px`;
  content.style.height = `${height}px`;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  render();
}

export const renderMap = () => render();

/* ---------------- Geometry in map space ---------------- */

const size = () => ({ w: content.clientWidth, h: content.clientHeight });

function pointerPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}

// Map positions along consecutive arcs, with x kept continuous across the seam.
function arcPath(points, closed) {
  const out = [];
  const edges = closed ? points.length : points.length - 1;
  for (let i = 0; i < edges; i++) {
    const samples = arc(points[i], points[(i + 1) % points.length], 20);
    for (const d of closed || i < edges - 1 ? samples.slice(0, -1) : samples) {
      const m = anglesToMap(dirToAngles(d));
      if (out.length) m.x -= Math.round(m.x - out[out.length - 1].x);
      out.push(m);
    }
  }
  return out;
}

// The path may hang over the left or right edge; these shifts bring every
// visible copy back into the 0..1 image.
function shiftsFor(path) {
  const xs = path.map((p) => p.x);
  const min = Math.min(...xs);
  const max = Math.max(...xs);
  return [-1, 0, 1].filter((shift) => max + shift >= 0 && min + shift <= 1);
}

function insidePath(path, point) {
  let inside = false;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const a = path[i];
    const b = path[j];
    if ((a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function distancePx(a, b) {
  const { w, h } = size();
  let dx = Math.abs(a.x - b.x);
  dx = Math.min(dx, 1 - dx);
  return Math.hypot(dx * w, (a.y - b.y) * h);
}

function hitCorner(hotspot, point) {
  let best = -1;
  let bestDistance = HIT_RADIUS;
  hotspot.points.forEach((corner, index) => {
    const distance = distancePx(anglesToMap(corner), point);
    if (distance <= bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

function hitHotspot(point) {
  for (let i = hotspots.length - 1; i >= 0; i--) {
    const hotspot = hotspots[i];
    if (!isRegion(hotspot) && distancePx(anglesToMap(hotspot), point) <= HIT_RADIUS) return hotspot;
  }
  for (let i = hotspots.length - 1; i >= 0; i--) {
    const hotspot = hotspots[i];
    if (!isRegion(hotspot)) continue;
    const path = arcPath(hotspot.points, true);
    if (shiftsFor(path).some((shift) => insidePath(path, { x: point.x - shift, y: point.y }))) return hotspot;
  }
  return null;
}

/* ---------------- Pointer interaction ---------------- */

function onPointerDown(event) {
  if (!interactive || event.button !== 0) return;
  const point = pointerPoint(event);
  if (drawing) {
    addCorner(point);
    return;
  }
  const corner = selected && isRegion(selected) ? hitCorner(selected, point) : -1;
  if (corner >= 0) {
    drag = { kind: 'corner', index: corner, moved: true };
    canvas.setPointerCapture(event.pointerId);
    return;
  }
  const hit = hitHotspot(point);
  if (hit !== selected) handlers.onSelect(hit);
  if (!hit) return;
  drag = {
    kind: 'move',
    start: point,
    moved: false,
    original: isRegion(hit) ? hit.points.map(anglesToMap) : [anglesToMap(hit)],
  };
  canvas.setPointerCapture(event.pointerId);
}

function onPointerMove(event) {
  if (!interactive) return;
  const point = pointerPoint(event);
  if (drawing) {
    cursor = point;
    render();
    return;
  }
  if (!drag || !selected) {
    const overCorner = selected && isRegion(selected) && hitCorner(selected, point) >= 0;
    canvas.style.cursor = overCorner ? 'grab' : hitHotspot(point) ? 'pointer' : 'default';
    return;
  }
  if (drag.kind === 'corner') {
    selected.points[drag.index] = mapToAngles(point);
  } else {
    const { w, h } = size();
    const dx = point.x - drag.start.x;
    let dy = point.y - drag.start.y;
    if (!drag.moved && Math.hypot(dx * w, dy * h) < DRAG_THRESHOLD) return;
    drag.moved = true;
    // Keep the whole shape between the poles instead of squashing it.
    const ys = drag.original.map((p) => p.y);
    dy = Math.max(0.01 - Math.min(...ys), Math.min(0.99 - Math.max(...ys), dy));
    const moved = drag.original.map((p) => mapToAngles({ x: p.x + dx, y: p.y + dy }));
    if (isRegion(selected)) selected.points = moved;
    else Object.assign(selected, moved[0]);
  }
  if (isRegion(selected)) Object.assign(selected, { yaw: selected.points[0].yaw, pitch: selected.points[0].pitch });
  canvas.style.cursor = 'grabbing';
  render();
}

function onPointerUp(event) {
  if (!drag) return;
  const { moved } = drag;
  drag = null;
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  canvas.style.cursor = 'default';
  if (moved && selected) handlers.onCommit(selected);
}

function addCorner(point) {
  if (drawing.some((corner) => distancePx(anglesToMap(corner), point) < HIT_RADIUS)) return;
  drawing.push(mapToAngles(point));
  if (drawing.length < CORNERS) {
    handlers.onDrawingChange(drawing.length);
    render();
    return;
  }
  const points = orderCorners(drawing);
  drawing = null;
  cursor = null;
  handlers.onDrawingChange(-1);
  handlers.onCreate(points);
}

/* ---------------- Rendering ---------------- */

function tracePath(path, shift, closed) {
  const { w, h } = size();
  ctx.beginPath();
  path.forEach((p, i) => {
    const x = (p.x + shift) * w;
    const y = p.y * h;
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  });
  if (closed) ctx.closePath();
}

function drawLabel(text, x, y) {
  if (!text) return;
  ctx.font = '600 12px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(5, 8, 12, 0.85)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, x, y);
}

function drawHandle(point, active) {
  const { w, h } = size();
  ctx.beginPath();
  ctx.arc(point.x * w, point.y * h, HANDLE_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = active ? '#ffd166' : '#ffffff';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#0a0d12';
  ctx.stroke();
}

function drawGrid() {
  const { w, h } = size();
  ctx.lineWidth = 1;
  for (let i = 0; i <= 12; i++) {
    ctx.strokeStyle = i % 3 === 0 ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.1)';
    ctx.beginPath();
    ctx.moveTo((i / 12) * w, 0);
    ctx.lineTo((i / 12) * w, h);
    ctx.stroke();
  }
  for (let i = 1; i < 6; i++) {
    ctx.strokeStyle = i === 3 ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.1)';
    ctx.beginPath();
    ctx.moveTo(0, (i / 6) * h);
    ctx.lineTo(w, (i / 6) * h);
    ctx.stroke();
  }
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
  for (const [x, name] of CARDINALS) ctx.fillText(name, x * w + 5, 5);
}

function drawHotspot(hotspot) {
  const { w, h } = size();
  const color = COLORS[hotspot.type] || COLORS.nav;
  const active = hotspot === selected;
  const name = `${hotspot.media?.kind === 'video' ? '▶ ' : ''}${hotspot.label || ''}`;
  if (!isRegion(hotspot)) {
    const m = anglesToMap(hotspot);
    ctx.beginPath();
    ctx.arc(m.x * w, m.y * h, MARKER_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${color}, 0.95)`;
    ctx.fill();
    ctx.lineWidth = active ? 3 : 1.5;
    ctx.strokeStyle = active ? '#ffffff' : 'rgba(255, 255, 255, 0.7)';
    ctx.stroke();
    drawLabel(name, m.x * w, m.y * h + MARKER_RADIUS + 10);
    return;
  }
  const path = arcPath(hotspot.points, true);
  for (const shift of shiftsFor(path)) {
    tracePath(path, shift, true);
    ctx.fillStyle = `rgba(${color}, ${active ? 0.3 : 0.16})`;
    ctx.fill();
    ctx.lineWidth = active ? 3 : 2;
    ctx.strokeStyle = active ? '#ffffff' : `rgba(${color}, 0.95)`;
    ctx.stroke();
  }
  const centre = anglesToMap(centroid(hotspot.points));
  drawLabel(name, centre.x * w, centre.y * h);
  if (active) hotspot.points.forEach((corner, index) => drawHandle(anglesToMap(corner), drag?.index === index));
}

function drawDraft() {
  const corners = cursor ? [...drawing, mapToAngles(cursor)] : drawing;
  if (corners.length > 1) {
    const path = arcPath(corners, corners.length > 2);
    for (const shift of shiftsFor(path)) {
      tracePath(path, shift, corners.length > 2);
      ctx.fillStyle = 'rgba(255, 209, 102, 0.14)';
      if (corners.length > 2) ctx.fill();
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = '#ffd166';
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  for (const corner of drawing) drawHandle(anglesToMap(corner), true);
}

function render() {
  if (!ctx || !canvas.width) return;
  const ratio = canvas.width / (content.clientWidth || 1);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const { w, h } = size();
  ctx.clearRect(0, 0, w, h);
  if (grid) drawGrid();
  for (const hotspot of hotspots) if (hotspot !== selected) drawHotspot(hotspot);
  if (selected && hotspots.includes(selected)) drawHotspot(selected);
  if (drawing) drawDraft();
  if (drawing) canvas.style.cursor = 'crosshair';
  else if (canvas.style.cursor === 'crosshair') canvas.style.cursor = 'default';
}
