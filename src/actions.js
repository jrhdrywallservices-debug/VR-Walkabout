// Hotspot actions: what a hotspot does on each trigger.
//
// The two original click behaviours stay in the fields older tours already
// use (`type: "nav"` + `target`, or `type: "info"` for the popup). Everything
// else is stored as `hotspot.actions[trigger] = { do, ...argument }`.

import { isRegion } from './region.js';

export const TRIGGERS = [
  { id: 'click', label: 'When clicked' },
  { id: 'hover', label: 'When pointed at' },
  { id: 'end', label: 'When its video ends' },
];

// `arg` names the extra value an action needs; `triggers` limits where it is
// offered (a link can only open from a click, or the browser blocks it).
export const ACTIONS = [
  { id: 'none', label: 'Do nothing' },
  { id: 'popup', label: 'Open a popup with the media and text' },
  { id: 'nav', label: 'Go to another panorama', arg: 'target' },
  { id: 'link', label: 'Open a web link', arg: 'url', triggers: ['click'] },
  { id: 'toggleMedia', label: 'Play or pause a video', arg: 'hotspot', media: true, triggers: ['click', 'hover'] },
  { id: 'restartMedia', label: 'Play a video from the start', arg: 'hotspot', media: true },
  { id: 'show', label: 'Show a hotspot', arg: 'hotspot' },
  { id: 'hide', label: 'Hide a hotspot', arg: 'hotspot' },
  { id: 'closePopup', label: 'Close the popup', triggers: ['end'] },
];

export const actionDef = (id) => ACTIONS.find((action) => action.id === id) || ACTIONS[0];

export const actionsFor = (trigger) =>
  ACTIONS.filter((action) => !action.triggers || action.triggers.includes(trigger));

export function getAction(hotspot, trigger) {
  const stored = hotspot.actions?.[trigger];
  if (stored?.do) return stored;
  if (trigger !== 'click') return { do: 'none' };
  return hotspot.type === 'nav' ? { do: 'nav', target: hotspot.target } : { do: 'popup' };
}

export function setAction(hotspot, trigger, action) {
  const actions = { ...hotspot.actions };
  delete actions[trigger];
  if (trigger === 'click') {
    hotspot.type = action.do === 'nav' ? 'nav' : 'info';
    if (action.do === 'nav') hotspot.target = action.target;
    else delete hotspot.target;
    if (action.do !== 'nav' && action.do !== 'popup') actions.click = action;
  } else if (action.do !== 'none') {
    actions[trigger] = action;
  }
  if (Object.keys(actions).length) hotspot.actions = actions;
  else delete hotspot.actions;
}

export const opensPopup = (hotspot) =>
  TRIGGERS.some(({ id }) => getAction(hotspot, id).do === 'popup');

// A video shown on the hotspot's own area in the panorama (not in the popup).
export const hasSurfaceVideo = (hotspot) => isRegion(hotspot) && hotspot.media?.kind === 'video';

// Clears every action that points at a hotspot which is being deleted.
export function dropHotspotReferences(hotspots, id) {
  for (const hotspot of hotspots) {
    for (const trigger of TRIGGERS) {
      if (hotspot.actions?.[trigger.id]?.hotspot === id) setAction(hotspot, trigger.id, { do: 'none' });
    }
  }
}

export function normaliseUrl(text) {
  const value = text.trim();
  if (!value) return '';
  return /^([a-z][a-z0-9+.-]*:\/\/|mailto:|tel:)/i.test(value) ? value : `https://${value}`;
}

// Tours can come from imported files, so only ordinary link schemes are opened.
export function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}
