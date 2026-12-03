import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  WATER_LEVEL,
  MOON_DIRECTION,
  DEFAULT_NIGHT_EXPOSURE,
  ARCTIC_LIGHT_UNIFORMS,
  applyScanAnisotropy,
} from './assets.js';
import { NoaaFFTOcean, NOAA_BUOY_METADATA } from './fftOcean.js';
import { createArcticSkyAndAurora } from './skyAurora.js';
import { createArcticIcebergsAndFloes } from './icebergs.js';
import { createArcticOcean } from './oceanWater.js';

// Art-directed cinematic camera framing: horizon ~42% from bottom, wide open aurora sea channel!
const CAMERA_PRESETS = {
  vista:    { label: 'Arctic Vista',    pos: [0.0,  3.60, 25.5],  target: [0.6,  4.50, -26.0] },
  floes:    { label: 'Ice Floe Drift',  pos: [-3.4, 2.30, 15.2],  target: [-9.2, 1.80, -16.0] },
  aurora:   { label: 'Aurora Mirror',   pos: [-6.5, 3.60, 22.0],  target: [11.0, 9.80, -32.0] },
  overlook: { label: 'Glacier Ridge',   pos: [20.5, 9.60, 27.5],  target: [-3.0, 3.20, -22.0] },
};

function createArcticAudioEngine() {
  let ctx = null, masterGain = null, swellGain = null, windFilter = null, delayNode = null;
  let enabled = false, initialized = false, lastDropMs = 0;
  const CHIMES = [392.0, 440.0, 523.25, 587.33, 659.25, 783.99];

  function makePinkNoise(audioCtx) {
    const len = audioCtx.sampleRate * 4;
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.042;
      b6 = white * 0.115926;
    }
    return buf;
  }

  function init() {
    if (initialized) return true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
      masterGain = ctx.createGain();
      masterGain.gain.value = 0.0;
      masterGain.connect(ctx.destination);

      const pinkBuf = makePinkNoise(ctx);

      const swellSrc = ctx.createBufferSource();
      swellSrc.buffer = pinkBuf; swellSrc.loop = true;
      const swellFilter = ctx.createBiquadFilter();
      swellFilter.type = 'lowpass'; swellFilter.frequency.value = 185;
      swellGain = ctx.createGain(); swellGain.gain.value = 0.36;
      swellSrc.connect(swellFilter); swellFilter.connect(swellGain); swellGain.connect(masterGain);
      swellSrc.start();

      const windSrc = ctx.createBufferSource();
      windSrc.buffer = pinkBuf; windSrc.loop = true;
      windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass'; windFilter.frequency.value = 330; windFilter.Q.value = 1.1;
      const windGain = ctx.createGain(); windGain.gain.value = 0.15;
      windSrc.connect(windFilter); windFilter.connect(windGain); windGain.connect(masterGain);
      windSrc.start();

      delayNode = ctx.createDelay(0.8); delayNode.delayTime.value = 0.34;
      const fb = ctx.createGain(); fb.gain.value = 0.36;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400;
      delayNode.connect(lp); lp.connect(fb); fb.connect(delayNode); lp.connect(masterGain);

      initialized = true;
      return true;
    } catch (e) { return false; }
  }

  return {
    setEnabled(on) {
      enabled = !!on;
      if (enabled && !init()) return false;
      if (!ctx || !masterGain) return false;
      try {
        if (enabled && ctx.state === 'suspended') ctx.resume();
        const now = ctx.currentTime;
        masterGain.gain.cancelScheduledValues(now);
        masterGain.gain.setTargetAtTime(enabled ? 0.50 : 0.0, now, 0.30);
      } catch (e) {}
      return enabled;
    },
    triggerWaterDrop(panX, intensity) {
      if (!enabled || !ctx || !masterGain) return;
      const nowMs = performance.now();
      if (nowMs - lastDropMs < 150) return;
      lastDropMs = nowMs;
      try {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        const note = CHIMES[Math.floor(Math.random() * CHIMES.length)];
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note * 0.94, now);
        osc.frequency.exponentialRampToValueAtTime(note, now + 0.06);
        const amp = Math.min(0.09, 0.03 + intensity * 0.055);
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(amp, now + 0.025);
        env.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);
        osc.connect(env);
        if (typeof ctx.createStereoPanner === 'function') {
          const panner = ctx.createStereoPanner();
          panner.pan.value = Math.max(-0.85, Math.min(0.85, panX));
          env.connect(panner); panner.connect(masterGain);
          if (delayNode) panner.connect(delayNode);
        } else {
          env.connect(masterGain);
          if (delayNode) env.connect(delayNode);
        }
        osc.start(now); osc.stop(now + 0.90);
      } catch (e) {}
    },
  };
}

function initArcticAuroraScene() {
  const root = document.getElementById('root');
  if (!root) return;

  const container = document.createElement('div');
  container.style.cssText = 'width:100%;height:100%;position:relative;overflow:hidden;';
  root.appendChild(container);

  const width = container.clientWidth || window.innerWidth || 1280;
  const height = container.clientHeight || window.innerHeight || 720;

  // Shade Device Lab unified pipeline: mobile caps DPR 0.90 + antialias: false
  const isMobileDev = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
    || Math.min(window.innerWidth || 1280, window.innerHeight || 720) <= 520;
  const renderer = new THREE.WebGLRenderer({
    antialias: !isMobileDev,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  });
  applyScanAnisotropy(renderer.capabilities.getMaxAnisotropy());

  const getBaseDpr = () => Math.min(window.devicePixelRatio || 1, isMobileDev ? 0.90 : 1.2);
  let curDpr = getBaseDpr();
  renderer.setPixelRatio(curDpr);
  renderer.setSize(width, height);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2('#242f54', 0.0038);

  const getVistaFraming = (w, h) => {
    const isPortrait = (w / Math.max(1, h)) < 0.75;
    return isPortrait
      ? { fov: 55, pos: [0.0, 4.8, 28.0], target: [0.6, 5.2, -26.0] }
      : { fov: 45, pos: CAMERA_PRESETS.vista.pos, target: CAMERA_PRESETS.vista.target };
  };
  const initVista = getVistaFraming(width, height);
  const camera = new THREE.PerspectiveCamera(initVista.fov, width / height, 0.25, 340);
  camera.position.set(...initVista.pos);
  camera.lookAt(...initVista.target);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...initVista.target);
  controls.enableDamping = true;
  controls.enabled = false;
  controls.dampingFactor = 0.06;
  controls.maxPolarAngle = Math.PI * 0.492;
  controls.minDistance = 8;
  controls.maxDistance = 72;
  controls.update();

  // Calm Polar Night Lighting Rig
  const hemiLight = new THREE.HemisphereLight('#8cb8e8', '#16365c', 1.75);
  scene.add(hemiLight);

  const moonLight = new THREE.DirectionalLight('#cce6ff', 2.35);
  moonLight.position.copy(MOON_DIRECTION).multiplyScalar(86);
  moonLight.target.position.set(0, 0, -18);
  moonLight.castShadow = true;
  moonLight.shadow.mapSize.set(1024, 1024);
  moonLight.shadow.bias = -0.0006;
  moonLight.shadow.normalBias = 0.06;
  Object.assign(moonLight.shadow.camera, {
    left: -52, right: 52, top: 40, bottom: -40, near: 20, far: 185,
  });
  scene.add(moonLight);
  scene.add(moonLight.target);

  const auroraFill = new THREE.DirectionalLight('#54f0b0', 0.96);
  auroraFill.position.set(28, 40, -48);
  scene.add(auroraFill);

  const frontFill = new THREE.DirectionalLight('#84b2e4', 0.72);
  frontFill.position.set(-24, 14, 34);
  scene.add(frontFill);

  // Real NOAA NDBC 46060 2D FFT Ocean Solver (N=64, <0.35ms, dual non-tiling cascades!)
  const fftOcean = new NoaaFFTOcean(64, 92.0);

  const skyAurora = createArcticSkyAndAurora();
  scene.add(skyAurora.group);

  const icebergs = createArcticIcebergsAndFloes(fftOcean);
  scene.add(icebergs.group);

  const water = createArcticOcean(MOON_DIRECTION, renderer, fftOcean);
  // Shade Device Lab ROI #1: Hide sky + distant peaks during underwater refract pass!
  water.setRefractOnlyHide([skyAurora.group, icebergs.distantGroup]);
  scene.add(water.mesh);

  renderer.shadowMap.needsUpdate = true;

  // Single-Pass Post-FX: Shared FXAA + Wider Softer Aurora Bloom + Sky Early-Out SSAO + ACES Polar Grade
  const rtW = Math.max(1, Math.round(width * curDpr));
  const rtH = Math.max(1, Math.round(height * curDpr));
  const postRT = new THREE.WebGLRenderTarget(rtW, rtH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
  });
  postRT.depthTexture = new THREE.DepthTexture(rtW, rtH);
  postRT.depthTexture.type = THREE.UnsignedIntType;
  const postScene = new THREE.Scene();
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const postMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDiffuse:     { value: postRT.texture },
      tDepth:       { value: postRT.depthTexture },
      uTexelSize:   { value: new THREE.Vector2(1.0 / rtW, 1.0 / rtH) },
      uBloomWeight: { value: 0.42 },
      uExposure:    { value: DEFAULT_NIGHT_EXPOSURE },
    },
    vertexShader: /* glsl */ `out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform sampler2D tDiffuse;
      uniform sampler2D tDepth;
      uniform vec2 uTexelSize;
      uniform float uBloomWeight;
      uniform float uExposure;
      in vec2 vUv;
      out vec4 fragColor;

      float getLinearDepth(vec2 uv) {
        float z = texture(tDepth, clamp(uv, vec2(0.002), vec2(0.998))).r;
        float n = 0.25, f = 340.0;
        return (2.0 * n * f) / (f + n - (z * 2.0 - 1.0) * (f - n));
      }

      float fxaaLuma(vec3 rgb) {
        float l = dot(rgb, vec3(0.299, 0.587, 0.114));
        return sqrt(l / (1.0 + l));
      }

      void main() {
        vec3 col = texture(tDiffuse, vUv).rgb;

        // 1. 5-tap luma FXAA
        vec2 dUv = uTexelSize * 0.75;
        vec3 rgbNW = texture(tDiffuse, clamp(vUv + vec2(-dUv.x, -dUv.y), vec2(0.001), vec2(0.999))).rgb;
        vec3 rgbNE = texture(tDiffuse, clamp(vUv + vec2( dUv.x, -dUv.y), vec2(0.001), vec2(0.999))).rgb;
        vec3 rgbSW = texture(tDiffuse, clamp(vUv + vec2(-dUv.x,  dUv.y), vec2(0.001), vec2(0.999))).rgb;
        vec3 rgbSE = texture(tDiffuse, clamp(vUv + vec2( dUv.x,  dUv.y), vec2(0.001), vec2(0.999))).rgb;
        {
          float lumaM  = fxaaLuma(col);
          float lumaNW = fxaaLuma(rgbNW);
          float lumaNE = fxaaLuma(rgbNE);
          float lumaSW = fxaaLuma(rgbSW);
          float lumaSE = fxaaLuma(rgbSE);
          float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
          float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
          if ((lumaMax - lumaMin) > max(0.028, lumaMax * 0.07)) {
            vec2 dir = vec2(
              -((lumaNW + lumaNE) - (lumaSW + lumaSE)),
               ((lumaNW + lumaSW) - (lumaNE + lumaSE))
            );
            float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 0.0078125);
            float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
            dir = clamp(dir * rcpDirMin, vec2(-2.5), vec2(2.5)) * uTexelSize;
            vec3 rgbA = 0.5 * (
              texture(tDiffuse, clamp(vUv + dir * (1.0 / 3.0 - 0.5), vec2(0.001), vec2(0.999))).rgb +
              texture(tDiffuse, clamp(vUv + dir * (2.0 / 3.0 - 0.5), vec2(0.001), vec2(0.999))).rgb
            );
            vec3 rgbB = rgbA * 0.5 + 0.25 * (
              texture(tDiffuse, clamp(vUv + dir * -0.5, vec2(0.001), vec2(0.999))).rgb +
              texture(tDiffuse, clamp(vUv + dir *  0.5, vec2(0.001), vec2(0.999))).rgb
            );
            float lumaB = fxaaLuma(rgbB);
            col = (lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB;
          }
        }

        // 2. Wide dreamy selective aurora bloom (2-ring 8-tap soft halo for big blurry aurora glow!)
        vec2 bUv1 = uTexelSize * 5.5;
        vec2 bUv2 = uTexelSize * 12.0;
        vec3 bAcc = vec3(0.0);
        vec2 bOffs[4] = vec2[4](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), vec2(1.0, 1.0));
        for (int i = 0; i < 4; i++) {
          vec3 s1 = texture(tDiffuse, clamp(vUv + bOffs[i] * bUv1, vec2(0.003), vec2(0.997))).rgb;
          vec3 s2 = texture(tDiffuse, clamp(vUv + bOffs[i] * bUv2, vec2(0.003), vec2(0.997))).rgb;
          float aur1 = smoothstep(0.06, 0.36, s1.g - max(s1.r, s1.b) * 0.85) + smoothstep(0.95, 1.50, max(s1.g, max(s1.r, s1.b)));
          float aur2 = smoothstep(0.05, 0.34, s2.g - max(s2.r, s2.b) * 0.85) + smoothstep(0.95, 1.50, max(s2.g, max(s2.r, s2.b)));
          bAcc += s1 * clamp(aur1, 0.0, 1.0) * 0.60;
          bAcc += s2 * clamp(aur2, 0.0, 1.0) * 0.40;
        }
        col += (bAcc * 0.25) * uBloomWeight;

        // 3. Shade Device Lab ROI #3: Sky Early-Out SSAO (skip all depth taps when centerDepth > 48m!)
        float centerDepth = getLinearDepth(vUv);
        if (centerDepth <= 48.0) {
          float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          float occ = 0.0;
          float aoRad = clamp(0.008 * (12.0 / max(centerDepth, 3.0)), 0.0022, 0.010);
          float ang0 = ign * 1.570796;
          mat2 rot = mat2(cos(ang0), -sin(ang0), sin(ang0), cos(ang0));
          vec2 aoDirs[4] = vec2[4](vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0));
          for (int k = 0; k < 4; k++) {
            float sDepth = getLinearDepth(vUv + (rot * aoDirs[k]) * aoRad);
            float diff = centerDepth - sDepth;
            occ += smoothstep(0.08, 0.45, diff) * smoothstep(1.5, 0.25, abs(diff));
          }
          float ssao = 1.0 - clamp((occ * 0.25) * 0.22, 0.0, 0.14);
          col *= mix(vec3(0.76, 0.84, 0.94), vec3(1.0), ssao);
        }

        // 4. Subtle vignette + ACES Filmic tone mapping
        col *= 1.0 - dot(vUv - 0.5, vUv - 0.5) * 0.20;
        col *= uExposure;
        const mat3 acesM1 = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
        const mat3 acesM2 = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
        vec3 av = acesM1 * col;
        col = clamp(acesM2 * ((av * (av + 0.0245786) - 0.000090537) / (av * (0.983729 * av + 0.4329510) + 0.238081)), 0.0, 1.0);
        col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));

        // 5. Cinematic Calm Polar Night Color Grade
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        vec3 shadowTint = vec3(0.92, 0.96, 1.08);
        vec3 midTint    = vec3(0.95, 1.01, 1.04);
        vec3 highTint   = vec3(0.97, 1.03, 1.01);
        vec3 grade = mix(shadowTint, midTint, smoothstep(0.05, 0.42, luma));
        grade = mix(grade, highTint, smoothstep(0.42, 0.86, luma));
        col *= grade;

        col = mix(col + vec3(0.012, 0.018, 0.032), col, smoothstep(0.0, 0.26, luma));
        col = mix(col, col * col * (3.0 - 2.0 * col), 0.10);

        fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
  });
  postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat));

  const audioEngine = createArcticAudioEngine();
  let orbitLocked = true;
  let soundOn = false;
  let panelOpen = false;
  let cameraGoal = null;

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2(0, 0);
  const waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -WATER_LEVEL);
  const waterHit = new THREE.Vector3();
  let lastWakeMs = 0, lastHitX = 999, lastHitZ = 999, lastPtrX = 0, lastPtrY = 0;
  let downX = 0, downY = 0;
  let cachedRect = container.getBoundingClientRect();

  function intersectWater(clientX, clientY) {
    const rect = cachedRect;
    if (!rect.width || !rect.height) return null;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    pointerNdc.set(nx, ny);
    raycaster.setFromCamera(pointerNdc, camera);
    if (raycaster.ray.intersectPlane(waterPlane, waterHit)) {
      if (Math.abs(waterHit.x) < 28 && waterHit.z > -30 && waterHit.z < 26) {
        return { x: waterHit.x, z: waterHit.z, nx, ny };
      }
    }
    return { x: null, z: null, nx, ny };
  }

  function triggerClickRipple(clientX, clientY) {
    const hit = intersectWater(clientX, clientY);
    if (!hit || hit.x === null) return;
    water.addDropWorld(hit.x, hit.z, 0.95, -0.26);
    water.spawnSpray(hit.x, hit.z, 28, 0.82);
    audioEngine.triggerWaterDrop(hit.nx, 0.80);
  }

  function handleWakeTrail(clientX, clientY, isTouch) {
    const hit = intersectWater(clientX, clientY);
    if (!hit) return;
    const dx = hit.nx - lastPtrX, dy = hit.ny - lastPtrY;
    const speed = Math.min(1.0, Math.hypot(dx, dy) * (isTouch ? 16.0 : 12.0));
    lastPtrX = hit.nx; lastPtrY = hit.ny;
    if (hit.x !== null) {
      const nowMs = performance.now();
      if (lastHitX > 500) { lastHitX = hit.x; lastHitZ = hit.z; return; }
      const vx = hit.x - lastHitX, vz = hit.z - lastHitZ;
      const moveDist = Math.hypot(vx, vz);
      if (nowMs - lastWakeMs > 16 && moveDist > 0.04) {
        const prevX = lastHitX, prevZ = lastHitZ;
        lastWakeMs = nowMs; lastHitX = hit.x; lastHitZ = hit.z;
        const strength = (isTouch ? -0.14 : -0.115) * (0.76 + 0.45 * speed);
        water.addWakeWorld(prevX, prevZ, hit.x, hit.z, strength, 0.48);
        if (speed > 0.35) water.spawnSpray(hit.x, hit.z, 5, 0.35 + speed * 0.3, vx / moveDist, vz / moveDist);
      }
    } else {
      lastHitX = 999; lastHitZ = 999;
    }
  }

  let lastMainCalls = 0, lastMainTris = 0;

  const debugApi = {
    noaaBuoy: NOAA_BUOY_METADATA,
    setCamera: (px, py, pz, tx, ty, tz) => {
      cameraGoal = null;
      camera.position.set(px, py, pz);
      controls.target.set(tx, ty, tz);
      camera.lookAt(tx, ty, tz);
      controls.update();
    },
    setPreset: (key) => {
      const p = CAMERA_PRESETS[key];
      if (!p) return;
      cameraGoal = null;
      camera.position.set(...p.pos);
      controls.target.set(...p.target);
      camera.lookAt(...p.target);
      controls.update();
    },
    setTime: (tSec) => {
      ARCTIC_LIGHT_UNIFORMS.uTime.value = tSec;
      fftOcean.update(tSec);
      icebergs.updateBuoyancy(tSec, ARCTIC_LIGHT_UNIFORMS.uWaveScale.value);
    },
    triggerRippleNdc: (nx, ny) => {
      cachedRect = container.getBoundingClientRect();
      const rect = cachedRect;
      triggerClickRipple(rect.left + (nx * 0.5 + 0.5) * rect.width, rect.top + (-ny * 0.5 + 0.5) * rect.height);
    },
    getStats: () => ({
      calls: lastMainCalls,
      triangles: lastMainTris,
      programs: renderer.info.programs ? renderer.info.programs.length : 0,
      dpr: renderer.getPixelRatio(),
      canvasWidth: renderer.domElement.width,
      canvasHeight: renderer.domElement.height,
      floeCount: icebergs.floeCount,
      fftGrid: fftOcean.N,
      reflectionRenderCount: water.getReflectionRenderCount(),
      simAwake: water.isSimAwake(),
      noaaStation: NOAA_BUOY_METADATA.stationId,
    }),
  };
  window.__arctic = debugApi;
  window.__meadow = debugApi;

  const domEl = renderer.domElement;
  domEl.addEventListener('pointerdown', (e) => {
    cachedRect = container.getBoundingClientRect();
    cameraGoal = null;
    downX = e.clientX; downY = e.clientY;
    const hit = intersectWater(e.clientX, e.clientY);
    if (hit && hit.x !== null) { lastHitX = hit.x; lastHitZ = hit.z; lastPtrX = hit.nx; lastPtrY = hit.ny; }
  }, { passive: true });
  window.addEventListener('pointerup', (e) => {
    if (Math.hypot(e.clientX - downX, e.clientY - downY) < 10) triggerClickRipple(e.clientX, e.clientY);
    lastHitX = 999; lastHitZ = 999;
  }, { passive: true });
  window.addEventListener('pointercancel', () => { lastHitX = 999; lastHitZ = 999; }, { passive: true });
  let lastMoveMs = 0;
  domEl.addEventListener('pointermove', (e) => {
    const t = performance.now();
    if (t - lastMoveMs < 18) return;
    lastMoveMs = t;
    handleWakeTrail(e.clientX, e.clientY, e.pointerType === 'touch');
  }, { passive: true });

  // Translucent HUD & Controls
  const hudPill = document.createElement('button');
  hudPill.className = 'hud-pill';
  hudPill.type = 'button';
  hudPill.innerHTML = '<span style="width:7px;height:7px;border-radius:50%;background:#48e8a4;display:inline-block"></span><span>Arctic Studio</span>';
  container.appendChild(hudPill);

  const dock = document.createElement('div');
  dock.className = 'scrub-dock';
  dock.innerHTML = `
    <button id="btn-orbit" class="sound-btn" type="button" title="Toggle Orbit Camera">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path id="lock-arc" d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
      <span id="orbit-lbl">Locked</span>
    </button>
    <button id="btn-sound" class="sound-btn" type="button">
      <span id="sound-dot" style="width:6px;height:6px;border-radius:50%;background:#48e8a4;display:inline-block"></span>
      <span id="sound-lbl">Sound</span>
    </button>
    <label class="scrub-wrap">
      <span>Aurora</span>
      <input id="inp-aurora" class="scrub-slider" type="range" min="0.2" max="1.6" step="0.02" value="1.0" />
    </label>
    <span class="scrub-hint">NOAA 46060 FFT · Tap Ripple</span>
  `;
  container.appendChild(dock);

  const panel = document.createElement('div');
  panel.className = 'hud-panel';
  panel.style.display = 'none';
  const presetBtnsHtml = Object.entries(CAMERA_PRESETS)
    .map(([k, p]) => `<button type="button" class="preset-btn ${k === 'vista' ? 'active' : ''}" data-preset="${k}">${p.label}</button>`)
    .join('');
  panel.innerHTML = `
    <div class="hud-title">Camera Presets</div>
    <div class="preset-grid">${presetBtnsHtml}</div>
    <div class="slider-row">
      <div class="slider-label"><span>FFT Ocean Swell (NOAA 46060)</span><span id="val-swell">1.00×</span></div>
      <input id="inp-swell" type="range" min="0.3" max="1.8" step="0.05" value="1.0" />
    </div>
    <div class="slider-row">
      <div class="slider-label"><span>Aurora Glow</span><span id="val-aurora">100%</span></div>
      <input id="inp-aurora-p" type="range" min="0.2" max="1.6" step="0.05" value="1.0" />
    </div>
    <div class="slider-row">
      <div class="slider-label"><span>Night Exposure</span><span id="val-exp">${DEFAULT_NIGHT_EXPOSURE.toFixed(2)}</span></div>
      <input id="inp-exp" type="range" min="0.7" max="1.6" step="0.02" value="${DEFAULT_NIGHT_EXPOSURE}" />
    </div>
    <div class="badge-row">
      <span>NDBC 46060 2D FFT · Snell</span>
      <span id="hud-floes">${icebergs.floeCount} Floes</span>
    </div>
  `;
  container.appendChild(panel);

  hudPill.addEventListener('click', () => {
    panelOpen = !panelOpen;
    panel.style.display = panelOpen ? 'block' : 'none';
  });

  const btnOrbit = dock.querySelector('#btn-orbit');
  const orbitLbl = dock.querySelector('#orbit-lbl');
  const lockArc = dock.querySelector('#lock-arc');
  btnOrbit.addEventListener('click', () => {
    orbitLocked = !orbitLocked;
    controls.enabled = !orbitLocked;
    orbitLbl.textContent = orbitLocked ? 'Locked' : 'Orbit';
    btnOrbit.classList.toggle('on', !orbitLocked);
    lockArc.setAttribute('d', orbitLocked ? 'M8 11V7a4 4 0 0 1 8 0v4' : 'M8 11V7a4 4 0 0 1 7.6-1.6');
  });

  const btnSound = dock.querySelector('#btn-sound');
  btnSound.addEventListener('click', () => {
    soundOn = !soundOn;
    audioEngine.setEnabled(soundOn);
    btnSound.classList.toggle('on', soundOn);
  });

  const inpAurora = dock.querySelector('#inp-aurora');
  const inpAuroraP = panel.querySelector('#inp-aurora-p');
  const valAurora = panel.querySelector('#val-aurora');
  function setAurora(v) {
    ARCTIC_LIGHT_UNIFORMS.uAuroraIntensity.value = v;
    auroraFill.intensity = 0.96 * v;
    inpAurora.value = v;
    inpAuroraP.value = v;
    valAurora.textContent = `${Math.round(v * 100)}%`;
  }
  inpAurora.addEventListener('input', (e) => setAurora(parseFloat(e.target.value)));
  inpAuroraP.addEventListener('input', (e) => setAurora(parseFloat(e.target.value)));

  const inpSwell = panel.querySelector('#inp-swell');
  const valSwell = panel.querySelector('#val-swell');
  inpSwell.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    ARCTIC_LIGHT_UNIFORMS.uWaveScale.value = v;
    valSwell.textContent = `${v.toFixed(2)}×`;
  });

  const inpExp = panel.querySelector('#inp-exp');
  const valExp = panel.querySelector('#val-exp');
  inpExp.addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    postMat.uniforms.uExposure.value = v;
    valExp.textContent = v.toFixed(2);
  });

  panel.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = CAMERA_PRESETS[btn.dataset.preset];
      if (!p) return;
      panel.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      cameraGoal = {
        pos: new THREE.Vector3(...p.pos),
        target: new THREE.Vector3(...p.target),
      };
    });
  });

  function onResize() {
    const w = container.clientWidth || window.innerWidth || 1280;
    const h = container.clientHeight || window.innerHeight || 720;
    cachedRect = container.getBoundingClientRect();
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    curDpr = getBaseDpr();
    renderer.setPixelRatio(curDpr);
    renderer.setSize(w, h);
    const rw = Math.max(1, Math.round(w * curDpr));
    const rh = Math.max(1, Math.round(h * curDpr));
    postRT.setSize(rw, rh);
    postMat.uniforms.uTexelSize.value.set(1.0 / rw, 1.0 / rh);
  }
  window.addEventListener('resize', onResize);

  let prevMs = performance.now();
  let emaMs = 16.6;
  let elapsed = 0.0;
  let fftAccum = 0.0;

  function animate(nowMs) {
    requestAnimationFrame(animate);
    const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - prevMs) * 0.001));
    prevMs = nowMs;
    elapsed += rawDt;

    emaMs = emaMs * 0.94 + rawDt * 1000 * 0.06;
    if (emaMs > 34.0 && curDpr > 0.72) {
      curDpr = Math.max(0.70, curDpr - 0.05);
      renderer.setPixelRatio(curDpr);
    }

    ARCTIC_LIGHT_UNIFORMS.uTime.value = elapsed;

    // Update 64x64 NOAA 2D FFT at ~30 Hz (0.3ms/update -> huge Shade Device Lab CPU headroom!)
    fftAccum += rawDt;
    if (fftAccum >= 0.032) {
      fftAccum = 0.0;
      fftOcean.update(elapsed);
    }

    if (cameraGoal) {
      const k = 1.0 - Math.exp(-rawDt * 4.5);
      camera.position.lerp(cameraGoal.pos, k);
      controls.target.lerp(cameraGoal.target, k);
      camera.lookAt(controls.target);
      if (camera.position.distanceTo(cameraGoal.pos) < 0.05) cameraGoal = null;
    }
    if (controls.enabled) controls.update();

    icebergs.updateBuoyancy(elapsed, ARCTIC_LIGHT_UNIFORMS.uWaveScale.value);
    water.mesh.update(renderer, scene, camera, rawDt);

    renderer.info.reset();
    renderer.setRenderTarget(postRT);
    renderer.clear();
    renderer.render(scene, camera);
    lastMainCalls = renderer.info.render.calls;
    lastMainTris = renderer.info.render.triangles;

    renderer.setRenderTarget(null);
    renderer.render(postScene, postCam);
  }
  requestAnimationFrame(animate);
}

initArcticAuroraScene();
