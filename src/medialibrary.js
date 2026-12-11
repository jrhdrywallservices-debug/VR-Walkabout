// Media library picker: a thumbnail grid of every imported image and video,
// used to choose what a hotspot shows. New files can be imported in place.

import { importFiles, listMedia, mediaRef, resolveSrc } from './media.js';
import { toast } from './ui.js';

const el = (id) => document.getElementById(id);
let request = null; // { current, onPick } while the picker is open

export function initMediaLibrary() {
  el('media-library-close').addEventListener('click', closeMediaLibrary);
  el('media-library').addEventListener('click', (event) => {
    if (event.target.id === 'media-library') closeMediaLibrary();
  });
  el('media-library-import').addEventListener('click', () => el('media-library-file').click());
  el('media-library-file').addEventListener('change', async (event) => {
    const added = await importFiles([...event.target.files]);
    event.target.value = '';
    toast(added.length ? `Imported ${added.length} file(s)` : 'No supported files (images/videos only)');
    render();
  });
}

export const isMediaLibraryOpen = () => !el('media-library').classList.contains('hidden');

// current: the media reference in use (highlighted). onPick(item) receives the chosen library item.
export function openMediaLibrary({ current, onPick }) {
  request = { current, onPick };
  el('media-library').classList.remove('hidden');
  render();
}

export function closeMediaLibrary() {
  request = null;
  el('media-library').classList.add('hidden');
}

// Thumbnail element for a media item or a plain media URL.
export function mediaThumb(kind, src) {
  const thumb = document.createElement(kind === 'video' ? 'video' : 'img');
  thumb.src = resolveSrc(src);
  if (kind === 'video') {
    thumb.muted = true;
    thumb.preload = 'metadata';
  }
  return thumb;
}

function render() {
  const grid = el('media-library-grid');
  grid.innerHTML = '';
  const items = listMedia();
  el('media-library-empty').classList.toggle('hidden', items.length > 0);
  for (const item of items) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'library-card';
    card.classList.toggle('active', mediaRef(item) === request?.current);
    card.dataset.mediaId = item.id;
    const name = document.createElement('span');
    name.className = 'library-name';
    name.textContent = item.name;
    const kind = document.createElement('span');
    kind.className = 'library-kind';
    kind.textContent = item.kind === 'video' ? 'Video' : 'Image';
    card.append(mediaThumb(item.kind, mediaRef(item)), name, kind);
    card.addEventListener('click', () => {
      const { onPick } = request;
      closeMediaLibrary();
      onPick(item);
    });
    grid.appendChild(card);
  }
}
