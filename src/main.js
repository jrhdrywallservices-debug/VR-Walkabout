import 'aframe';
import './components/hotspot.js';

import { state, loadTour } from './state.js';
import { hotspotMedia, initSceneManager, loadScene, refreshHotspots, setHotspotVisible } from './scene.js';
import * as ui from './ui.js';
import { getAction, safeUrl } from './actions.js';
import { initEditor, refreshEditorScene, showEditorStage } from './editor.js';
import { initMedia } from './media.js';
import { initDashboard, openDashboard } from './dashboard.js';
import { initBuilder, openBuilder } from './panobuilder.js';
import { sound } from './sound.js';
import { initZoom, resetZoom } from './zoom.js';

const isPreviewing = () => document.body.classList.contains('preview-mode');

function onHotspotEvent(hotspot, trigger) {
  // Only a click may act while the 2D editor is in front of the 3D view;
  // otherwise a video ending in the background would e.g. switch panorama.
  if (trigger !== 'click' && !isPreviewing()) return;
  runAction(hotspot, getAction(hotspot, trigger));
}

// Entering or leaving the 3D viewer: it always starts from the tour's initial
// state (videos from the start, hotspots hidden or shown as authored, no
// zoom), and hotspot videos are only heard while it is showing.
function setPreviewing(previewing) {
  document.body.classList.toggle('preview-mode', previewing);
  document.getElementById('btn-preview-3d').textContent = previewing
    ? '← Back to 2D editor'
    : 'Preview in 3D';
  sound.enabled = previewing;
  resetZoom();
  if (previewing) refreshHotspots();
}

function runAction(hotspot, action) {
  const targetId = action.hotspot || hotspot.id;
  switch (action.do) {
    case 'popup':
      ui.openPopup(hotspot, { onEnded: () => onHotspotEvent(hotspot, 'end') });
      break;
    case 'nav':
      ui.closePopup();
      loadScene(action.target);
      break;
    case 'link':
      openLink(action.url);
      break;
    case 'toggleMedia':
      hotspotMedia(targetId)?.toggleMedia();
      break;
    case 'restartMedia':
      hotspotMedia(targetId)?.restartMedia();
      break;
    case 'show':
      setHotspotVisible(targetId, true);
      break;
    case 'hide':
      setHotspotVisible(targetId, false);
      break;
    case 'closePopup':
      ui.closePopup();
      break;
  }
}

function openLink(url) {
  const href = safeUrl(url);
  if (!href) {
    ui.toast('This hotspot has no valid web link');
    return;
  }
  const opened = window.open(href, '_blank');
  if (opened) opened.opener = null;
  else ui.toast('The browser blocked the link');
}

function reloadTour() {
  const start = state.tour.start && state.tour.scenes.some((s) => s.id === state.tour.start)
    ? state.tour.start
    : state.tour.scenes[0]?.id;
  if (start) loadScene(start, { instant: true });
}

// Stages: 'gallery' (Media Center), 'panorama' and 'hotspots' (2D editing).
export function setWorkspaceStage(stage) {
  const el = (id) => document.getElementById(id);
  const editing = stage === 'panorama' || stage === 'hotspots';
  document.body.dataset.stage = stage;
  setPreviewing(false);
  document.querySelectorAll('#workspace-steps button').forEach((button) => {
    button.classList.toggle('active', button.dataset.stage === stage);
  });
  el('dashboard').classList.toggle('hidden', stage !== 'gallery');
  for (const id of ['editor-panel', 'hotspot-2d-editor', 'workspace-steps', 'btn-next-stage']) {
    el(id).classList.toggle('hidden', !editing);
  }
  el('btn-next-stage').textContent = stage === 'panorama' ? 'Add hotspots →' : 'Export project →';
  if (stage === 'gallery') openDashboard();
  showEditorStage(stage);
}

async function start() {
  await initMedia();
  const tour = await loadTour();

  initSceneManager({
    onHotspotEvent,
    onSceneChanged: (scene) => {
      resetZoom();
      ui.setCurrentScene(scene);
      refreshEditorScene();
    },
  });
  ui.initUI({ onSelectScene: (id) => loadScene(id) });
  ui.buildSceneList();
  initEditor({
    onPanoramaChanged: async (scene) => {
      ui.buildSceneList();
      await loadScene(scene.id, { instant: true });
    },
  });
  initDashboard({
    onTourReplaced: reloadTour,
    onOpenBuilder: openBuilder,
    onEditScene: async (scene) => {
      await loadScene(scene.id, { instant: true });
      setWorkspaceStage('panorama');
    },
  });
  initBuilder({ onClose: () => setWorkspaceStage('gallery') });

  await loadScene(tour.start || tour.scenes[0].id, { instant: true });
  document.getElementById('btn-next-stage').addEventListener('click', () => {
    const stage = document.body.dataset.stage === 'panorama' ? 'hotspots' : 'publish';
    if (stage === 'publish') {
      document.getElementById('btn-export').click();
      setWorkspaceStage('hotspots');
      return;
    }
    setWorkspaceStage(stage);
  });
  document.querySelectorAll('#workspace-steps button').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.stage === 'publish') {
        document.getElementById('btn-export').click();
        return;
      }
      setWorkspaceStage(button.dataset.stage);
    });
  });
  document.getElementById('btn-dashboard').addEventListener('click', () => {
    setWorkspaceStage('gallery');
  });
  document.getElementById('btn-preview-3d').addEventListener('click', () => {
    setPreviewing(!isPreviewing());
  });
  initZoom();
  setWorkspaceStage('gallery');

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
