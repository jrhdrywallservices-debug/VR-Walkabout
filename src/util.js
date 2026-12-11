// Spherical coordinate helpers.
// Convention: yaw 0° faces -Z (A-Frame camera default), positive yaw turns left.
// Pitch positive looks up. Hotspots sit on a sphere around the camera.

export const CAMERA_HEIGHT = 1.6;
export const HOTSPOT_RADIUS = 15;

const DEG = Math.PI / 180;

export function yawPitchToPosition(yawDeg, pitchDeg, r = HOTSPOT_RADIUS) {
  const yaw = yawDeg * DEG;
  const pitch = pitchDeg * DEG;
  return {
    x: -r * Math.cos(pitch) * Math.sin(yaw),
    y: CAMERA_HEIGHT + r * Math.sin(pitch),
    z: -r * Math.cos(pitch) * Math.cos(yaw),
  };
}

export function pointToYawPitch(point) {
  const dx = point.x;
  const dy = point.y - CAMERA_HEIGHT;
  const dz = point.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  return {
    yaw: Math.atan2(-dx, -dz) / DEG,
    pitch: Math.asin(Math.max(-1, Math.min(1, dy / len))) / DEG,
  };
}
