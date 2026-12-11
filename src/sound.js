// Shared switches for the sound of hotspot videos. Sound is only heard in the
// 3D viewer, and gives way to a popup that plays a video of its own.

export const sound = { enabled: false, ducked: false };

let gesture = false;
for (const type of ['pointerdown', 'keydown', 'touchend']) {
  window.addEventListener(type, () => {
    gesture = true;
  }, { capture: true, once: true, passive: true });
}

// Browsers pause a video that is unmuted before the visitor has interacted
// with the page.
export const soundUnlocked = () => gesture || !!navigator.userActivation?.hasBeenActive;
