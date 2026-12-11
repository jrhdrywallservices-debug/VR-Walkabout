// Standalone player: the 3D viewer on its own, playing the project that the
// export wrote into the page (see exportPlayer in dashboard.js).

import './aframe.js';
import './components/hotspot.js';
import './style.css';

import { state } from './state.js';
import { initSceneManager, loadScene } from './scene.js';
import * as ui from './ui.js';
import { getAction } from './actions.js';
import { runAction } from './runaction.js';
import { addEmbedded } from './media.js';
import { sound } from './sound.js';
import { initZoom, resetZoom } from './zoom.js';

const BASE64_STEP = 1 << 20; // a multiple of 4, so every piece decodes on its own

// Decoded piece by piece so a large video never has to fit in one string.
function decodeBase64(text, type) {
  const parts = [];
  for (let start = 0; start < text.length; start += BASE64_STEP) {
    const binary = atob(text.slice(start, start + BASE64_STEP));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    parts.push(bytes);
  }
  return new Blob(parts, { type });
}

function onHotspotEvent(hotspot, trigger) {
  runAction(hotspot, getAction(hotspot, trigger), onHotspotEvent);
}

async function start() {
  const project = JSON.parse(document.getElementById('player-project').textContent);
  project.media.forEach((type, index) => {
    const el = document.getElementById(`player-media-${index}`);
    addEmbedded(String(index), decodeBase64(el.textContent, type));
    el.remove();
  });

  const { tour } = project;
  state.tour = tour;
  document.title = project.name;
  sound.enabled = true;

  initSceneManager({
    onHotspotEvent,
    onSceneChanged: (scene) => {
      resetZoom();
      ui.setCurrentScene(scene);
    },
  });
  ui.initUI({ onSelectScene: (id) => loadScene(id) });
  ui.buildSceneList();
  document.getElementById('scene-list').classList.toggle('hidden', tour.scenes.length < 2);
  initZoom();

  const first = tour.scenes.some((scene) => scene.id === tour.start) ? tour.start : tour.scenes[0]?.id;
  if (first) await loadScene(first, { instant: true });
}

const sceneEl = document.querySelector('a-scene');
if (sceneEl.hasLoaded) {
  start();
} else {
  sceneEl.addEventListener('loaded', start, { once: true });
}
