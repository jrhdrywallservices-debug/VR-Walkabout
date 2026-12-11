// Geometry shared by the 2D hotspot map and the 3D viewer.
// A region hotspot is a list of {yaw, pitch} corners on the panorama. Its
// edges are great-circle arcs: a straight real-world edge seen from the camera
// is exactly such an arc, so it follows the curve the edge has in the flat
// (equirectangular) panorama image.
//
// Convention (matches util.js and the panorama builder): yaw 0° faces -Z and
// is the horizontal centre of the panorama image, positive yaw turns left,
// positive pitch looks up.

const DEG = Math.PI / 180;

export function anglesToDir({ yaw, pitch }) {
  const y = yaw * DEG;
  const p = pitch * DEG;
  return [-Math.cos(p) * Math.sin(y), Math.sin(p), -Math.cos(p) * Math.cos(y)];
}

export function dirToAngles([x, y, z]) {
  const length = Math.hypot(x, y, z) || 1;
  return {
    yaw: Math.atan2(-x, -z) / DEG,
    pitch: Math.asin(Math.max(-1, Math.min(1, y / length))) / DEG,
  };
}

// Panorama image coordinates, both 0..1 (x left→right, y top→bottom).
export function anglesToMap({ yaw, pitch }) {
  const x = (180 - yaw) / 360;
  return { x: x - Math.floor(x), y: (90 - pitch) / 180 };
}

export function mapToAngles({ x, y }) {
  return {
    yaw: 180 - (x === 1 ? 1 : x - Math.floor(x)) * 360,
    pitch: Math.max(-89.5, Math.min(89.5, 90 - y * 180)),
  };
}

const normalize = ([x, y, z]) => {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
};

// Unit directions along the great-circle arc from a to b, inclusive.
export function arc(a, b, steps) {
  const from = anglesToDir(a);
  const to = anglesToDir(b);
  const dot = Math.max(-1, Math.min(1, from[0] * to[0] + from[1] * to[1] + from[2] * to[2]));
  const angle = Math.acos(dot);
  const sin = Math.sin(angle);
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const wa = sin < 1e-6 ? 1 - t : Math.sin((1 - t) * angle) / sin;
    const wb = sin < 1e-6 ? t : Math.sin(t * angle) / sin;
    out.push(normalize([
      from[0] * wa + to[0] * wb,
      from[1] * wa + to[1] * wb,
      from[2] * wa + to[2] * wb,
    ]));
  }
  return out;
}

// Closed outline of a region as unit directions.
export function outline(points, stepsPerEdge = 24) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    out.push(...arc(points[i], points[(i + 1) % points.length], stepsPerEdge).slice(0, -1));
  }
  return out;
}

// Map-space positions of the corners with x unwrapped so that neighbouring
// corners never jump across the left/right seam of the panorama.
function unwrappedCorners(points) {
  const out = [];
  for (const point of points) {
    const m = anglesToMap(point);
    if (out.length) m.x -= Math.round(m.x - out[out.length - 1].x);
    out.push(m);
  }
  return out;
}

// Four corners (top-left, top-right, bottom-right, bottom-left as seen in the
// panorama image) that carry the media. Regions with another corner count use
// their bounding box.
export function mediaQuad(points) {
  if (points.length === 4) return points;
  const corners = unwrappedCorners(points);
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({
    yaw: 180 - x * 360,
    pitch: 90 - y * 180,
  }));
}

// Orders freshly clicked corners clockwise in the image starting at the
// top-left, so the media is upright whatever order they were clicked in.
export function orderCorners(points) {
  const corners = unwrappedCorners(points).map((c, index) => ({ ...c, index }));
  const cx = corners.reduce((sum, c) => sum + c.x, 0) / corners.length;
  const cy = corners.reduce((sum, c) => sum + c.y, 0) / corners.length;
  // Degrees, so horizontal and vertical distances are comparable.
  const dx = (c) => (c.x - cx) * 360;
  const dy = (c) => (c.y - cy) * 180;
  corners.sort((a, b) => Math.atan2(dy(a), dx(a)) - Math.atan2(dy(b), dx(b)));
  let first = 0;
  for (let i = 1; i < corners.length; i++) {
    if (dx(corners[i]) + dy(corners[i]) < dx(corners[first]) + dy(corners[first])) first = i;
  }
  return corners.map((_, i) => points[corners[(first + i) % corners.length].index]);
}

// Returns (u, v) → unit direction across a quad, u and v in 0..1 from the
// first corner. The corner rays are weighted so they are the image of a
// parallelogram, which makes the interpolation perspective-correct: media
// looks like it lies on the real surface instead of bulging.
export function quadSurface(quad) {
  const [d0, d1, d2, d3] = quad.map(anglesToDir);
  // Solve w0·d0 − w1·d1 + w2·d2 = d3.
  const det3 = (a, b, c) =>
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
    b[0] * (a[1] * c[2] - a[2] * c[1]) +
    c[0] * (a[1] * b[2] - a[2] * b[1]);
  const n1 = d1.map((value) => -value);
  const det = det3(d0, n1, d2);
  let weights = [1, 1, 1, 1];
  if (Math.abs(det) > 1e-9) {
    const solved = [det3(d3, n1, d2) / det, det3(d0, d3, d2) / det, det3(d0, n1, d3) / det, 1];
    if (solved.every((w) => Number.isFinite(w) && w > 0.05 && w < 20)) weights = solved;
  }
  const corners = [d0, d1, d2, d3].map((d, i) => d.map((value) => value * weights[i]));
  return (u, v) => {
    const k = [(1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v];
    return normalize([0, 1, 2].map((axis) =>
      corners[0][axis] * k[0] + corners[1][axis] * k[1] + corners[2][axis] * k[2] + corners[3][axis] * k[3]
    ));
  };
}

export function centroid(points) {
  const sum = [0, 0, 0];
  for (const point of points) {
    const d = anglesToDir(point);
    sum[0] += d[0];
    sum[1] += d[1];
    sum[2] += d[2];
  }
  return dirToAngles(sum);
}

export const isRegion = (hotspot) => Array.isArray(hotspot.points) && hotspot.points.length >= 3;
