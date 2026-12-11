// Chroma key for the media on a hotspot's area: pixels close to the key
// colour become transparent, so a green-screen video shows the panorama
// around its subject. Closeness is the distance between the chroma of the two
// colours (how blue and how red they are, brightness left out).
//
// Tolerance and softness are fractions of how colourful the key colour is: a
// tolerance of 1 reaches as far as grey. The same setting therefore suits a
// pure green and the duller green of a real screen.
//
// The viewer applies it in the shader of the area's material, the editor
// preview on canvas pixels; both use the same formula.

export const KEY_DEFAULTS = { color: '#00ff00', tolerance: 0.75, softness: 0.15 };
const MIN_KEY_CHROMA = 0.05; // a grey key colour still hides the colours nearest to it

export const keyOf = (hotspot) => ({
  color: /^#[0-9a-f]{6}$/i.test(hotspot.mediaKeyColor) ? hotspot.mediaKeyColor : KEY_DEFAULTS.color,
  tolerance: hotspot.mediaKeyTolerance ?? KEY_DEFAULTS.tolerance,
  softness: hotspot.mediaKeySoftness ?? KEY_DEFAULTS.softness,
});

// Blue- and red-difference chroma (BT.601) of an sRGB colour, channels 0..1.
const chroma = (r, g, b) => [
  -0.168736 * r - 0.331264 * g + 0.5 * b,
  0.5 * r - 0.418688 * g - 0.081312 * b,
];

// The chroma of the key colour, and the distances from it at which a pixel is
// removed completely (`from`) and kept completely (`to`).
function keyRange({ color, tolerance, softness }) {
  const channels = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255);
  const key = chroma(...channels);
  const scale = Math.max(Math.hypot(...key), MIN_KEY_CHROMA);
  const from = tolerance * scale;
  return { chroma: key, from, to: from + Math.max(softness * scale, 0.001) };
}

// Applies the key to canvas pixels (an ImageData), in place.
export function keyPixels(pixels, key) {
  const { chroma: [keyBlue, keyRed], from, to } = keyRange(key);
  const { data } = pixels;
  for (let i = 0; i < data.length; i += 4) {
    const [blue, red] = chroma(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255);
    const t = Math.max(0, Math.min(1, (Math.hypot(blue - keyBlue, red - keyRed) - from) / (to - from)));
    const kept = t * t * (3 - 2 * t);
    if (kept === 1) continue;
    // A half-removed edge pixel also loses its colour, or it would leave a
    // fringe of the key colour around the subject.
    const grey = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    for (let channel = 0; channel < 3; channel++) {
      data[i + channel] = grey + (data[i + channel] - grey) * kept;
    }
    data[i + 3] *= kept;
  }
}

const SHADER_UNIFORMS = /* glsl */`
uniform vec2 keyChroma;
uniform vec2 keyRange;
`;

// Runs right after the texture is read, where its colour is linear.
const SHADER_KEY = /* glsl */`
#ifdef USE_MAP
	vec3 keyLinear = sampledDiffuseColor.rgb;
	vec3 keySrgb = mix(keyLinear * 12.92, 1.055 * pow(keyLinear, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, keyLinear));
	vec2 keyPixel = vec2(dot(keySrgb, vec3(-0.168736, -0.331264, 0.5)), dot(keySrgb, vec3(0.5, -0.418688, -0.081312)));
	float keyKept = smoothstep(keyRange.x, keyRange.y, distance(keyPixel, keyChroma));
	diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, keyKept);
	diffuseColor.a *= keyKept;
#endif
`;

// Makes a transparent three.js basic material leave the key colour out of its texture.
export function keyMaterial(material, key) {
  const range = keyRange(key);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.keyChroma = { value: range.chroma };
    shader.uniforms.keyRange = { value: [range.from, range.to] };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>${SHADER_UNIFORMS}`)
      .replace('#include <map_fragment>', `#include <map_fragment>${SHADER_KEY}`);
  };
}
