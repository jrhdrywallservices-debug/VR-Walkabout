// Carries out a hotspot action in the 3D view.

import { hotspotMedia, loadScene, setHotspotVisible } from './scene.js';
import * as ui from './ui.js';
import { safeUrl } from './actions.js';

// `onEvent(hotspot, 'end')` is called when a video in the popup ends.
export function runAction(hotspot, action, onEvent) {
  const targetId = action.hotspot || hotspot.id;
  switch (action.do) {
    case 'popup':
      ui.openPopup(hotspot, { onEnded: () => onEvent(hotspot, 'end') });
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
