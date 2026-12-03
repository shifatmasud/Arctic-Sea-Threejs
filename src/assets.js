import * as THREE from 'three';

// =========================================================================
// ARCTIC AURORA SCENE CONSTANTS & REAL AMBIENTCG CC0 ICE/SNOW PBR SCANS
// Downloaded & optimized from AmbientCG (Ice003 + Snow006, 512px mobile VRAM!)
// =========================================================================

export const WATER_LEVEL = 0.0;
export const DEFAULT_NIGHT_EXPOSURE = 1.15;

// Cool polar moonlight + upper-right aurora key directions
export const MOON_DIRECTION = new THREE.Vector3(0.38, 0.44, -0.81).normalize();
export const AURORA_LIGHT_DIR = new THREE.Vector3(0.34, 0.56, -0.75).normalize();

export const ARCTIC_LIGHT_UNIFORMS = {
  uTime: { value: 0.0 },
  uMoonDir: { value: MOON_DIRECTION.clone() },
  uAuroraDir: { value: AURORA_LIGHT_DIR.clone() },
  uAuroraIntensity: { value: 1.0 },
  uWaveScale: { value: 1.0 },
};

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

import { AMBIENTCG_URIS } from './iceTextures.js';
export { AMBIENTCG_URIS };

const _texLoader = new THREE.TextureLoader();

export function loadRealScanTex(url, isColor = true) {
  const tex = _texLoader.load(url);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return tex;
}

export const REAL_SCANS = {
  iceColor:  loadRealScanTex(AMBIENTCG_URIS.iceColor, true),
  iceNor:    loadRealScanTex(AMBIENTCG_URIS.iceNor, false),
  iceRough:  loadRealScanTex(AMBIENTCG_URIS.iceRough, false),
  snowColor: loadRealScanTex(AMBIENTCG_URIS.snowColor, true),
  snowNor:   loadRealScanTex(AMBIENTCG_URIS.snowNor, false),
  snowRough: loadRealScanTex(AMBIENTCG_URIS.snowRough, false),
};

export function applyScanAnisotropy(maxAniso) {
  const a = Math.min(8, Math.max(1, maxAniso || 1));
  Object.values(REAL_SCANS).forEach((t) => { t.anisotropy = a; });
}

// Major static ice bodies for bathymetry & wake damping
export const ICE_COLLIDERS = [
  { x: -11.4, z:  16.0, rx: 7.4, rz: 5.2, isForeground: true },
  { x:  11.8, z:  16.4, rx: 7.2, rz: 5.0, isForeground: true },
  { x: -19.2, z: -27.5, rx: 14.0, rz: 9.8, isHero: true },
  { x:  20.2, z: -31.0, rx: 10.6, rz: 7.8, isHero: true },
];

export function getIceSignedDistance(x, z) {
  let minSd = 999.0;
  for (let i = 0; i < ICE_COLLIDERS.length; i++) {
    const c = ICE_COLLIDERS[i];
    const dx = (x - c.x) / c.rx;
    const dz = (z - c.z) / c.rz;
    const d = (Math.hypot(dx, dz) - 1.0) * Math.min(c.rx, c.rz);
    if (d < minSd) minSd = d;
  }
  return minSd;
}

export function getSeaBedHeight(x, z) {
  const iceSd = getIceSignedDistance(x, z);
  const shelfLift = 1.0 - smoothstep(-1.5, 6.5, iceSd);
  return -18.0 + shelfLift * 16.0;
}
