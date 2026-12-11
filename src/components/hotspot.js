// A-Frame component rendering a clickable hotspot.
// - Point hotspots: a coloured disc with an icon and a label, facing the camera.
// - Region hotspots: a surface fixed to the panorama (see region.js) that can
//   show an image or video, with an outline that appears on hover. A chroma
//   key can leave one colour of the media out (see chromakey.js).

import { CAMERA_HEIGHT } from '../util.js';
import { anglesToDir, centroid, dirToAngles, mediaQuad, outline, quadSurface } from '../region.js';
import { KEY_DEFAULTS, keyMaterial } from '../chromakey.js';
import { sound, soundUnlocked } from '../sound.js';

const COLORS = {
  nav: { bg: '#1d9bf0', hover: '#53b8ff' },
  info: { bg: '#f59e0b', hover: '#ffc04d' },
};

// Regions sit just inside the panorama sphere (radius 100, centred on the
// world origin like the sky), so they never shift against the image.
const REGION_RADIUS = 96;
const SURFACE_SEGMENTS = 16;
const OUTLINE_WIDTH_DEG = 0.35;

// Smart sound: full volume while the video is well inside the view, silent
// once it is this far beyond the edge of the view.
const SOUND_FULL_VIEW_SHARE = 0.6;
const SOUND_FADE_BEYOND_VIEW = 35 * Math.PI / 180;
const SOUND_FADE_MS = 250;

AFRAME.registerComponent('hotspot', {
  schema: {
    type: { default: 'nav', oneOf: ['nav', 'info'] },
    label: { default: '' },
    points: { default: '' },
    mediaKind: { default: 'none', oneOf: ['none', 'image', 'video'] },
    mediaSrc: { default: '' },
    mediaOpacity: { default: 1 },
    mediaRotation: { default: 0 },
    mediaLoop: { default: true },
    mediaAutoplay: { default: true },
    mediaSound: { default: 'smart', oneOf: ['smart', 'on', 'off'] },
    mediaKey: { default: false },
    mediaKeyColor: { type: 'color', default: KEY_DEFAULTS.color },
    mediaKeyTolerance: { default: KEY_DEFAULTS.tolerance },
    mediaKeySoftness: { default: KEY_DEFAULTS.softness },
    outline: { default: 'hover', oneOf: ['hover', 'always', 'never'] },
    showLabel: { default: false },
  },

  init() {
    let points = [];
    try {
      points = JSON.parse(this.data.points || '[]');
    } catch {
      points = [];
    }
    if (points.length >= 3) this.initRegion(points);
    else this.initMarker();
  },

  initMarker() {
    const { type, label } = this.data;
    const colors = COLORS[type] || COLORS.nav;

    const bg = document.createElement('a-circle');
    bg.setAttribute('radius', 0.7);
    bg.setAttribute('material', {
      color: colors.bg,
      opacity: 0.9,
      transparent: true,
      shader: 'flat',
      side: 'double',
    });
    bg.classList.add('clickable');

    const ring = document.createElement('a-ring');
    ring.setAttribute('radius-inner', 0.78);
    ring.setAttribute('radius-outer', 0.88);
    ring.setAttribute('material', {
      color: '#ffffff',
      opacity: 0.6,
      transparent: true,
      shader: 'flat',
      side: 'double',
    });

    const icon = document.createElement('a-text');
    icon.setAttribute('value', type === 'nav' ? 'GO' : 'i');
    icon.setAttribute('align', 'center');
    icon.setAttribute('color', '#ffffff');
    icon.setAttribute('width', type === 'nav' ? 5 : 8);
    icon.setAttribute('position', '0 0 0.02');

    const text = document.createElement('a-text');
    text.setAttribute('value', label);
    text.setAttribute('align', 'center');
    text.setAttribute('color', '#ffffff');
    text.setAttribute('width', 7);
    text.setAttribute('wrap-count', 24);
    text.setAttribute('position', '0 -1.35 0');

    this.el.append(bg, ring, icon, text);

    this.hoverTarget = bg;
    this.onEnter = () => {
      this.el.object3D.scale.setScalar(1.18);
      bg.setAttribute('material', 'color', colors.hover);
      document.body.classList.add('hotspot-hover');
    };
    this.onLeave = () => {
      this.el.object3D.scale.setScalar(1);
      bg.setAttribute('material', 'color', colors.bg);
      document.body.classList.remove('hotspot-hover');
    };
    bg.addEventListener('mouseenter', this.onEnter);
    bg.addEventListener('mouseleave', this.onLeave);

    // Face the camera once attached (position is already set by then).
    this.el.addEventListener('loaded', () => {
      this.el.object3D.lookAt(0, CAMERA_HEIGHT, 0);
    });
  },

  initRegion(points) {
    const THREE = AFRAME.THREE;
    const colors = COLORS[this.data.type] || COLORS.nav;
    const hasMedia = !!this.data.mediaSrc && this.data.mediaKind !== 'none';
    const group = new THREE.Group();
    this.disposables = [];
    this.centre = new THREE.Vector3(...anglesToDir(centroid(points))).multiplyScalar(REGION_RADIUS);

    const fillMaterial = new THREE.MeshBasicMaterial({
      color: hasMedia ? '#ffffff' : colors.bg,
      opacity: hasMedia ? this.data.mediaOpacity : 0.16,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    if (hasMedia && this.data.mediaKey) {
      keyMaterial(fillMaterial, {
        color: this.data.mediaKeyColor,
        tolerance: this.data.mediaKeyTolerance,
        softness: this.data.mediaKeySoftness,
      });
    }
    const fill = new THREE.Mesh(
      hasMedia ? this.mediaGeometry(points) : this.areaGeometry(points),
      fillMaterial
    );
    group.add(fill);

    const outlineMaterial = new THREE.MeshBasicMaterial({
      color: colors.hover,
      opacity: 0.95,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const border = new THREE.Mesh(this.outlineGeometry(points), outlineMaterial);
    border.visible = this.data.outline === 'always';
    group.add(border);
    this.disposables.push(fill.geometry, fillMaterial, border.geometry, outlineMaterial);

    if (hasMedia) this.loadMedia(fillMaterial);

    if (this.data.showLabel && this.data.label) {
      const ring = outline(points, 8).map(dirToAngles);
      const below = { yaw: centroid(points).yaw, pitch: Math.min(...ring.map((p) => p.pitch)) - 2.5 };
      const position = anglesToDir(below).map((value) => value * (REGION_RADIUS - 2));
      const text = document.createElement('a-text');
      text.setAttribute('value', this.data.label);
      text.setAttribute('align', 'center');
      text.setAttribute('color', '#ffffff');
      text.setAttribute('width', 70);
      text.setAttribute('position', position.join(' '));
      text.addEventListener('loaded', () => text.object3D.lookAt(0, 0, 0));
      this.el.appendChild(text);
    }

    this.el.setObject3D('mesh', group);
    this.el.classList.add('clickable');

    this.hoverTarget = this.el;
    this.onEnter = () => {
      if (this.data.outline !== 'never') border.visible = true;
      if (!hasMedia) fillMaterial.opacity = 0.32;
      document.body.classList.add('hotspot-hover');
    };
    this.onLeave = () => {
      border.visible = this.data.outline === 'always';
      if (!hasMedia) fillMaterial.opacity = 0.16;
      document.body.classList.remove('hotspot-hover');
    };
    this.el.addEventListener('mouseenter', this.onEnter);
    this.el.addEventListener('mouseleave', this.onLeave);
  },

  // Grid over the media quad; the image's top-left sits on the first corner,
  // turned clockwise in quarter steps by mediaRotation.
  mediaGeometry(points) {
    const THREE = AFRAME.THREE;
    const quad = mediaQuad(points);
    const turns = ((Math.round(this.data.mediaRotation / 90) % 4) + 4) % 4;
    const surface = quadSurface(quad.map((_, i) => quad[(i + turns) % 4]));
    const n = SURFACE_SEGMENTS;
    const positions = [];
    const uvs = [];
    const indices = [];
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const d = surface(i / n, j / n);
        positions.push(d[0] * REGION_RADIUS, d[1] * REGION_RADIUS, d[2] * REGION_RADIUS);
        uvs.push(i / n, 1 - j / n);
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        indices.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    return geometry;
  },

  // Fan from the centre to the outline, for regions without media.
  areaGeometry(points) {
    const THREE = AFRAME.THREE;
    const ring = outline(points, 12);
    const centre = anglesToDir(centroid(points));
    const positions = [centre, ...ring].flatMap((d) => d.map((value) => value * REGION_RADIUS));
    const indices = [];
    for (let i = 0; i < ring.length; i++) indices.push(0, 1 + i, 1 + ((i + 1) % ring.length));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    return geometry;
  },

  // Thin band along the outline, grown towards the centre of the region.
  outlineGeometry(points) {
    const THREE = AFRAME.THREE;
    const ring = outline(points, 24);
    const centre = anglesToDir(centroid(points));
    const radius = REGION_RADIUS - 0.5;
    const width = Math.tan(OUTLINE_WIDTH_DEG * Math.PI / 180);
    const positions = [];
    const indices = [];
    ring.forEach((b, i) => {
      const along = b[0] * centre[0] + b[1] * centre[1] + b[2] * centre[2];
      const toward = centre.map((value, axis) => value - b[axis] * along);
      const length = Math.hypot(...toward) || 1;
      const inner = b.map((value, axis) => value + (toward[axis] / length) * width);
      const innerLength = Math.hypot(...inner);
      positions.push(...b.map((value) => value * radius));
      positions.push(...inner.map((value) => (value / innerLength) * radius));
      const next = (i + 1) % ring.length;
      indices.push(i * 2, i * 2 + 1, next * 2, next * 2, i * 2 + 1, next * 2 + 1);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    return geometry;
  },

  loadMedia(material) {
    const THREE = AFRAME.THREE;
    const apply = (texture) => {
      if (this.removed) {
        texture.dispose();
        return;
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      material.map = texture;
      material.visible = true;
      material.needsUpdate = true;
      this.disposables.push(texture);
    };
    if (this.data.mediaKind === 'video') {
      const video = document.createElement('video');
      video.crossOrigin = 'anonymous';
      video.loop = this.data.mediaLoop;
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = this.data.mediaSrc;
      if (this.data.mediaAutoplay) video.play().catch(() => {});
      this.mediaVideo = video;
      const texture = new THREE.VideoTexture(video);
      // A paused video still has to show its current frame.
      this.onVideoFrame = () => {
        texture.needsUpdate = true;
      };
      this.onVideoEnded = () => this.el.emit('mediaended', null, false);
      video.addEventListener('loadeddata', this.onVideoFrame);
      video.addEventListener('seeked', this.onVideoFrame);
      video.addEventListener('ended', this.onVideoEnded);
      apply(texture);
    } else {
      // Hidden until the image arrives, so the region never flashes white.
      material.visible = false;
      new THREE.TextureLoader().load(this.data.mediaSrc, apply);
    }
  },

  // Fades the video's sound towards what the viewer should hear right now.
  tick(time, delta) {
    const video = this.mediaVideo;
    if (!video || this.data.mediaSound === 'off') return;
    let target = 0;
    if (sound.enabled && !sound.ducked && !video.paused && soundUnlocked()) {
      target = this.data.mediaSound === 'on' ? 1 : this.viewGain();
    }
    this.gain = (this.gain || 0) + (target - (this.gain || 0)) * Math.min(1, delta / SOUND_FADE_MS);
    if (Math.abs(target - this.gain) < 0.01) this.gain = target;
    // Muting as well as lowering the volume, for devices with a fixed volume.
    const muted = this.gain < 0.01;
    if (video.muted !== muted) video.muted = muted;
    if (!muted) video.volume = this.gain;
  },

  // 1 while the region is in view, falling to 0 as it moves out of it. The
  // view narrows with the zoom, so zooming in also focuses the sound.
  viewGain() {
    const THREE = AFRAME.THREE;
    const camera = this.el.sceneEl.camera;
    if (!camera) return 0;
    this.eye ||= new THREE.Vector3();
    this.forward ||= new THREE.Vector3();
    this.toCentre ||= new THREE.Vector3();
    camera.getWorldPosition(this.eye);
    camera.getWorldDirection(this.forward);
    const angle = this.forward.angleTo(this.toCentre.copy(this.centre).sub(this.eye));
    const halfView = Math.atan(
      Math.tan(camera.fov * Math.PI / 360) * Math.max(1, camera.aspect) / camera.zoom
    );
    const full = halfView * SOUND_FULL_VIEW_SHARE;
    const silent = halfView + SOUND_FADE_BEYOND_VIEW;
    const t = Math.max(0, Math.min(1, (silent - angle) / (silent - full)));
    return t * t * (3 - 2 * t);
  },

  toggleMedia() {
    const video = this.mediaVideo;
    if (!video) return;
    if (video.paused || video.ended) video.play().catch(() => {});
    else video.pause();
  },

  restartMedia() {
    const video = this.mediaVideo;
    if (!video) return;
    video.currentTime = 0;
    video.play().catch(() => {});
  },

  remove() {
    this.removed = true;
    this.hoverTarget?.removeEventListener('mouseenter', this.onEnter);
    this.hoverTarget?.removeEventListener('mouseleave', this.onLeave);
    document.body.classList.remove('hotspot-hover');
    if (this.mediaVideo) {
      this.mediaVideo.removeEventListener('loadeddata', this.onVideoFrame);
      this.mediaVideo.removeEventListener('seeked', this.onVideoFrame);
      this.mediaVideo.removeEventListener('ended', this.onVideoEnded);
      this.mediaVideo.pause();
      this.mediaVideo.removeAttribute('src');
      this.mediaVideo.load();
    }
    for (const item of this.disposables || []) item.dispose();
    if (this.el.getObject3D('mesh')) this.el.removeObject3D('mesh');
  },
});
