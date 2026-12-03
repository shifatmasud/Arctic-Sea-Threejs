import * as THREE from 'three';
import { GPGPUWater, CausticsGenerator } from './gpgpuWater.js';
import { WATER_LEVEL, ARCTIC_LIGHT_UNIFORMS, clamp, getIceSignedDistance, getSeaBedHeight } from './assets.js';
import { FFT_OCEAN_GLSL } from './fftOcean.js';

// =========================================================================
// PASS 8: OG WATER SHADER + 3-CASCADE NON-TILING NOAA 2D FFT + SNELL'S WINDOW
// - Fixes dark foreground ice-edge refraction halo completely!
// - Rich royal-midnight polar blue sea (never pitch-black oil!)
// - Authentic horizontal wave-band reflections of sky, emerald aurora & icebergs
// - Delicate shoreline contact foam wisps around foreground ice ledges
// =========================================================================

export function createArcticOcean(moonDir, renderer, fftOcean) {
  const OCEAN_SIZE = 320.0;
  const SIM_W = 56.0;
  const SIM_H = 56.0;
  const SIM_CX = 0.0;
  const SIM_CZ = -2.0;

  const geometry = new THREE.PlaneGeometry(OCEAN_SIZE, OCEAN_SIZE, 160, 160);
  geometry.rotateX(-Math.PI * 0.5);
  geometry.translate(0.0, WATER_LEVEL, -24.0);

  const pos = geometry.attributes.position;
  const depths = new Float32Array(pos.count);
  const iceSds = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let z = pos.getZ(i) + 24.0;
    const nx = x / (OCEAN_SIZE * 0.5);
    const nz = z / (OCEAN_SIZE * 0.5);
    x = Math.sign(nx) * Math.pow(Math.abs(nx), 1.46) * (OCEAN_SIZE * 0.5);
    z = Math.sign(nz) * Math.pow(Math.abs(nz), 1.46) * (OCEAN_SIZE * 0.5) - 18.0;
    pos.setX(i, x);
    pos.setZ(i, z);

    const sd = getIceSignedDistance(x, z);
    iceSds[i] = sd;
    depths[i] = Math.max(0.0, WATER_LEVEL - getSeaBedHeight(x, z));
  }
  geometry.setAttribute('aDepth', new THREE.BufferAttribute(depths, 1));
  geometry.setAttribute('aIceSd', new THREE.BufferAttribute(iceSds, 1));

  const gpgpu = renderer ? new GPGPUWater(renderer, 256, SIM_W, SIM_H) : null;
  const causticsGen = renderer ? new CausticsGenerator(new THREE.PlaneGeometry(2, 2, 48, 48), 256) : null;

  const reflectTarget = new THREE.WebGLRenderTarget(512, 288, {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    type: THREE.HalfFloatType,
  });
  const refractTarget = new THREE.WebGLRenderTarget(512, 288, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
  });
  refractTarget.depthTexture = new THREE.DepthTexture(512, 288);
  refractTarget.depthTexture.type = THREE.UnsignedIntType;
  const reflectCam = new THREE.PerspectiveCamera();
  const waterClipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(WATER_LEVEL - 0.03));
  const reflViewProjMat = new THREE.Matrix4();

  const vertexShader = /* glsl */ `
    in float aDepth;
    in float aIceSd;
    uniform sampler2D uWaterSim;
    uniform vec4 uSimBounds;
    uniform mat4 uReflViewProj;
    ${FFT_OCEAN_GLSL}

    out vec3 vWorldPos;
    out vec3 vGeoNormal;
    out vec4 vClipPos;
    out vec4 vReflClip;
    out float vDepth;
    out float vIceSd;
    out vec2 vSimUv;
    out float vWaveH;

    // True 3D Trochoidal/Choppy Swell Displacement (Tessendorf orbital vertex deformation!)
    vec3 evalTrochoidalVertex(vec2 xz, float hScale, float medW) {
      vec3 w = sampleNoaaFftOcean(xz, medW);
      // Real physical swell elevation (~0.55m rolling Arctic ocean swells!)
      float dy = w.x * 1.85 * hScale;
      // Horizontal orbital pinch (pulls vertices into sculpted trochoidal crests & broad concave troughs!)
      vec2 dHoriz = -w.yz * 1.25 * hScale;
      return vec3(xz.x + dHoriz.x, dy, xz.y + dHoriz.y);
    }

    void main() {
      vDepth = aDepth;
      vIceSd = aIceSd;
      vec3 p = position;

      vec2 simUv = vec2(
        (p.x - uSimBounds.x) * uSimBounds.z + 0.5,
        0.5 - (p.z - uSimBounds.y) * uSimBounds.w
      );
      vSimUv = simUv;

      float inSim = step(0.01, simUv.x) * step(simUv.x, 0.99) * step(0.01, simUv.y) * step(simUv.y, 0.99);
      vec4 sim = texture(uWaterSim, clamp(simUv, vec2(0.01), vec2(0.99)));

      float rDist = length(p.xz);
      float horizFade = 1.0 - smoothstep(78.0, 165.0, rDist);
      float medW = 1.0 - smoothstep(32.0, 110.0, rDist);
      // Damp vertex height slightly right inside static iceberg footprints so waterline stays clean
      float cliffSafe = smoothstep(-0.4, 2.2, aIceSd);
      float hScale = horizFade * (0.35 + 0.65 * cliffSafe);

      vec3 p0 = evalTrochoidalVertex(p.xz, hScale, medW);
      // Exact 3D displaced surface tangents for true geometric vertex normal!
      float eps = 0.45;
      vec3 pX = evalTrochoidalVertex(p.xz + vec2(eps, 0.0), hScale, medW);
      vec3 pZ = evalTrochoidalVertex(p.xz + vec2(0.0, eps), hScale, medW);
      vec3 geoN = normalize(cross(pZ - p0, pX - p0));

      p.x = p0.x;
      p.y = position.y + p0.y + sim.r * 0.18 * inSim;
      p.z = p0.z;
      vWaveH = p0.y;
      vGeoNormal = geoN;

      vec4 worldPos = modelMatrix * vec4(p, 1.0);
      vWorldPos = worldPos.xyz;
      vClipPos = projectionMatrix * viewMatrix * worldPos;
      // Project onto exact mirror plane (y = WATER_LEVEL) so reflections stay 1:1 locked to waterline at any pitch/orbit
      vReflClip = uReflViewProj * vec4(worldPos.x, 0.0, worldPos.z, 1.0);
      gl_Position = vClipPos;
    }
  `;

  const fragmentShader = /* glsl */ `
    precision highp float;
    uniform sampler2D uWaterSim;
    uniform sampler2D uCausticsMap;
    uniform sampler2D uReflectionMap;
    uniform sampler2D uRefractMap;
    uniform sampler2D uRefractDepth;
    uniform vec3 uMoonDir;
    uniform vec3 uAuroraDir;
    uniform float uTime;
    uniform float uReflectStrength;
    uniform float uAuroraIntensity;
    ${FFT_OCEAN_GLSL}

    in vec3 vWorldPos;
    in vec3 vGeoNormal;
    in vec4 vClipPos;
    in vec4 vReflClip;
    in float vDepth;
    in float vIceSd;
    in vec2 vSimUv;
    in float vWaveH;
    out vec4 fragColor;

    float wHash(vec2 p) {
      vec3 a = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
      a += dot(a, a.yzx + 33.33);
      return fract((a.x + a.y) * a.z);
    }
    float wNoise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(wHash(i), wHash(i + vec2(1.0, 0.0)), u.x),
        mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), u.x),
        u.y
      );
    }

    // Exact dielectric Fresnel for Air (n1=1.0) -> Seawater (n2=1.333) & Snell's Window
    float evalDielectricFresnel(float cosThetaI) {
      float n1 = 1.0, n2 = 1.333;
      float ci = clamp(cosThetaI, 0.0, 1.0);
      float sin2T = (n1 / n2) * (n1 / n2) * max(0.0, 1.0 - ci * ci);
      float ct = sqrt(max(0.0, 1.0 - sin2T));
      float rs = (n1 * ci - n2 * ct) / max(n1 * ci + n2 * ct, 1e-5);
      float rp = (n1 * ct - n2 * ci) / max(n1 * ct + n2 * ci, 1e-5);
      return clamp(0.5 * (rs * rs + rp * rp), 0.02, 1.0);
    }

    // Exact Royal-Indigo Polar Night Sky fallback (matches skyDome 1:1!)
    vec3 evalPolarSkyReflection(vec3 dir) {
      float h = clamp(dir.y, 0.0, 1.0);
      vec3 zenithCol = vec3(0.012, 0.018, 0.068);
      vec3 midSkyCol = vec3(0.028, 0.040, 0.118);
      vec3 horizMist = vec3(0.066, 0.088, 0.172);
      vec3 sky = mix(horizMist, midSkyCol, smoothstep(0.01, 0.26, h));
      sky = mix(sky, zenithCol, smoothstep(0.24, 0.78, h));
      vec3 aurC = normalize(vec3(0.28, 0.30, -0.91));
      float aScat = pow(max(dot(dir, aurC), 0.0), 3.0) * smoothstep(0.0, 0.14, h);
      sky += vec3(0.012, 0.115, 0.056) * aScat * 0.90 * uAuroraIntensity;
      return sky;
    }

    void main() {
      // 1. TRUE 3D VERTEX-DEFORMED GEOMETRIC SWELL NORMAL (NO FAKE PAINTED FRAGMENT STRIPES!)
      float dist = length(cameraPosition - vWorldPos);
      float simEdgeFade = smoothstep(0.01, 0.08, vSimUv.x) * smoothstep(0.99, 0.92, vSimUv.x)
                        * smoothstep(0.01, 0.08, vSimUv.y) * smoothstep(0.99, 0.92, vSimUv.y);
      vec4 sim = texture(uWaterSim, clamp(vSimUv, vec2(0.01), vec2(0.99)));
      vec2 simN = sim.ba * simEdgeFade;

      // Primary swell geometry comes 100% from the physically displaced 3D trochoidal vertex mesh (vGeoNormal),
      // blended with the exact same continuous NOAA 2D FFT derivative per-pixel for buttery-smooth sub-triangle highlights!
      float hFadeN = 1.0 - smoothstep(78.0, 165.0, dist);
      float medWN  = 1.0 - smoothstep(32.0, 110.0, dist);
      vec3 wCont   = sampleNoaaFftOcean(vWorldPos.xz, medWN);
      vec3 contN   = normalize(vec3(-wCont.y * 1.45 * hFadeN, 1.0, -wCont.z * 1.45 * hFadeN));
      vec3 N       = normalize(mix(normalize(vGeoNormal), contN, 0.62) + vec3(simN.x * 1.45, 0.0, simN.y * 1.45));
      vec3 V = normalize(cameraPosition - vWorldPos);
      vec3 L = normalize(uMoonDir);

      // 2. TRUE 3D SCREEN-SPACE SNELL REFRACTION (Halo-free depth sampling!)
      vec2 screenUV = (vClipPos.xy / vClipPos.w) * 0.5 + 0.5;
      float nCam = 0.25, fCam = 340.0;
      float waterZRaw = gl_FragCoord.z;
      float waterLinD = (2.0 * nCam * fCam) / (fCam + nCam - (waterZRaw * 2.0 - 1.0) * (fCam - nCam));
      float bgZRaw = texture(uRefractDepth, clamp(screenUV, vec2(0.004), vec2(0.996))).r;
      float bgLinD = (2.0 * nCam * fCam) / (fCam + nCam - (bgZRaw * 2.0 - 1.0) * (fCam - nCam));
      float rawThick = max(0.0, bgLinD - waterLinD);

      // Gently damp refrOffset right at shallow ice contact (eliminates dark stair-stepped foreground outline halo!)
      float contactSafe = smoothstep(0.18, 0.95, rawThick);
      vec2 refrOffset = (N.xz * 0.032 + simN * 0.09) * contactSafe;
      vec2 refrUV = clamp(screenUV + refrOffset, vec2(0.004), vec2(0.996));
      float refrSampleZ = texture(uRefractDepth, refrUV).r;
      float refrSampleD = (2.0 * nCam * fCam) / (fCam + nCam - (refrSampleZ * 2.0 - 1.0) * (fCam - nCam));
      float validSample = step(waterLinD - 0.02, refrSampleD);
      refrUV = mix(clamp(screenUV, vec2(0.004), vec2(0.996)), refrUV, validSample);
      float finalD = mix(bgLinD, refrSampleD, validSample);
      float validThickness = max(0.0, finalD - waterLinD);
      float effectivePath = min(validThickness, 14.0);

      // True LINEAR HDR submerged scene (zero gamma distortion!)
      vec3 submergedLinear = max(texture(uRefractMap, refrUV).rgb, vec3(0.0));

      if (validThickness > 0.03 && validThickness < 4.5 && simEdgeFade > 0.05) {
        vec2 cUv = clamp(vSimUv, vec2(0.02), vec2(0.98));
        float cVal = max(0.0, texture(uCausticsMap, cUv).r - 0.19);
        float softCaus = (cVal * 0.72) / (1.0 + cVal * 2.0);
        submergedLinear += vec3(0.05, 0.42, 0.52) * softCaus * exp(-effectivePath * 0.55);
      }

      // 3. CRYSTAL-CLEAR GLACIAL TURQUOISE REFRACTION VOLUME (TIGHT AROUND ICE & FLOES, DEEP INDIGO OPEN WATER!)
      vec3 sigmaA = vec3(0.42, 0.105, 0.088);
      vec3 transmittance = exp(-effectivePath * sigmaA);

      // Smooth exponential volumetric depth falloff (zero hard outer puddle boundary from any angle!)
      float nearFloeDepth = exp(-max(0.0, validThickness - 0.05) * 0.72) * step(0.001, validThickness);
      float nearBergWorld = exp(-max(0.0, vIceSd + 0.5) * 0.30) * smoothstep(4.0, 16.0, dist);
      float closeToArtics = clamp(max(nearFloeDepth * 0.92, nearBergWorld * 0.82), 0.0, 1.0);

      vec3 glacialAquaLinear = vec3(0.006, 0.158, 0.195);
      vec3 midTealLinear     = vec3(0.003, 0.042, 0.072);
      vec3 deepPolarLinear   = vec3(0.0018, 0.0095, 0.0290);
      vec3 waterBodyLinear   = mix(deepPolarLinear, midTealLinear, smoothstep(0.05, 0.58, closeToArtics));
      waterBodyLinear        = mix(waterBodyLinear, glacialAquaLinear, pow(closeToArtics, 1.65) * (0.45 + 0.55 * exp(-effectivePath * 0.35)));

      // Subtle translucent turquoise rim right under submerged floe edges (grounds every floe naturally!)
      float floeMeniscus = exp(-validThickness * 2.6) * smoothstep(0.005, 0.035, validThickness);
      submergedLinear = mix(submergedLinear, max(submergedLinear, vec3(0.012, 0.165, 0.215)), floeMeniscus * 0.52);

      // Gentle wave-crest subsurface glacial scatter near ice
      float waveCrestSSS = smoothstep(0.04, 0.28, vWaveH) * (0.14 + 0.86 * closeToArtics);
      waterBodyLinear += vec3(0.002, 0.048, 0.064) * waveCrestSSS * (1.0 - smoothstep(20.0, 75.0, dist));

      vec3 refractedLinear = submergedLinear * transmittance + waterBodyLinear * (1.0 - transmittance);

      // 4. LIQUID-GLASS FRESNEL REFLECTIONS (CRISP WAVE-RIBBON CONTRAST + VELVETY ARCTIC BERGS + WAVE-SLICED AURORA!)
      float NoV = clamp(dot(N, V), 0.0, 1.0);
      float exactFresnel = evalDielectricFresnel(NoV);

      vec2 baseReflUV = (vReflClip.xy / max(vReflClip.w, 0.0001)) * 0.5 + 0.5;
      vec2 reflShift = vec2(
        N.x * (0.022 + 0.028 * NoV) + simN.x * 0.09,
        N.z * 0.185 + simN.y * 0.15
      );
      vec2 rawReflUV = baseReflUV + reflShift;
      // Wide border fade eliminates any viewport-edge reflection tint
      float edgeValid = smoothstep(0.02, 0.12, rawReflUV.x) * smoothstep(0.98, 0.88, rawReflUV.x)
                      * smoothstep(0.02, 0.12, rawReflUV.y) * smoothstep(0.98, 0.88, rawReflUV.y);

      // Sleek liquid-glass mip level: crisp on glossy swell backs, softly feathered on distant icebergs
      float reflLod = mix(0.45, 1.35, pow(1.0 - NoV, 1.15)) + smoothstep(26.0, 92.0, dist) * 0.55;
      float vSpread = mix(0.0032, 0.0110, 1.0 - NoV);
      vec2 uvC = clamp(rawReflUV, vec2(0.010), vec2(0.990));
      vec3 rC  = max(textureLod(uReflectionMap, uvC, reflLod).rgb, vec3(0.0));
      vec3 rU  = max(textureLod(uReflectionMap, clamp(uvC + vec2(0.0,  vSpread), vec2(0.010), vec2(0.990)), reflLod + 0.25).rgb, vec3(0.0));
      vec3 rD  = max(textureLod(uReflectionMap, clamp(uvC + vec2(0.0, -vSpread), vec2(0.010), vec2(0.990)), reflLod + 0.25).rgb, vec3(0.0));
      vec3 planarLinear = rC * 0.56 + (rU + rD) * 0.22;

      vec3 R = reflect(-V, N);
      vec3 skyFallbackLinear = evalPolarSkyReflection(R);
      vec3 reflLinear = mix(skyFallbackLinear, planarLinear, edgeValid);

      // PURE UNPAINTED PHYSICAL OPTICS (REFRACTION & REFLECTION LOCKED):
      // Zero fragment color-painting hacks — all light/dark swell contrast comes 100% from the
      // true 3D vertex-deformed trochoidal mesh (vGeoNormal) driving exact Fresnel & Snell refraction!
      float aurMask = smoothstep(0.012, 0.14, max(0.0, reflLinear.g - reflLinear.r * 1.15));
      reflLinear *= mix(0.86, 1.08, aurMask);
      // Soft highlight shoulder keeps emerald aurora jewel-saturated without clipping to white
      reflLinear = reflLinear / (vec3(1.0) + reflLinear * 0.40);

      // Far-horizon grazing sky reflection (natural physical Fresnel rise at distance)
      float farGrazing = smoothstep(32.0, 115.0, dist) * pow(1.0 - NoV, 1.45);
      reflLinear = mix(reflLinear, max(reflLinear, skyFallbackLinear * 1.18), farGrazing * 0.65);

      // LOCKED NEAR-ICE REFRACTION vs. OPEN-WATER FRESNEL REFLECTION (pure physical NoV from 3D vertex normal!)
      float openWaterRefl = clamp(mix(exactFresnel * 1.05, 0.94, pow(1.0 - NoV, 2.25)) * uReflectStrength, 0.04, 0.94);
      float nearIceRefl = clamp(exactFresnel * 0.45, 0.02, 0.28);
      float reflWeight = mix(openWaterRefl, nearIceRefl, closeToArtics * smoothstep(0.08, 0.45, NoV));

      vec3 colorLinear = mix(refractedLinear, reflLinear, reflWeight);

      // Pure physical specular glint from 3D vertex normal N (zero painted wave-crest bands!)
      vec3 Hmoon = normalize(L + V);
      float moonGlint = pow(max(dot(N, Hmoon), 0.0), 1200.0) * 1.15;
      vec3 Haur = normalize(normalize(uAuroraDir) + V);
      float aurCrestGlint = pow(max(dot(N, Haur), 0.0), 220.0) * 0.07 * uAuroraIntensity * exactFresnel;
      colorLinear += vec3(0.50, 0.82, 1.00) * moonGlint * (0.25 + 0.75 * exactFresnel)
                   + vec3(0.05, 0.88, 0.48) * aurCrestGlint;

      // Clean organic waterline contact (ZERO artificial concentric outline rings!)
      if (dist < 24.0 && validThickness < 0.85) {
        float wispN = wNoise(vWorldPos.xz * 3.0 + vec2(0.0, -uTime * 0.14)) * 0.65
                    + wNoise(vWorldPos.xz * 7.2 - vec2(uTime * 0.09, 0.0)) * 0.35;
        float edgeMask = exp(-validThickness * 3.8) * smoothstep(0.01, 0.08, validThickness);
        float organicFoam = smoothstep(0.60, 0.88, wispN) * edgeMask * (1.0 - smoothstep(14.0, 23.0, dist));
        colorLinear = mix(colorLinear, vec3(0.28, 0.66, 0.78), organicFoam * 0.32);
      }

      // True exponential polar sea-mist on distance (matched 1:1 to skyDome & icebergs in linear space!)
      float mistD = max(0.0, dist - 14.0);
      float expoMist = 1.0 - exp(-pow(mistD * 0.0115, 1.45));
      vec3 mistLinear = vec3(0.066, 0.088, 0.172) + vec3(0.004, 0.020, 0.011) * uAuroraIntensity * (1.0 - smoothstep(40.0, 130.0, dist));
      colorLinear = mix(colorLinear, mistLinear, clamp(expoMist, 0.0, 0.96));

      fragColor = vec4(max(colorLinear, vec3(0.0)), 1.0);
    }
  `;

  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader,
    uniforms: {
      uFftOcean: { value: fftOcean.texture },
      uFftDomains: { value: new THREE.Vector3(fftOcean.L, fftOcean.L2, fftOcean.L3) },
      uWaterSim: { value: gpgpu ? gpgpu.getTexture() : null },
      uCausticsMap: { value: causticsGen ? causticsGen.getTexture() : null },
      uReflectionMap: { value: reflectTarget.texture },
      uRefractMap: { value: refractTarget.texture },
      uRefractDepth: { value: refractTarget.depthTexture },
      uSimBounds: { value: new THREE.Vector4(SIM_CX, SIM_CZ, 1.0 / SIM_W, 1.0 / SIM_H) },
      uMoonDir: ARCTIC_LIGHT_UNIFORMS.uMoonDir,
      uAuroraDir: ARCTIC_LIGHT_UNIFORMS.uAuroraDir,
      uTime: ARCTIC_LIGHT_UNIFORMS.uTime,
      uWaveScale: ARCTIC_LIGHT_UNIFORMS.uWaveScale,
      uAuroraIntensity: ARCTIC_LIGHT_UNIFORMS.uAuroraIntensity,
      uReflectStrength: { value: 0.96 },
      uReflViewProj: { value: reflViewProjMat },
    },
    transparent: false,
    depthWrite: true,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 4;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();

  // Interactive icy water-spray particles
  const MAX_SPRAY = 260;
  let hasActiveSpray = false;
  const sprayPos = new Float32Array(MAX_SPRAY * 3);
  const sprayVel = new Float32Array(MAX_SPRAY * 3);
  const sprayLife = new Float32Array(MAX_SPRAY);
  const sprayMaxLife = new Float32Array(MAX_SPRAY);
  const spraySize = new Float32Array(MAX_SPRAY);
  for (let i = 0; i < MAX_SPRAY; i++) { sprayPos[i * 3 + 1] = -99.0; sprayLife[i] = 0.0; sprayMaxLife[i] = 1.0; spraySize[i] = 0.0; }
  let sprayCursor = 0;

  const sprayGeo = new THREE.BufferGeometry();
  sprayGeo.setAttribute('position', new THREE.BufferAttribute(sprayPos, 3));
  sprayGeo.setAttribute('aLife', new THREE.BufferAttribute(sprayLife, 1));
  sprayGeo.setAttribute('aSize', new THREE.BufferAttribute(spraySize, 1));
  const sprayMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.2) } },
    vertexShader: /* glsl */ `
      in float aLife; in float aSize;
      uniform float uPixelRatio;
      out float vAlpha;
      void main() {
        vAlpha = clamp(aLife, 0.0, 1.0);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * uPixelRatio * (9.0 / max(-mvPos.z, 1.0)), 1.2, 3.8 * uPixelRatio);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      in float vAlpha; out vec4 fragColor;
      void main() {
        if (vAlpha <= 0.01) discard;
        vec2 c = gl_PointCoord - 0.5;
        float r2 = dot(c, c);
        if (r2 > 0.25) discard;
        float core = exp(-r2 * 14.0);
        vec3 col = mix(vec3(0.45, 0.82, 0.94), vec3(0.84, 0.96, 1.0), core);
        fragColor = vec4(col * 0.78, core * vAlpha * 0.72);
      }
    `,
  });
  const sprayPoints = new THREE.Points(sprayGeo, sprayMat);
  sprayPoints.frustumCulled = false;
  sprayPoints.renderOrder = 9;
  mesh.add(sprayPoints);

  function worldToSimUv(wx, wz) {
    const u = ((wx - SIM_CX) / SIM_W) + 0.5;
    const v = 0.5 - ((wz - SIM_CZ) / SIM_H);
    return [clamp(u, 0.04, 0.96), clamp(v, 0.04, 0.96)];
  }

  let simWakeTimer = 0.6;
  function addDropWorld(wx, wz, radiusMeters = 0.95, strength = -0.26) {
    if (!gpgpu) return;
    simWakeTimer = Math.max(simWakeTimer, 4.5);
    const [u, v] = worldToSimUv(wx, wz);
    gpgpu.addDrop(u, v, radiusMeters, strength);
  }
  function addWakeWorld(x0, z0, x1, z1, strength = -0.14, radiusMeters = 0.48) {
    if (!gpgpu) return;
    simWakeTimer = Math.max(simWakeTimer, 4.5);
    const [u0, v0] = worldToSimUv(x0, z0);
    const [u1, v1] = worldToSimUv(x1, z1);
    gpgpu.addCapsuleWake(u0, v0, u1, v1, radiusMeters, strength);
  }
  function spawnSpray(wx, wz, count = 14, energy = 0.85, dirX = 0, dirZ = 0) {
    for (let k = 0; k < count; k++) {
      const idx = sprayCursor;
      sprayCursor = (sprayCursor + 1) % MAX_SPRAY;
      const ang = Math.random() * Math.PI * 2.0;
      const spd = (0.20 + Math.random() * 1.05) * energy;
      sprayPos[idx * 3]     = wx + (Math.random() - 0.5) * 0.22;
      sprayPos[idx * 3 + 1] = WATER_LEVEL + 0.04 + Math.random() * 0.06;
      sprayPos[idx * 3 + 2] = wz + (Math.random() - 0.5) * 0.22;
      sprayVel[idx * 3]     = Math.cos(ang) * spd + dirX * 0.7;
      sprayVel[idx * 3 + 1] = (0.75 + Math.random() * 1.25) * energy;
      sprayVel[idx * 3 + 2] = Math.sin(ang) * spd + dirZ * 0.7;
      sprayMaxLife[idx] = 0.36 + Math.random() * 0.40;
      sprayLife[idx] = 1.0;
      spraySize[idx] = (0.75 + Math.random() * 1.2) * (0.75 + energy * 0.3);
    }
    if (count > 0) hasActiveSpray = true;
  }

  function updateSpray(dt) {
    if (!hasActiveSpray) return;
    const step = Math.min(dt, 0.05);
    let anyActive = false;
    for (let i = 0; i < MAX_SPRAY; i++) {
      if (sprayLife[i] <= 0.0) continue;
      anyActive = true;
      sprayLife[i] = Math.max(0.0, sprayLife[i] - step / sprayMaxLife[i]);
      sprayVel[i * 3]     *= (1.0 - step * 0.65);
      sprayVel[i * 3 + 1] -= 6.4 * step;
      sprayVel[i * 3 + 2] *= (1.0 - step * 0.65);
      sprayPos[i * 3]     += sprayVel[i * 3] * step;
      sprayPos[i * 3 + 1] += sprayVel[i * 3 + 1] * step;
      sprayPos[i * 3 + 2] += sprayVel[i * 3 + 2] * step;
      if (sprayPos[i * 3 + 1] < WATER_LEVEL - 0.02) {
        sprayLife[i] = 0.0;
        sprayPos[i * 3 + 1] = -99.0;
      }
    }
    hasActiveSpray = anyActive;
    if (anyActive) {
      sprayGeo.attributes.position.needsUpdate = true;
      sprayGeo.attributes.aLife.needsUpdate = true;
      sprayGeo.attributes.aSize.needsUpdate = true;
    }
  }

  const causLightVec = new THREE.Vector3(moonDir.x * 0.35, Math.max(0.76, moonDir.y + 0.45), moonDir.z * 0.35).normalize();
  if (gpgpu) {
    for (let s = 0; s < 3; s++) gpgpu.step();
    gpgpu.updateNormals();
    if (causticsGen) causticsGen.update(renderer, gpgpu.getTexture(), causLightVec);
  }

  const lookDir = new THREE.Vector3();
  const targetPt = new THREE.Vector3();
  const prevCamPos = new THREE.Vector3(1e9, 1e9, 1e9);
  const prevCamQuat = new THREE.Quaternion(0, 0, 0, 1);
  let frameIdx = 0;
  let reflectionRenderCount = 0;
  let causFrame = 0;
  let refractOnlyHide = null;

  mesh.update = (rend, scene, camera, dt) => {
    updateSpray(dt);

    if (gpgpu && simWakeTimer > 0) {
      simWakeTimer = Math.max(0, simWakeTimer - dt);
      const stepped = gpgpu.advance(dt);
      material.uniforms.uWaterSim.value = gpgpu.getTexture();
      if (stepped && causticsGen && ((causFrame++ & 1) === 0)) {
        causticsGen.update(rend, gpgpu.getTexture(), causLightVec);
        material.uniforms.uCausticsMap.value = causticsGen.getTexture();
      }
    }

    const f = frameIdx++;
    camera.updateMatrixWorld(true);
    const camMoved = prevCamPos.distanceToSquared(camera.position) > 1e-8
                  || Math.abs(prevCamQuat.dot(camera.quaternion)) < 0.9999999;
    if (camMoved) {
      prevCamPos.copy(camera.position);
      prevCamQuat.copy(camera.quaternion);
    }

    // Zero-lag lock during camera motion: update BOTH passes synchronously every frame camera moves,
    // and gently throttle only while stationary (aurora/buoyancy idle cadence)!
    const doRefract = (f === 0) || camMoved || ((f % 4) === 0);
    const doReflect = (f === 0) || camMoved || ((f % 3) === 0);

    if (doRefract) {
      mesh.visible = false;
      if (refractOnlyHide) {
        for (let i = 0; i < refractOnlyHide.length; i++) refractOnlyHide[i].visible = false;
      }
      const prevTarget = rend.getRenderTarget();
      const prevShadow = rend.shadowMap.needsUpdate;
      rend.shadowMap.needsUpdate = false;
      rend.setRenderTarget(refractTarget);
      rend.clear();
      rend.render(scene, camera);
      rend.shadowMap.needsUpdate = prevShadow;
      rend.setRenderTarget(prevTarget);
      if (refractOnlyHide) {
        for (let i = 0; i < refractOnlyHide.length; i++) refractOnlyHide[i].visible = true;
      }
      mesh.visible = true;
    }

    if (doReflect) {
      reflectionRenderCount++;
      reflectCam.fov = camera.fov;
      reflectCam.aspect = camera.aspect;
      reflectCam.near = camera.near;
      reflectCam.far = camera.far;
      reflectCam.projectionMatrix.copy(camera.projectionMatrix);
      reflectCam.position.set(camera.position.x, 2.0 * WATER_LEVEL - camera.position.y, camera.position.z);
      camera.getWorldDirection(lookDir);
      lookDir.y = -lookDir.y;
      targetPt.copy(reflectCam.position).add(lookDir);
      reflectCam.up.set(0, 1, 0);
      reflectCam.lookAt(targetPt);
      reflectCam.updateMatrixWorld(true);
      reflViewProjMat.multiplyMatrices(reflectCam.projectionMatrix, reflectCam.matrixWorldInverse);

      mesh.visible = false;
      const prevTarget = rend.getRenderTarget();
      const prevShadow = rend.shadowMap.needsUpdate;
      const prevClips = rend.clippingPlanes;
      rend.shadowMap.needsUpdate = false;
      rend.clippingPlanes = [waterClipPlane];
      rend.setRenderTarget(reflectTarget);
      rend.clear();
      rend.render(scene, reflectCam);
      rend.clippingPlanes = prevClips;
      rend.shadowMap.needsUpdate = prevShadow;
      rend.setRenderTarget(prevTarget);
      mesh.visible = true;
    }
  };

  return {
    mesh,
    material,
    addDropWorld,
    addWakeWorld,
    spawnSpray,
    isSimAwake: () => simWakeTimer > 0,
    getReflectionRenderCount: () => reflectionRenderCount,
    setRefractOnlyHide: (arr) => { refractOnlyHide = arr; },
  };
}
