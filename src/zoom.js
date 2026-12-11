// Zoom for the 3D view (the viewer and the Create Panorama live view): the
// mouse wheel, a two-finger pinch and the on-screen buttons change the camera
// zoom. The point under the pointer stays put while zooming, and dragging is
// slowed to match, so the panorama keeps following the pointer when zoomed in.

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 5;
const BUTTON_STEP = 1.25;
const WHEEL_SPEED = 0.0015;
const WHEEL_LINE_PX = 33;
const MAX_PITCH = Math.PI / 2;

let zoom = 1;
let pinch = null; // finger distance and zoom when the pinch started
let lastLook = null; // look-controls angles after the previous drag step

const sceneEl = () => document.querySelector('a-scene');
const cameraEl = () => document.getElementById('camera');
const inBuilder = () => document.body.classList.contains('builder-active');
const isActive = () => inBuilder() || document.body.classList.contains('preview-mode');
const lookAngles = () => {
  const look = cameraEl().components['look-controls'];
  return look ? { yaw: look.yawObject.rotation, pitch: look.pitchObject.rotation } : null;
};

export function initZoom() {
  const canvas = sceneEl().canvas;
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('touchstart', onTouchStart, { passive: true });
  canvas.addEventListener('touchmove', onPinchMove, { passive: false });
  canvas.addEventListener('touchend', onTouchEnd);
  canvas.addEventListener('touchcancel', onTouchEnd);
  canvas.addEventListener('mousedown', rememberLook);
  // Registered after look-controls' own listeners, so these see its result.
  window.addEventListener('mousemove', slowDrag);
  window.addEventListener('touchmove', slowDrag, { passive: true });

  document.getElementById('zoom-in').addEventListener('click', () => setZoom(zoom * BUTTON_STEP, viewCentre()));
  document.getElementById('zoom-out').addEventListener('click', () => setZoom(zoom / BUTTON_STEP, viewCentre()));
  document.getElementById('zoom-reset').addEventListener('click', () => setZoom(1, viewCentre()));
}

// `anchor` is the window position that should keep showing the same spot.
export function setZoom(value, anchor = null) {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
  if (anchor) turnToKeep(anchor, zoom, next);
  zoom = next;
  cameraEl().setAttribute('camera', 'zoom', zoom);
  document.getElementById('zoom-reset').textContent = `${Math.round(zoom * 100)}%`;
}

export function resetZoom() {
  setZoom(1);
}

// Centre of the part of the 3D view that no side panel covers.
function viewCentre() {
  const pane = inBuilder() ? document.getElementById('builder-right') : sceneEl().canvas;
  const rect = pane.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

// Zooming scales the view around its centre; turn the camera so the spot
// under the anchor is still under it afterwards.
function turnToKeep(anchor, from, to) {
  const camera = sceneEl().camera;
  const look = lookAngles();
  if (!camera || !look || from === to) return;
  const rect = sceneEl().canvas.getBoundingClientRect();
  const spread = Math.tan(camera.fov * Math.PI / 360);
  const x = (((anchor.x - rect.left) / rect.width) * 2 - 1) * spread * camera.aspect;
  const y = (1 - ((anchor.y - rect.top) / rect.height) * 2) * spread;
  // Direction of the anchor's ray at a zoom level with the camera pitched up
  // by `pitch`, relative to the camera's current heading.
  const ray = (level, pitch) => {
    const length = Math.hypot(x / level, y / level, 1);
    return [
      x / level / length,
      (y / level * Math.cos(pitch) + Math.sin(pitch)) / length,
      (y / level * Math.sin(pitch) - Math.cos(pitch)) / length,
    ];
  };
  const pitch = cameraEl().object3D.rotation.x;
  const spot = ray(from, pitch);
  // Pitch that puts the spot at the anchor's height, then the heading that
  // puts it at the anchor's horizontal position.
  const height = spot[1] * Math.hypot(x / to, y / to, 1) / Math.hypot(y / to, 1);
  const newPitch = Math.asin(Math.max(-1, Math.min(1, height))) - Math.atan(y / to);
  const aimed = ray(to, newPitch);
  const turn = Math.atan2(spot[0], spot[2]) - Math.atan2(aimed[0], aimed[2]);
  look.yaw.y += Math.atan2(Math.sin(turn), Math.cos(turn));
  look.pitch.x = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, look.pitch.x + newPitch - pitch));
  if (lastLook) rememberLook();
}

function onWheel(event) {
  if (!isActive()) return;
  event.preventDefault();
  const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * WHEEL_LINE_PX : event.deltaY;
  setZoom(zoom * Math.exp(-delta * WHEEL_SPEED), { x: event.clientX, y: event.clientY });
}

const fingerDistance = (touches) =>
  Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

function onTouchStart(event) {
  rememberLook();
  pinch = isActive() && event.touches.length === 2
    ? { distance: fingerDistance(event.touches) || 1, zoom }
    : null;
}

function onPinchMove(event) {
  if (!pinch || event.touches.length !== 2) return;
  event.preventDefault();
  const [a, b] = event.touches;
  setZoom(pinch.zoom * fingerDistance(event.touches) / pinch.distance, {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
  });
}

function onTouchEnd() {
  pinch = null;
}

function rememberLook() {
  const look = lookAngles();
  lastLook = look && { yaw: look.yaw.y, pitch: look.pitch.x };
}

// look-controls turns the camera by a fixed angle per pixel; divide the step
// it just took by the zoom.
function slowDrag() {
  const look = lookAngles();
  if (!look || !lastLook) return;
  if (zoom !== 1) {
    look.yaw.y = lastLook.yaw + (look.yaw.y - lastLook.yaw) / zoom;
    look.pitch.x = lastLook.pitch + (look.pitch.x - lastLook.pitch) / zoom;
  }
  lastLook = { yaw: look.yaw.y, pitch: look.pitch.x };
}
