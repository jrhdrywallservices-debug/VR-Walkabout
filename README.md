# VR Walkabout

An interactive VR walkthrough app built with [A-Frame](https://aframe.io) and [Vite](https://vite.dev).
Load 360° panoramas (images or video), walk between them with navigation hotspots, open
image/video popups from info hotspots, and author tours visually with the built-in editor.

Works in desktop browsers (mouse drag), on mobile (touch + gyro), and in WebXR-capable headsets
via A-Frame's VR button.

## Quick start

```bash
npm install
npm run dev        # dev server at http://localhost:5173
npm run build      # production build in dist/
```

A demo tour with generated placeholder panoramas is included — just run the dev server.

## Features

- **Panorama scenes** — equirectangular images (`a-sky`) or 360° video (`a-videosphere`)
- **Navigation hotspots** — jump between scenes with a fade transition
- **Info hotspots** — popup with title, text, and an optional image or video
- **Scene list bar** — jump directly to any scene
- **Editor mode** — press `E` or click **✏️ Edit**:
  - click the panorama to place a hotspot
  - click a hotspot to edit its type, label, target scene, media, and text
  - **Move** repositions, **Delete** removes
  - edits auto-save to `localStorage`; **Export tour.json** downloads the result,
    **Reset** discards local edits

## Tour format (`public/tour.json`)

```jsonc
{
  "title": "My Tour",
  "start": "lobby",                  // scene id shown first
  "scenes": [
    {
      "id": "lobby",
      "name": "Lobby",
      "type": "image",               // "image" or "video"
      "src": "panos/lobby.jpg",      // equirectangular image or mp4, relative to public/
      "initialYaw": 0,               // initial view direction in degrees
      "hotspots": [
        {
          "id": "h-1",
          "type": "nav",             // "nav" or "info"
          "target": "hall",          // nav only: scene id to jump to
          "yaw": 45,                 // horizontal angle (deg, 0 = initial forward, + = left)
          "pitch": -4,               // vertical angle (deg, + = up)
          "label": "Go to Hall"
        },
        {
          "id": "h-2",
          "type": "info",
          "yaw": 150,
          "pitch": 6,
          "label": "Artwork",
          "text": "Shown in the popup.",
          "media": { "kind": "image", "src": "media/artwork.jpg" }  // kind: "image" | "video"
        }
      ]
    }
  ]
}
```

To use your own tour: drop panoramas into `public/panos/`, popup media into `public/media/`,
and edit `public/tour.json` (or place hotspots in the editor and export).

## Project layout

```
public/
  tour.json                demo tour definition
  panos/                   panorama images / 360 videos
  media/                   popup images / videos
src/
  main.js                  bootstrap & event wiring
  state.js                 tour loading, drafts, export
  scene.js                 panorama switching, hotspot spawning, transitions
  ui.js                    scene list, popups, toasts
  editor.js                visual hotspot editor
  components/hotspot.js    A-Frame hotspot component
scripts/
  generate_assets.py       regenerates the placeholder demo assets (needs Pillow)
  smoke_test.mjs           headless Playwright smoke test (needs dev server on :5199)
```

## Smoke test

```bash
npx vite --port 5199 &     # start dev server
node scripts/smoke_test.mjs
```
