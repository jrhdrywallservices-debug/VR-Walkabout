// A-Frame component rendering a clickable hotspot:
// a colored disc with an icon, a text label, hover feedback.
// Billboarded toward the camera position (camera never translates).

import { CAMERA_HEIGHT } from '../util.js';

const COLORS = {
  nav: { bg: '#1d9bf0', hover: '#53b8ff' },
  info: { bg: '#f59e0b', hover: '#ffc04d' },
};

AFRAME.registerComponent('hotspot', {
  schema: {
    type: { default: 'nav', oneOf: ['nav', 'info'] },
    label: { default: '' },
  },

  init() {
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
    this.bg = bg;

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

    this.el.appendChild(bg);
    this.el.appendChild(ring);
    this.el.appendChild(icon);
    this.el.appendChild(text);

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

  remove() {
    this.bg?.removeEventListener('mouseenter', this.onEnter);
    this.bg?.removeEventListener('mouseleave', this.onLeave);
    document.body.classList.remove('hotspot-hover');
  },
});
