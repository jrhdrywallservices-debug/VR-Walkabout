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
- **Dashboard** (`☰ Dashboard`):
  - **Projects** — save/load named projects (stored in IndexedDB), start a new
    project, export a single `.vrwalk.json` file with embedded media, import it back
  - **Media** — drag-drop or browse to import images/videos; stored persistently
    in the browser, referenced from the tour as `media:<id>`; one click adds any
    imported panorama as a scene (`➕ Scene`), `🔗 Ref` copies the reference for
    hotspot media fields
  - **Create Panorama** — build an equirectangular panorama from flat photos
- **Create Panorama From Photos** — split view with an edit side and a live VR side:
  - choose a wall (front/right/back/left) and enter its width, height, and
    distance from the camera
  - load a photo for that wall; drag the 4 corner handles **on the photo** to
    isolate the wall region (perspective crop)
  - the isolated quad is perspective-rectified and projected onto the wall
    rectangle in the equirectangular composite (shown below the photo)
  - the right side is the live A-Frame view, textured in real time from the
    composite — drag to look around while editing
  - save the result to the media library and/or add it directly as a scene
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
and edit `public/tour.json` (or place hotspots in the editor and export). Alternatively,
import everything through the dashboard's Media tab — `src` fields may be regular URLs or
`media:<id>` references to imported media.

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
  dashboard.js             projects + media library overlay
  panobuilder.js           Create Panorama From Photos
  db.js                    IndexedDB wrapper (media, projects)
  media.js                 media library + media: URL resolution
  components/hotspot.js    A-Frame hotspot component
scripts/
  generate_assets.py       regenerates the placeholder demo assets (needs Pillow)
  smoke_test.mjs           headless viewer/editor smoke test
  dashboard_test.mjs       headless dashboard/media/projects/builder test
```

## Smoke test

```bash
npx vite --port 5199 &     # start dev server
node scripts/smoke_test.mjs
node scripts/dashboard_test.mjs
```
