import 'aframe';
import './components/hotspot.js';

import { state, loadTour } from './state.js';
import { initSceneManager, loadScene } from './scene.js';
import * as ui from './ui.js';
import { initEditor, editor, selectHotspot } from './editor.js';

function onHotspotClick(hotspot) {
  if (editor.active) {
    selectHotspot(hotspot);
    return;
  }
  if (hotspot.type === 'nav') {
    loadScene(hotspot.target);
  } else {
    ui.openPopup(hotspot);
  }
}

async function start() {
  const tour = await loadTour();

  initSceneManager({
    onHotspotClick,
    onSceneChanged: (scene) => ui.setCurrentScene(scene),
  });
  ui.initUI({ onSelectScene: (id) => loadScene(id) });
  ui.buildSceneList();
  initEditor();

  await loadScene(tour.start || tour.scenes[0].id, { instant: true });

  if (state.loadedFromDraft) {
    ui.toast('Loaded local edits — use Reset in the editor to discard');
  }
}

const sceneEl = document.querySelector('a-scene');
if (sceneEl.hasLoaded) {
  start();
} else {
  sceneEl.addEventListener('loaded', start, { once: true });
}
