// Panorama scene manager: loads image/video panoramas with a fade
// transition, spawns hotspot entities, applies the initial view direction.

import { state, getScene } from './state.js';
import { yawPitchToPosition } from './util.js';
import { resolveSrc } from './media.js';
import { isRegion } from './region.js';
import { keyOf } from './chromakey.js';

let handlers = { onHotspotEvent: () => {}, onSceneChanged: () => {} };
const hotspotEls = new Map(); // hotspot id → entity, for the hotspots currently shown
let fadeEl;
let videoEl = null;

const sky = () => document.getElementById('pano-sky');
const videoSphere = () => document.getElementById('pano-video');
const hotspotRoot = () => document.getElementById('hotspot-root');
const rig = () => document.getElementById('camera-rig');

export function initSceneManager(h) {
  handlers = { ...handlers, ...h };
  fadeEl = document.createElement('div');
  fadeEl.id = 'fade';
  document.body.appendChild(fadeEl);
}

function fade(toBlack) {
  return new Promise((resolve) => {
    fadeEl.classList.toggle('on', toBlack);
    setTimeout(resolve, 320);
  });
}

function preloadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(src);
    img.onerror = reject;
    img.src = src;
  });
}

function ensureVideoEl() {
  if (videoEl) return videoEl;
  videoEl = document.createElement('video');
  videoEl.id = 'pano-video-src';
  videoEl.setAttribute('crossorigin', 'anonymous');
  videoEl.setAttribute('playsinline', '');
  videoEl.setAttribute('webkit-playsinline', '');
  videoEl.loop = true;
  videoEl.muted = true;
  document.getElementById('assets').appendChild(videoEl);
  return videoEl;
}

async function showImagePano(src) {
  const resolved = resolveSrc(src);
  try {
    await preloadImage(resolved);
  } catch {
    console.warn('Panorama failed to load:', src);
  }
  if (videoEl) videoEl.pause();
  videoSphere().setAttribute('visible', false);
  const s = sky();
  s.setAttribute('visible', true);
  s.setAttribute('color', '#ffffff');
  s.setAttribute('src', resolved);
}

function showVideoPano(src) {
  const v = ensureVideoEl();
  if (v.dataset.srcRef !== src) {
    v.src = resolveSrc(src);
    v.dataset.srcRef = src;
  }
  sky().setAttribute('visible', false);
  const vs = videoSphere();
  vs.setAttribute('src', '#pano-video-src');
  vs.setAttribute('visible', true);
  const playPromise = v.play();
  if (playPromise) {
    playPromise.catch(() => {
      // Autoplay blocked: retry on the next user interaction.
      const resume = () => {
        v.play().catch(() => {});
        window.removeEventListener('pointerdown', resume);
      };
      window.addEventListener('pointerdown', resume);
    });
  }
}

function addHotspot(hotspot) {
  const el = document.createElement('a-entity');
  const region = isRegion(hotspot);
  const key = keyOf(hotspot);
  // Regions are built around the world origin, where the panorama sphere is centred.
  const pos = region ? { x: 0, y: 0, z: 0 } : yawPitchToPosition(hotspot.yaw, hotspot.pitch);
  el.setAttribute('position', `${pos.x} ${pos.y} ${pos.z}`);
  el.setAttribute('hotspot', {
    type: hotspot.type,
    label: hotspot.label || '',
    points: region ? JSON.stringify(hotspot.points) : '',
    mediaKind: hotspot.media?.kind || 'none',
    mediaSrc: hotspot.media?.src ? resolveSrc(hotspot.media.src) : '',
    mediaOpacity: hotspot.mediaOpacity ?? 1,
    mediaRotation: hotspot.mediaRotation || 0,
    mediaLoop: hotspot.mediaLoop !== false,
    mediaAutoplay: hotspot.mediaAutoplay !== false,
    mediaSound: hotspot.mediaSound || 'smart',
    mediaKey: !!hotspot.mediaKey,
    mediaKeyColor: key.color,
    mediaKeyTolerance: key.tolerance,
    mediaKeySoftness: key.softness,
    outline: hotspot.outline || 'hover',
    showLabel: !!hotspot.showLabel,
  });
  el.dataset.hotspotId = hotspot.id;
  el.addEventListener('click', (evt) => {
    evt.stopPropagation();
    handlers.onHotspotEvent(hotspot, 'click');
  });
  el.addEventListener('mouseenter', () => handlers.onHotspotEvent(hotspot, 'hover'));
  el.addEventListener('mediaended', () => handlers.onHotspotEvent(hotspot, 'end'));
  hotspotRoot().appendChild(el);
  hotspotEls.set(hotspot.id, el);
}

export function renderHotspots(scene) {
  const root = hotspotRoot();
  while (root.firstChild) root.removeChild(root.firstChild);
  hotspotEls.clear();
  for (const hotspot of scene.hotspots || []) {
    if (!hotspot.hidden) addHotspot(hotspot);
  }
}

// Shows or hides a hotspot of the current panorama until it is next rendered.
export function setHotspotVisible(id, visible) {
  const hotspot = getScene(state.currentSceneId)?.hotspots?.find((item) => item.id === id);
  const el = hotspotEls.get(id);
  if (!hotspot || visible === !!el) return;
  if (visible) {
    addHotspot(hotspot);
  } else {
    el.remove();
    hotspotEls.delete(id);
  }
}

// The hotspot component of a visible hotspot, for controlling its video.
export function hotspotMedia(id) {
  return hotspotEls.get(id)?.components?.hotspot || null;
}

export function refreshHotspots() {
  const scene = getScene(state.currentSceneId);
  if (scene) renderHotspots(scene);
}

export async function loadScene(id, { instant = false } = {}) {
  const scene = getScene(id);
  if (!scene) {
    console.warn('Unknown scene:', id);
    return;
  }

  if (!instant) await fade(true);

  if (scene.type === 'video') {
    showVideoPano(scene.src);
  } else {
    await showImagePano(scene.src);
  }

  state.currentSceneId = id;
  renderHotspots(scene);
  rig().setAttribute('rotation', `0 ${scene.initialYaw || 0} 0`);
  handlers.onSceneChanged(scene);

  await fade(false);
}
