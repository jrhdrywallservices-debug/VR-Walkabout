// Dashboard overlay: project save/load/export/import and the media library.

import { state, setTour, loadBaseTour, saveDraft, uid, collectMediaIds } from './state.js';
import { dbPut, dbGet, dbGetAll, dbDelete } from './db.js';
import * as media from './media.js';
import { toast, buildSceneList } from './ui.js';

const PROJECT_NAME_KEY = 'vr-walkabout-project-name';
let handlers = { onTourReplaced: () => {}, onOpenBuilder: () => {}, onEditScene: () => {} };

const el = (id) => document.getElementById(id);

export function initDashboard(h) {
  handlers = { ...handlers, ...h };

  el('dash-close').addEventListener('click', closeDashboard);
  el('dashboard').addEventListener('click', (e) => {
    if (e.target.id === 'dashboard' && document.body.dataset.stage !== 'gallery') closeDashboard();
  });
  el('media-create-pano').addEventListener('click', () => {
    closeDashboard();
    handlers.onOpenBuilder();
  });

  for (const btn of document.querySelectorAll('#dash-tabs button')) {
    btn.addEventListener('click', () => {
      if (btn.dataset.tab === 'builder') {
        closeDashboard();
        handlers.onOpenBuilder();
        return;
      }
      selectTab(btn.dataset.tab);
    });
  }

  // Projects
  el('project-name').value = localStorage.getItem(PROJECT_NAME_KEY) || 'My project';
  el('btn-save-project').addEventListener('click', saveProject);
  el('btn-new-project').addEventListener('click', newProject);
  el('btn-export-project').addEventListener('click', exportProject);
  el('btn-export-player').addEventListener('click', exportPlayer);
  el('btn-import-project').addEventListener('click', () => el('import-project-file').click());
  el('import-project-file').addEventListener('change', async (e) => {
    if (e.target.files[0]) await importProject(e.target.files[0]);
    e.target.value = '';
  });

  // Media
  el('btn-import-media').addEventListener('click', () => el('import-media-file').click());
  el('import-media-file').addEventListener('change', async (e) => {
    await doImport([...e.target.files]);
    e.target.value = '';
  });
  const dz = el('dropzone');
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('drag');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', async (e) => {
    e.preventDefault();
    dz.classList.remove('drag');
    await doImport([...e.dataTransfer.files]);
  });
}

export function openDashboard() {
  el('dashboard').classList.remove('hidden');
  selectTab('media');
  renderProjects();
  renderMedia();
}

export function closeDashboard() {
  el('dashboard').classList.add('hidden');
}

export function isDashboardOpen() {
  return !el('dashboard').classList.contains('hidden');
}

function selectTab(tab) {
  for (const btn of document.querySelectorAll('#dash-tabs button')) {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  }
  el('tab-projects').classList.toggle('hidden', tab !== 'projects');
  el('tab-media').classList.toggle('hidden', tab !== 'media');
}

/* ---------------- Projects ---------------- */

async function saveProject() {
  const name = el('project-name').value.trim();
  if (!name) {
    toast('Enter a project name first');
    return;
  }
  localStorage.setItem(PROJECT_NAME_KEY, name);
  await dbPut('projects', {
    name,
    tour: JSON.parse(JSON.stringify(state.tour)),
    updated: Date.now(),
  });
  saveDraft();
  toast(`Project “${name}” saved`);
  renderProjects();
}

async function loadProject(name) {
  const rec = await dbGet('projects', name);
  if (!rec) return;
  setTour(rec.tour);
  localStorage.setItem(PROJECT_NAME_KEY, name);
  el('project-name').value = name;
  buildSceneList();
  handlers.onTourReplaced();
  closeDashboard();
  toast(`Project “${name}” loaded`);
}

async function deleteProject(name) {
  await dbDelete('projects', name);
  renderProjects();
  toast(`Project “${name}” deleted`);
}

async function newProject() {
  await loadBaseTour();
  el('project-name').value = 'My project';
  localStorage.setItem(PROJECT_NAME_KEY, 'My project');
  buildSceneList();
  handlers.onTourReplaced();
  closeDashboard();
  toast('New project started from the demo tour');
}

async function renderProjects() {
  const list = el('project-list');
  list.innerHTML = '';
  const projects = await dbGetAll('projects');
  projects.sort((a, b) => b.updated - a.updated);
  if (!projects.length) {
    list.innerHTML = '<li class="empty">No saved projects yet.</li>';
    return;
  }
  for (const p of projects) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = p.name;
    const date = document.createElement('small');
    date.textContent = new Date(p.updated).toLocaleString();
    const loadBtn = document.createElement('button');
    loadBtn.textContent = 'Load';
    loadBtn.addEventListener('click', () => loadProject(p.name));
    const delBtn = document.createElement('button');
    delBtn.textContent = '✕';
    delBtn.className = 'danger';
    delBtn.title = 'Delete project';
    delBtn.addEventListener('click', () => deleteProject(p.name));
    li.append(label, date, loadBtn, delBtn);
    list.appendChild(li);
  }
}

/* ------------- Export / import ------------- */

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const fileName = (name) => name.replace(/[^\w-]+/g, '_');

async function exportProject() {
  const name = el('project-name').value.trim() || 'project';
  const ids = collectMediaIds(state.tour);
  const mediaItems = [];
  for (const m of media.listMedia()) {
    if (!ids.includes(m.id)) continue;
    mediaItems.push({ id: m.id, name: m.name, type: m.type, dataUrl: await blobToDataUrl(m.blob) });
  }
  const payload = {
    format: 'vr-walkabout-project@1',
    name,
    tour: state.tour,
    media: mediaItems,
  };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  download(blob, `${fileName(name)}.vrwalk.json`);
  toast('Project exported with embedded media');
}

const PLAYER_DATA_MARK = '<!--player-data-->';

// The image or video behind a `src`, from the library or fetched from its URL.
async function sourceBlob(src) {
  if (src.startsWith('media:')) {
    return media.listMedia().find((m) => m.id === src.slice(6))?.blob || null;
  }
  try {
    const res = await fetch(src);
    const blob = res.ok ? await res.blob() : null;
    return blob && /^(image|video)\//.test(blob.type) ? blob : null;
  } catch {
    return null;
  }
}

// Downloads the project as one HTML file: the viewer (player.html) with the
// tour and all of its media written into the page, read back by player.js.
async function exportPlayer() {
  const name = el('project-name').value.trim() || 'project';
  toast('Building the player…');
  let page;
  try {
    const res = await fetch('player.html');
    if (!res.ok) throw new Error(`player.html: ${res.status}`);
    page = await res.text();
  } catch (error) {
    console.error(error);
    toast('Could not load the player');
    return;
  }
  const mark = page.lastIndexOf(PLAYER_DATA_MARK);

  // Every source becomes `media:<n>`, the n-th file embedded in the page.
  const tour = JSON.parse(JSON.stringify(state.tour));
  const items = [];
  for (const scene of tour.scenes || []) {
    items.push(scene, ...(scene.hotspots || []).map((h) => h.media));
  }
  const blobs = [];
  const refs = new Map(); // original src → src in the player
  let missing = 0;
  for (const item of items) {
    if (!item?.src) continue;
    if (!refs.has(item.src)) {
      const blob = await sourceBlob(item.src);
      // A source that cannot be read stays a link, which only works online.
      refs.set(item.src, blob ? `media:${blobs.push(blob) - 1}` : item.src);
      if (!blob) missing++;
    }
    item.src = refs.get(item.src);
  }

  const project = { name, tour, media: blobs.map((blob) => blob.type) };
  const parts = [
    page.slice(0, mark),
    '<script id="player-project" type="application/json">',
    JSON.stringify(project).replace(/</g, '\\u003c'), // no "</script>" inside the tag
    '</script>',
  ];
  for (const [index, blob] of blobs.entries()) {
    const dataUrl = await blobToDataUrl(blob);
    parts.push(
      `<script id="player-media-${index}" type="text/plain">`,
      dataUrl.slice(dataUrl.indexOf(',') + 1),
      '</script>'
    );
  }
  parts.push(page.slice(mark + PLAYER_DATA_MARK.length));

  download(new Blob(parts, { type: 'text/html' }), `${fileName(name)}.html`);
  toast(missing ? `Player exported — ${missing} media file(s) could not be included` : 'Player exported');
}

async function importProject(file) {
  let payload;
  try {
    payload = JSON.parse(await file.text());
  } catch {
    toast('Not a valid project file');
    return;
  }
  if (payload.format !== 'vr-walkabout-project@1' || !payload.tour) {
    toast('Not a valid project file');
    return;
  }
  for (const m of payload.media || []) {
    const blob = await (await fetch(m.dataUrl)).blob();
    await media.addBlob(m.name, blob, { id: m.id });
  }
  setTour(payload.tour);
  const name = payload.name || 'Imported project';
  el('project-name').value = name;
  localStorage.setItem(PROJECT_NAME_KEY, name);
  await dbPut('projects', { name, tour: payload.tour, updated: Date.now() });
  buildSceneList();
  handlers.onTourReplaced();
  renderProjects();
  renderMedia();
  toast(`Project “${name}” imported`);
}

/* ---------------- Media ---------------- */

async function doImport(files) {
  const added = await media.importFiles(files);
  renderMedia();
  toast(added.length ? `Imported ${added.length} file(s)` : 'No supported files (images/videos only)');
}

export function useAsScene(m) {
  const scene = {
    id: uid('s'),
    name: m.name.replace(/\.[^.]+$/, ''),
    type: m.kind === 'video' ? 'video' : 'image',
    src: media.mediaRef(m),
    initialYaw: 0,
    hotspots: [],
  };
  state.tour.scenes.push(scene);
  saveDraft();
  buildSceneList();
  toast(`Scene “${scene.name}” added to the tour`);
  return scene;
}

function openMediaForHotspots(m) {
  const existing = state.tour.scenes.find((scene) => scene.src === media.mediaRef(m));
  const scene = existing || useAsScene(m);
  closeDashboard();
  handlers.onEditScene(scene);
}

function renderMedia() {
  const grid = el('media-grid');
  grid.innerHTML = '';
  const items = media.listMedia();
  if (!items.length) {
    grid.innerHTML = '<p class="empty">No media imported yet.</p>';
    return;
  }
  for (const m of items) {
    const card = document.createElement('div');
    card.className = 'media-card';

    const thumb = document.createElement(m.kind === 'video' ? 'video' : 'img');
    thumb.src = media.resolveSrc(media.mediaRef(m));
    if (m.kind === 'video') {
      thumb.muted = true;
      thumb.preload = 'metadata';
    }
    card.appendChild(thumb);

    const label = document.createElement('div');
    label.className = 'media-name';
    label.textContent = m.name;
    label.title = `${m.name} — reference: ${media.mediaRef(m)}`;
    card.appendChild(label);

    const row = document.createElement('div');
    row.className = 'row';
    const sceneBtn = document.createElement('button');
    sceneBtn.textContent = 'Open panorama';
    sceneBtn.title = m.kind === 'video'
      ? 'Open this 360° video and add interactive hotspots'
      : 'Open this panorama and add interactive hotspots';
    sceneBtn.addEventListener('click', () => openMediaForHotspots(m));
    const copyBtn = document.createElement('button');
    copyBtn.textContent = '🔗 Ref';
    copyBtn.title = 'Copy media reference for hotspot media fields';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(media.mediaRef(m));
        toast('Reference copied');
      } catch {
        toast(media.mediaRef(m));
      }
    });
    const delBtn = document.createElement('button');
    delBtn.textContent = '✕';
    delBtn.className = 'danger';
    delBtn.addEventListener('click', async () => {
      await media.deleteMedia(m.id);
      renderMedia();
      toast('Media deleted');
    });
    row.append(sceneBtn, copyBtn, delBtn);
    card.appendChild(row);
    grid.appendChild(card);
  }
}
