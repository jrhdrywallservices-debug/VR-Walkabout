// Editor: panorama settings and the hotspot workspace (2D map, hotspot list
// and properties panel). All editing happens on the flat panorama; the 3D
// view is only a preview.

import { state, getScene, saveDraft, clearDraft, uid, exportTour } from './state.js';
import { refreshHotspots } from './scene.js';
import { toast } from './ui.js';
import { addBlob, listMedia, mediaRef, resolveSrc } from './media.js';
import { isRegion } from './region.js';
import { KEY_DEFAULTS, keyOf } from './chromakey.js';
import { drawKeyPreview, keyColorAt } from './keypreview.js';
import {
  TRIGGERS,
  actionDef,
  actionsFor,
  dropHotspotReferences,
  getAction,
  hasSurfaceVideo,
  normaliseUrl,
  opensPopup,
  setAction,
} from './actions.js';
import * as map from './hotspotmap.js';
import {
  closeMediaLibrary,
  initMediaLibrary,
  isMediaLibraryOpen,
  mediaThumb,
  openMediaLibrary,
} from './medialibrary.js';

export const editor = { stage: 'gallery', selected: null };
let handlers = { onPanoramaChanged: () => {} };

const el = (id) => document.getElementById(id);
const form = () => el('hotspot-form');
const currentScene = () => getScene(state.currentSceneId);
const hotspotsOf = (scene) => (scene.hotspots ||= []);
const isEditing = () => editor.stage === 'panorama' || editor.stage === 'hotspots';
const ARG_LABELS = { target: 'Target panorama', url: 'Web address', hotspot: 'Hotspot' };

export function initEditor(h = {}) {
  handlers = { ...handlers, ...h };
  initMediaLibrary();
  buildActionRows();
  map.initHotspotMap({
    onSelect: select,
    onCreate: createHotspot,
    onCommit: () => commit(),
    onDrawingChange: updateStatus,
  });

  el('btn-save-panorama').addEventListener('click', savePanoramaSettings);
  el('btn-replace-panorama').addEventListener('click', () => el('replace-panorama-file').click());
  el('replace-panorama-file').addEventListener('change', replacePanoramaMedia);
  el('btn-export').addEventListener('click', exportTour);
  el('btn-reset').addEventListener('click', () => {
    clearDraft();
    location.reload();
  });

  el('hotspot-add').addEventListener('click', () => {
    select(null);
    map.startDrawing();
  });
  el('hotspot-cancel').addEventListener('click', map.stopDrawing);
  el('hotspot-zoom').addEventListener('input', (event) => map.setMapZoom(Number(event.target.value)));
  el('hotspot-grid').addEventListener('click', (event) => {
    map.setMapGrid(event.currentTarget.classList.toggle('active'));
  });

  el('hotspot-back').addEventListener('click', () => select(null));
  form().addEventListener('submit', (event) => event.preventDefault());
  form().addEventListener('change', onFormChange);
  form().addEventListener('input', onKeyInput);
  el('hotspot-key-preview').addEventListener('click', pickKeyColor);
  el('hotspot-media-choose').addEventListener('click', chooseMedia);
  el('hotspot-media-clear').addEventListener('click', () => update((hotspot) => {
    delete hotspot.media;
    setAction(hotspot, 'end', { do: 'none' });
  }, 'Media removed'));
  el('hotspot-rotate').addEventListener('click', () => update((hotspot) => {
    hotspot.mediaRotation = ((hotspot.mediaRotation || 0) + 90) % 360;
  }));
  el('btn-delete').addEventListener('click', deleteSelected);
  window.addEventListener('keydown', onKeyDown);
}

// Called whenever the workspace stage changes.
export function showEditorStage(stage) {
  editor.stage = stage;
  if (!isEditing()) {
    map.stopDrawing();
    closeMediaLibrary();
    return;
  }
  refreshEditorScene();
}

// Called when the stage or the current panorama changes.
export function refreshEditorScene() {
  const scene = currentScene();
  if (!scene || !isEditing()) return;
  if (!hotspotsOf(scene).includes(editor.selected)) editor.selected = null;
  showPanorama(scene);
  el('panorama-name').value = scene.name || '';
  el('panorama-yaw').value = scene.initialYaw || 0;
  const hotspotStage = editor.stage === 'hotspots';
  el('map-title').textContent = hotspotStage ? 'Hotspots' : 'Panorama';
  map.setMapInteractive(hotspotStage);
  map.setMapHotspots(hotspotsOf(scene), hotspotStage ? editor.selected : null);
  renderPanel();
}

function showPanorama(scene) {
  const source = resolveSrc(scene.src);
  const image = el('hotspot-map-media');
  const video = el('hotspot-map-video');
  image.classList.toggle('hidden', scene.type === 'video');
  video.classList.toggle('hidden', scene.type !== 'video');
  if (scene.type === 'video') {
    if (video.getAttribute('src') !== source) video.src = source;
    video.loop = true;
    video.play().catch(() => {});
  } else {
    if (image.getAttribute('src') !== source) image.src = source;
    video.pause();
  }
}

/* ---------------- Panorama settings ---------------- */

function savePanoramaSettings() {
  const scene = currentScene();
  if (!scene) return;
  scene.name = el('panorama-name').value.trim() || scene.name;
  scene.initialYaw = Number(el('panorama-yaw').value) || 0;
  saveDraft();
  toast('Panorama updated');
  handlers.onPanoramaChanged(scene);
}

async function replacePanoramaMedia(event) {
  const file = event.target.files[0];
  event.target.value = '';
  const scene = currentScene();
  if (!scene || !file) return;
  const id = scene.src?.startsWith('media:') ? scene.src.slice(6) : undefined;
  const item = await addBlob(file.name, file, { id });
  scene.src = mediaRef(item);
  scene.type = item.kind === 'video' ? 'video' : 'image';
  scene.name = item.name.replace(/\.[^.]+$/, '');
  saveDraft();
  await handlers.onPanoramaChanged(scene);
  toast('Panorama media replaced');
}

/* ---------------- Hotspots ---------------- */

function select(hotspot) {
  editor.selected = hotspot;
  if (hotspot) map.stopDrawing();
  map.setMapSelection(hotspot);
  renderPanel();
}

function createHotspot(points) {
  const scene = currentScene();
  if (!scene) return;
  const list = hotspotsOf(scene);
  const hotspot = {
    id: uid(),
    type: 'info',
    label: `Hotspot ${list.length + 1}`,
    yaw: points[0].yaw,
    pitch: points[0].pitch,
    points,
  };
  list.push(hotspot);
  select(hotspot);
  commit('Hotspot created — choose its media');
}

function deleteSelected() {
  const scene = currentScene();
  const hotspot = editor.selected;
  if (!scene || !hotspot) return;
  scene.hotspots = hotspotsOf(scene).filter((item) => item !== hotspot);
  dropHotspotReferences(scene.hotspots, hotspot.id);
  editor.selected = null;
  map.setMapHotspots(scene.hotspots, null);
  commit('Hotspot deleted');
  renderPanel();
}

// Applies a change to the selected hotspot and refreshes everything showing it.
function update(mutate, message) {
  const hotspot = editor.selected;
  if (!hotspot) return;
  mutate(hotspot);
  commit(message);
  renderPanel();
}

function commit(message) {
  saveDraft();
  refreshHotspots();
  map.renderMap();
  if (message) toast(message);
}

function onFormChange(event) {
  const f = form();
  update((hotspot) => {
    hotspot.label = f.elements.label.value.trim();
    for (const trigger of TRIGGERS) {
      setAction(hotspot, trigger.id, readAction(f, hotspot, trigger.id, event.target.name));
    }
    const text = f.elements.text.value.trim();
    if (text) hotspot.text = text;
    else delete hotspot.text;
    const optional = { hidden: [f.elements.hidden.checked, false] };
    if (isRegion(hotspot)) {
      Object.assign(optional, {
        mediaOpacity: [Number(f.elements.mediaOpacity.value), 1],
        mediaLoop: [f.elements.mediaLoop.checked, true],
        mediaAutoplay: [f.elements.mediaAutoplay.checked, true],
        mediaSound: [f.elements.mediaSound.value, 'smart'],
        mediaKey: [f.elements.mediaKey.checked, false],
        mediaKeyColor: [f.elements.mediaKeyColor.value, KEY_DEFAULTS.color],
        mediaKeyTolerance: [Number(f.elements.mediaKeyTolerance.value), KEY_DEFAULTS.tolerance],
        mediaKeySoftness: [Number(f.elements.mediaKeySoftness.value), KEY_DEFAULTS.softness],
        outline: [f.elements.outline.value, 'hover'],
        showLabel: [f.elements.showLabel.checked, false],
      });
    }
    for (const [key, [value, fallback]] of Object.entries(optional)) {
      if (value === fallback) delete hotspot[key];
      else hotspot[key] = value;
    }
  });
}

// The action chosen for a trigger. A freshly picked action starts from its
// defaults instead of the argument fields left over from the previous one.
function readAction(f, hotspot, trigger, changedField) {
  const fresh = changedField === `${trigger}.do`;
  const value = (arg) => f.elements[`${trigger}.${arg}`].value;
  const def = actionDef(value('do'));
  const action = { do: def.id };
  if (def.arg === 'target') {
    action.target = (!fresh && value('target'))
      || state.tour.scenes.find((scene) => scene.id !== state.currentSceneId)?.id;
  } else if (def.arg === 'url') {
    action.url = fresh ? '' : normaliseUrl(value('url'));
  } else if (def.arg === 'hotspot' && !fresh && value('hotspot')) {
    action.hotspot = value('hotspot');
  }
  return action;
}

function chooseMedia() {
  if (!editor.selected) return;
  openMediaLibrary({
    current: editor.selected.media?.src,
    onPick: (item) => update((hotspot) => {
      hotspot.media = { kind: item.kind, src: mediaRef(item) };
      if (item.kind !== 'video') setAction(hotspot, 'end', { do: 'none' });
    }, `“${item.name}” added to the hotspot`),
  });
}

/* ---------- Chroma key ---------- */

function renderKeyPreview(hotspot, key = keyOf(hotspot)) {
  if (!isRegion(hotspot) || !hotspot.media || !hotspot.mediaKey) return;
  drawKeyPreview(el('hotspot-key-preview'), hotspot.media.kind, resolveSrc(hotspot.media.src), key);
}

// Shows a key that is still being adjusted, before the change is stored.
function onKeyInput(event) {
  if (!editor.selected || !event.target.name.startsWith('mediaKey')) return;
  const value = (name) => form().elements[name].value;
  renderKeyPreview(editor.selected, {
    color: value('mediaKeyColor'),
    tolerance: Number(value('mediaKeyTolerance')),
    softness: Number(value('mediaKeySoftness')),
  });
}

function pickKeyColor(event) {
  const color = keyColorAt(event.currentTarget, event);
  if (!color) return;
  const field = form().elements.mediaKeyColor;
  field.value = color;
  onFormChange({ target: field });
}

function onKeyDown(event) {
  if (editor.stage !== 'hotspots' || document.body.classList.contains('preview-mode')) return;
  if (isMediaLibraryOpen()) {
    if (event.key === 'Escape') closeMediaLibrary();
    return;
  }
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName);
  if (event.key === 'Escape') {
    if (map.isDrawing()) map.stopDrawing();
    else if (!typing) select(null);
  } else if ((event.key === 'Delete' || event.key === 'Backspace') && !typing && editor.selected) {
    event.preventDefault();
    deleteSelected();
  }
}

/* ---------------- Panel rendering ---------------- */

const mediaName = (media) =>
  listMedia().find((item) => mediaRef(item) === media.src)?.name || media.src;

function describe(hotspot) {
  const click = getAction(hotspot, 'click');
  if (click.do === 'nav') return `Goes to ${getScene(click.target)?.name || 'another panorama'}`;
  if (click.do === 'link') return `Opens ${click.url || 'a web link'}`;
  return hotspot.media ? mediaName(hotspot.media) : 'No media yet';
}

function updateStatus() {
  const drawing = map.isDrawing();
  el('hotspot-add').classList.toggle('hidden', drawing);
  el('hotspot-cancel').classList.toggle('hidden', !drawing);
  let text = 'Step 2 adds hotspots to this panorama.';
  if (editor.stage === 'hotspots') {
    if (drawing) text = 'Click the four corners of the area on the panorama. Esc cancels.';
    else if (editor.selected && isRegion(editor.selected)) text = 'Drag a corner to reshape it, or drag inside to move it.';
    else if (editor.selected) text = 'Drag the marker to move it.';
    else text = 'Click “New hotspot”, or click a hotspot to edit it.';
  }
  el('hotspot-2d-status').textContent = text;
}

function renderPanel() {
  const scene = currentScene();
  if (!scene) return;
  const hotspot = editor.selected;
  updateStatus();
  el('hotspot-overview').classList.toggle('hidden', !!hotspot);
  form().classList.toggle('hidden', !hotspot);
  if (!hotspot) {
    renderList(scene);
    return;
  }

  const f = form();
  f.dataset.shape = isRegion(hotspot) ? 'region' : 'marker';
  f.dataset.media = hotspot.media?.kind || 'none';
  f.elements.label.value = hotspot.label || '';
  renderActions(f, scene, hotspot);
  f.elements.text.value = hotspot.text || '';
  el('hotspot-text-field').classList.toggle('hidden', !opensPopup(hotspot));
  f.elements.hidden.checked = !!hotspot.hidden;
  f.elements.mediaLoop.checked = hotspot.mediaLoop !== false;
  f.elements.mediaAutoplay.checked = hotspot.mediaAutoplay !== false;
  f.elements.mediaSound.value = hotspot.mediaSound || 'smart';
  f.elements.mediaOpacity.value = hotspot.mediaOpacity ?? 1;
  const key = keyOf(hotspot);
  f.dataset.key = hotspot.mediaKey ? 'on' : 'off';
  f.elements.mediaKey.checked = !!hotspot.mediaKey;
  f.elements.mediaKeyColor.value = key.color;
  f.elements.mediaKeyTolerance.value = key.tolerance;
  f.elements.mediaKeySoftness.value = key.softness;
  renderKeyPreview(hotspot, key);
  f.elements.outline.value = hotspot.outline || 'hover';
  f.elements.showLabel.checked = !!hotspot.showLabel;

  const preview = el('hotspot-media-preview');
  preview.innerHTML = '';
  if (hotspot.media) {
    const name = document.createElement('span');
    name.textContent = mediaName(hotspot.media);
    preview.append(mediaThumb(hotspot.media.kind, hotspot.media.src), name);
  } else {
    preview.textContent = 'No media yet.';
  }
  el('hotspot-media-choose').textContent = hotspot.media ? 'Change…' : 'Choose from library…';
  el('hotspot-media-clear').classList.toggle('hidden', !hotspot.media);
}

/* ---------- Actions ---------- */

// One block per trigger: the action, its argument fields and a warning line.
function buildActionRows() {
  const field = (text, control, arg) => {
    const label = document.createElement('label');
    label.append(text, control);
    if (arg) label.dataset.arg = arg;
    return label;
  };
  const select = (name) => Object.assign(document.createElement('select'), { name });
  for (const trigger of TRIGGERS) {
    const row = document.createElement('div');
    row.className = 'action';
    row.dataset.trigger = trigger.id;
    if (trigger.id === 'end') row.dataset.for = 'video';
    const choice = select(`${trigger.id}.do`);
    for (const action of actionsFor(trigger.id)) choice.add(new Option(action.label, action.id));
    const url = Object.assign(document.createElement('input'), {
      name: `${trigger.id}.url`,
      type: 'text',
      inputMode: 'url',
      placeholder: 'https://example.com',
    });
    const note = document.createElement('p');
    note.className = 'hint';
    row.append(
      field(trigger.label, choice),
      field(ARG_LABELS.target, select(`${trigger.id}.target`), 'target'),
      field(ARG_LABELS.url, url, 'url'),
      field(ARG_LABELS.hotspot, select(`${trigger.id}.hotspot`), 'hotspot'),
      note
    );
    el('hotspot-actions').appendChild(row);
  }
}

function fillOptions(select, entries, value) {
  select.replaceChildren(...entries.map(([id, text]) => new Option(text, id)));
  select.value = value;
}

function renderActions(f, scene, hotspot) {
  for (const trigger of TRIGGERS) {
    const action = getAction(hotspot, trigger.id);
    const def = actionDef(action.do);
    const control = (arg) => f.elements[`${trigger.id}.${arg}`];
    control('do').value = def.id;
    for (const arg of Object.keys(ARG_LABELS)) {
      control(arg).closest('label').classList.toggle('hidden', def.arg !== arg);
    }
    fillOptions(control('target'), state.tour.scenes.map((item) => [item.id, item.name]), action.target || '');
    control('url').value = action.url || '';
    // Video actions only offer hotspots that show a video on their area.
    const others = hotspotsOf(scene).filter((item) =>
      item !== hotspot && (!def.media || hasSurfaceVideo(item) || item.id === action.hotspot));
    fillOptions(
      control('hotspot'),
      [['', 'This hotspot'], ...others.map((item) => [item.id, item.label || 'Untitled hotspot'])],
      action.hotspot || ''
    );
    const note = control('do').closest('.action').querySelector('.hint');
    note.textContent = actionNote(hotspot, trigger.id, action);
    note.classList.toggle('hidden', !note.textContent);
  }
}

// Explains why an action as configured can never run.
function actionNote(hotspot, trigger, action) {
  if (action.do === 'none') return '';
  if (actionDef(action.do).media && !action.hotspot && !hasSurfaceVideo(hotspot)) {
    return 'This hotspot has no video on its area.';
  }
  if (trigger === 'end' && !opensPopup(hotspot)) {
    if (!isRegion(hotspot)) return 'Its video only plays in the popup — add an action that opens the popup.';
    if (hotspot.mediaLoop !== false) return 'The video loops, so it never ends. Switch off “Loop the video”.';
  }
  return '';
}

function renderList(scene) {
  const list = el('hotspot-list');
  list.innerHTML = '';
  const hotspots = hotspotsOf(scene);
  el('hotspot-list-empty').classList.toggle('hidden', hotspots.length > 0);
  for (const hotspot of hotspots) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.hotspotId = hotspot.id;
    const name = document.createElement('strong');
    name.textContent = hotspot.label || 'Untitled hotspot';
    const detail = document.createElement('span');
    detail.textContent = describe(hotspot);
    button.append(name, detail);
    button.addEventListener('click', () => select(hotspot));
    item.appendChild(button);
    list.appendChild(item);
  }
}
