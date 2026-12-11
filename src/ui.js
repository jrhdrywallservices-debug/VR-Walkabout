// 2D overlay UI: scene list bar, info popup (image/video), toasts.

import { state } from './state.js';
import { resolveSrc } from './media.js';
import { sound } from './sound.js';

let onSelectScene = () => {};

export function initUI(h) {
  onSelectScene = h.onSelectScene || onSelectScene;

  document.getElementById('popup-close').addEventListener('click', closePopup);
  document.getElementById('popup').addEventListener('click', (e) => {
    if (e.target.id === 'popup') closePopup();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopup();
  });
}

export function buildSceneList() {
  const nav = document.getElementById('scene-list');
  nav.innerHTML = '';
  for (const scene of state.tour.scenes) {
    const btn = document.createElement('button');
    btn.className = 'scene-chip';
    btn.dataset.sceneId = scene.id;
    btn.textContent = scene.type === 'video' ? `▸ ${scene.name}` : scene.name;
    btn.title = scene.type === 'video' ? `${scene.name} (360° video)` : scene.name;
    btn.addEventListener('click', () => onSelectScene(scene.id));
    nav.appendChild(btn);
  }
  document.getElementById('tour-title').textContent = state.tour.title || 'VR Walkabout';
}

export function setCurrentScene(scene) {
  document.getElementById('scene-name').textContent = scene.name;
  document.querySelectorAll('.scene-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.sceneId === scene.id);
  });
}

export function openPopup(hotspot, { onEnded } = {}) {
  const popup = document.getElementById('popup');
  document.getElementById('popup-title').textContent = hotspot.label || 'Info';
  document.getElementById('popup-text').textContent = hotspot.text || '';

  const mediaBox = document.getElementById('popup-media');
  mediaBox.innerHTML = '';
  const media = hotspot.media;
  if (media && media.src) {
    const src = resolveSrc(media.src);
    if (media.kind === 'video') {
      const video = document.createElement('video');
      video.src = src;
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      if (onEnded) video.addEventListener('ended', onEnded);
      mediaBox.appendChild(video);
    } else if (media.kind === 'image') {
      const img = document.createElement('img');
      img.src = src;
      img.alt = hotspot.label || '';
      mediaBox.appendChild(img);
    }
  }
  sound.ducked = media?.kind === 'video';
  popup.classList.remove('hidden');
}

export function closePopup() {
  const popup = document.getElementById('popup');
  if (popup.classList.contains('hidden')) return;
  popup.classList.add('hidden');
  popup.querySelector('video')?.pause();
  sound.ducked = false;
}

let toastTimer;
export function toast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}
