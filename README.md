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
- **Hotspot actions** — each hotspot can act when it is clicked, when it is
  pointed at, and when its video ends: open the popup, go to a panorama, open
  a web link, play/pause or restart a hotspot video, show or hide a hotspot,
  close the popup. Hotspots can start hidden until another one shows them.
- **Hotspot video playback** — a video on a hotspot area can loop or play once,
  start by itself or wait for an action, and has **smart sound**: full volume
  while it is in view, fading out as you look away or zoom in elsewhere, and
  silent while a popup video plays (or always on / muted)
- **Chroma key** — the image or video on a hotspot area can leave one colour
  out, so a green-screen clip shows the panorama around its subject. Switch it
  on in the hotspot's settings, click the background in the preview to pick the
  key colour (or choose it), then set the tolerance and edge softness. It
  works on the colour, not the brightness, so it needs a coloured background
  such as a green or blue screen; it applies to the media on the area, not to
  the popup
- **Zoom** — mouse wheel, two-finger pinch, or the −/+ buttons in the 3D view;
  dragging slows down to match the zoom
- **Scene list bar** — jump directly to any scene
- **Dashboard** (`☰ Dashboard`):
  - **Projects** — save/load named projects (stored in IndexedDB), start a new
    project, export a single `.vrwalk.json` file with embedded media, import it back;
    **Export player** downloads the project as one self-contained HTML file (see below)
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
  - **Edit panorama POV location** selects every placement corner at once:
    drag the panorama (or a corner) to move the viewpoint across the room.
    Corners below the horizon are taken to be on the floor and wall tops to
    stand above their bottom corners; the POV keeps its height and stops a
    foot from any wall that has media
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

`type` is what a click does: `"nav"` goes to `target`, `"info"` opens the popup.
Anything else goes in `actions`, keyed by trigger (`click`, `hover`, `end` —
when the hotspot's video ends, on its area or in the popup). A hotspot drawn in
the editor also has `points`, the corners of its area.

```jsonc
{
  "id": "h-3",
  "type": "info",
  "label": "Wall video",
  "points": [ { "yaw": 12, "pitch": 8 }, /* … three more corners */ ],
  "media": { "kind": "video", "src": "media:m-abc123" },
  "mediaLoop": false,                // default true; "end" on the area needs false
  "mediaAutoplay": false,            // default true
  "mediaSound": "smart",             // "smart" (default) | "on" | "off"
  "mediaKey": true,                  // chroma key: hide a colour of the area's media; default false
  "mediaKeyColor": "#00ff00",        // the colour to hide (default green)
  "mediaKeyTolerance": 0.75,         // how far from it is hidden; 1 reaches as far as grey (default 0.75)
  "mediaKeySoftness": 0.15,          // width of the soft edge beyond that, same scale (default 0.15)
  "hidden": false,                   // true: not shown until a "show" action
  "actions": {
    "click": { "do": "toggleMedia" },
    "end":   { "do": "show", "hotspot": "h-4" }
  }
}
```

| `do`           | Effect                                   | Extra field                         |
| -------------- | ---------------------------------------- | ----------------------------------- |
| `none`         | nothing                                  |                                     |
| `popup`        | open the popup with the media and text   |                                     |
| `nav`          | go to another panorama                   | `target`: scene id                  |
| `link`         | open a web link (click only)             | `url`                               |
| `toggleMedia`  | play or pause a hotspot's area video     | `hotspot`: id, default this hotspot |
| `restartMedia` | play a hotspot's area video from the start | `hotspot`                         |
| `show`, `hide` | show or hide a hotspot                   | `hotspot`                           |
| `closePopup`   | close the popup (video end only)         |                                     |

`hover` and `end` actions only run in the 3D view, not while editing in 2D.

To use your own tour: drop panoramas into `public/panos/`, popup media into `public/media/`,
and edit `public/tour.json` (or place hotspots in the editor and export). Alternatively,
import everything through the dashboard's Media tab — `src` fields may be regular URLs or
`media:<id>` references to imported media.

## Standalone player

**Projects → ▶ Export player** downloads `<project name>.html`: the 3D viewer
without the editor, with the tour and all of its panoramas, images and videos
inside the file. It plays by opening it in a browser, from disk or from any web
host, and needs nothing else from this app. Media that cannot be read (for
example a link to another site that does not allow it) stays a link and is
reported after the export. Hotspot labels use A-Frame's font, which is loaded
from the web.

The viewer is `src/player.js` in the page `src/player.html`; `vite.config.js`
bundles the two into `player.html`, which the export fills in.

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
  actions.js               hotspot triggers and actions (stored form, options)
  runaction.js             carries out a hotspot action in the 3D view
  sound.js                 when hotspot videos may be heard
  zoom.js                  3D view zoom (wheel, pinch, buttons)
  ui.js                    scene list, popups, toasts
  editor.js                visual hotspot editor
  dashboard.js             projects + media library overlay
  panobuilder.js           Create Panorama From Photos
  panovideo.js             offline 360° MP4 export (every frame + audio)
  db.js                    IndexedDB wrapper (media, projects)
  media.js                 media library + media: URL resolution
  player.js, player.html   standalone player (viewer only, project embedded)
  components/hotspot.js    A-Frame hotspot component
scripts/
  generate_assets.py       regenerates the placeholder demo assets (needs Pillow)
  smoke_test.mjs           headless viewer/editor smoke test
  dashboard_test.mjs       headless dashboard/media/projects/builder test
  hotspot_actions_test.mjs headless hotspot actions/sound/zoom test (needs ffmpeg)
  video_export_test.mjs    headless 360° video export test (needs ffmpeg/ffprobe)
  player_export_test.mjs   headless standalone player export test
```

## Smoke test

```bash
npx vite --port 5199 &     # start dev server
node scripts/smoke_test.mjs
node scripts/dashboard_test.mjs
node scripts/hotspot_actions_test.mjs
node scripts/video_export_test.mjs
node scripts/player_export_test.mjs
```
