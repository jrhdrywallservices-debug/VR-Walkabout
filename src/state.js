// Tour state: loads tour.json, keeps local edits in localStorage, exports JSON.

const STORAGE_KEY = 'vr-walkabout-draft';

export const state = {
  tour: null,
  currentSceneId: null,
  loadedFromDraft: false,
};

export async function loadTour() {
  const res = await fetch('tour.json');
  if (!res.ok) throw new Error(`Failed to load tour.json (${res.status})`);
  const base = await res.json();

  const draft = localStorage.getItem(STORAGE_KEY);
  if (draft) {
    try {
      state.tour = JSON.parse(draft);
      state.loadedFromDraft = true;
      return state.tour;
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }
  state.tour = base;
  return base;
}

export async function loadBaseTour() {
  const res = await fetch('tour.json');
  state.tour = await res.json();
  clearDraft();
  state.loadedFromDraft = false;
  return state.tour;
}

export function setTour(tour) {
  state.tour = tour;
  saveDraft();
}

// All "media:<id>" references used by a tour (scene panoramas + hotspot media).
export function collectMediaIds(tour) {
  const ids = new Set();
  const take = (src) => {
    if (typeof src === 'string' && src.startsWith('media:')) ids.add(src.slice(6));
  };
  for (const scene of tour.scenes || []) {
    take(scene.src);
    for (const h of scene.hotspots || []) take(h.media?.src);
  }
  return [...ids];
}

export function getScene(id) {
  return state.tour?.scenes.find((s) => s.id === id) || null;
}

export function currentScene() {
  return getScene(state.currentSceneId);
}

export function saveDraft() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.tour));
}

export function clearDraft() {
  localStorage.removeItem(STORAGE_KEY);
}

export function uid(prefix = 'h') {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

export function exportTour() {
  const json = JSON.stringify(state.tour, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'tour.json';
  a.click();
  URL.revokeObjectURL(url);
}
