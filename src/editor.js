// Editor mode: click the panorama to place hotspots, click hotspots to
// edit properties, reposition/delete, export the tour as JSON.

import { state, getScene, saveDraft, clearDraft, uid, exportTour } from './state.js';
import { pointToYawPitch } from './util.js';
import { refreshHotspots } from './scene.js';
import { toast } from './ui.js';

export const editor = {
  active: false,
  selected: null,
  repositioning: false,
};

const panel = () => document.getElementById('editor-panel');
const form = () => document.getElementById('hotspot-form');

function currentScene() {
  return getScene(state.currentSceneId);
}

function refreshRaycaster() {
  document.querySelector('a-scene')?.components?.raycaster?.refreshObjects();
}

export function initEditor() {
  document.getElementById('btn-editor').addEventListener('click', toggleEditor);
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() === 'e' && !isTyping(e) && !overlayOpen()) toggleEditor();
  });

  for (const id of ['pano-sky', 'pano-video']) {
    document.getElementById(id).addEventListener('click', onPanoClick);
  }

  form().addEventListener('submit', onFormSubmit);
  form().querySelector('[name=type]').addEventListener('change', (e) => {
    form().dataset.type = e.target.value;
  });
  document.getElementById('btn-reposition').addEventListener('click', () => {
    editor.repositioning = true;
    toast('Click the panorama to move the hotspot');
  });
  document.getElementById('btn-delete').addEventListener('click', onDelete);
  document.getElementById('btn-export').addEventListener('click', exportTour);
  document.getElementById('btn-reset').addEventListener('click', () => {
    clearDraft();
    location.reload();
  });
}

function isTyping(e) {
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
}

function overlayOpen() {
  return (
    !document.getElementById('dashboard').classList.contains('hidden') ||
    !document.getElementById('builder').classList.contains('hidden')
  );
}

export function toggleEditor() {
  editor.active = !editor.active;
  editor.selected = null;
  editor.repositioning = false;
  document.body.classList.toggle('editor-active', editor.active);
  panel().classList.toggle('hidden', !editor.active);
  form().classList.add('hidden');
  document.getElementById('btn-editor').textContent = editor.active ? '✔ Done' : '✏️ Edit';

  // Make panoramas raycastable only while editing.
  for (const id of ['pano-sky', 'pano-video']) {
    document.getElementById(id).classList.toggle('clickable', editor.active);
  }
  refreshRaycaster();
  if (editor.active) toast('Editor on — click the panorama to add a hotspot');
}

function onPanoClick(evt) {
  if (!editor.active) return;
  const point = evt.detail?.intersection?.point;
  if (!point) return;
  const { yaw, pitch } = pointToYawPitch(point);
  const scene = currentScene();
  if (!scene) return;

  if (editor.repositioning && editor.selected) {
    editor.selected.yaw = Math.round(yaw * 10) / 10;
    editor.selected.pitch = Math.round(pitch * 10) / 10;
    editor.repositioning = false;
    commit('Hotspot moved');
    return;
  }

  const otherScene = state.tour.scenes.find((s) => s.id !== scene.id);
  const hotspot = {
    id: uid(),
    type: 'nav',
    target: otherScene ? otherScene.id : scene.id,
    yaw: Math.round(yaw * 10) / 10,
    pitch: Math.round(pitch * 10) / 10,
    label: 'New hotspot',
  };
  scene.hotspots = scene.hotspots || [];
  scene.hotspots.push(hotspot);
  commit('Hotspot added');
  selectHotspot(hotspot);
}

export function selectHotspot(hotspot) {
  editor.selected = hotspot;
  editor.repositioning = false;
  const f = form();
  f.classList.remove('hidden');
  f.dataset.type = hotspot.type;
  document.getElementById('form-heading').textContent = `Hotspot ${hotspot.id}`;

  populateTargets();
  f.elements.type.value = hotspot.type;
  f.elements.label.value = hotspot.label || '';
  f.elements.target.value = hotspot.target || '';
  f.elements.mediaKind.value = hotspot.media?.kind || 'none';
  f.elements.mediaSrc.value = hotspot.media?.src || '';
  f.elements.text.value = hotspot.text || '';
}

function populateTargets() {
  const select = form().elements.target;
  select.innerHTML = '';
  for (const scene of state.tour.scenes) {
    const opt = document.createElement('option');
    opt.value = scene.id;
    opt.textContent = scene.name;
    select.appendChild(opt);
  }
}

function onFormSubmit(evt) {
  evt.preventDefault();
  const h = editor.selected;
  if (!h) return;
  const f = form();
  h.type = f.elements.type.value;
  h.label = f.elements.label.value.trim();
  if (h.type === 'nav') {
    h.target = f.elements.target.value;
    delete h.media;
    delete h.text;
  } else {
    delete h.target;
    h.text = f.elements.text.value.trim();
    const kind = f.elements.mediaKind.value;
    const src = f.elements.mediaSrc.value.trim();
    if (kind !== 'none' && src) {
      h.media = { kind, src };
    } else {
      delete h.media;
    }
  }
  commit('Hotspot saved');
}

function onDelete() {
  const scene = currentScene();
  const h = editor.selected;
  if (!scene || !h) return;
  scene.hotspots = scene.hotspots.filter((x) => x.id !== h.id);
  editor.selected = null;
  form().classList.add('hidden');
  commit('Hotspot deleted');
}

function commit(message) {
  saveDraft();
  refreshHotspots();
  refreshRaycaster();
  toast(message);
}
