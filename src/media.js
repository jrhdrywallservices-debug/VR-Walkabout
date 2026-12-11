// Media library: imported images/videos stored in IndexedDB as blobs,
// referenced from the tour as "media:<id>" and resolved to object URLs.

import { dbPut, dbGetAll, dbDelete } from './db.js';
import { uid } from './state.js';

const urls = new Map(); // id -> object URL
let items = [];

export async function initMedia() {
  items = await dbGetAll('media');
  items.sort((a, b) => (a.created || 0) - (b.created || 0));
  for (const m of items) {
    if (!urls.has(m.id)) urls.set(m.id, URL.createObjectURL(m.blob));
  }
}

export function listMedia() {
  return items;
}

export function mediaRef(m) {
  return `media:${m.id}`;
}

export function resolveSrc(src) {
  if (typeof src === 'string' && src.startsWith('media:')) {
    return urls.get(src.slice(6)) || '';
  }
  return src;
}

// The standalone player carries its media in the page instead of IndexedDB.
export function addEmbedded(id, blob) {
  urls.set(id, URL.createObjectURL(blob));
}

export async function addBlob(name, blob, { id } = {}) {
  const kind = blob.type.startsWith('video') ? 'video' : 'image';
  const m = { id: id || uid('m'), name, type: blob.type, kind, blob, created: Date.now() };
  await dbPut('media', m);
  const existing = items.findIndex((x) => x.id === m.id);
  if (existing >= 0) {
    const old = urls.get(m.id);
    if (old) URL.revokeObjectURL(old);
    items[existing] = m;
  } else {
    items.push(m);
  }
  urls.set(m.id, URL.createObjectURL(blob));
  return m;
}

export async function importFiles(files) {
  const added = [];
  for (const file of files) {
    if (!/^(image|video)\//.test(file.type)) continue;
    added.push(await addBlob(file.name, file));
  }
  return added;
}

export async function deleteMedia(id) {
  await dbDelete('media', id);
  items = items.filter((m) => m.id !== id);
  const url = urls.get(id);
  if (url) URL.revokeObjectURL(url);
  urls.delete(id);
}
