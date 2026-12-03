import * as THREE from 'three';
import { ARCTIC_LIGHT_UNIFORMS } from './assets.js';

// =========================================================================
// PASS 5: BIGGER, WIDER, BLURRIER, GLOWING VOLUMETRIC AURORA (LOW MICRO-DETAIL!)
// + SHADE DEVICE LAB EARLY-Z SKY DOME (renderOrder = 10, LessEqualDepth, .xyww)
// + SPARSE CRISP STARS
// =========================================================================

export function createArcticSkyAndAurora() {
  const group = new THREE.Group();

  // A. Full 360-degree Polar Night Sky Dome rendered LAST with Early-Z (.xyww)
  const skyGeo = new THREE.SphereGeometry(285, 40, 24);
  const skyMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.BackSide,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    uniforms: {
      uTime: ARCTIC_LIGHT_UNIFORMS.uTime,
      uAuroraIntensity: ARCTIC_LIGHT_UNIFORMS.uAuroraIntensity,
    },
    vertexShader: /* glsl */ `
      out vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = clip.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime;
      uniform float uAuroraIntensity;
      in vec3 vDir;
      out vec4 fragColor;

      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);

        // Deep serene midnight indigo zenith -> cool luminous polar twilight horizon
        vec3 zenithCol = vec3(0.012, 0.018, 0.068);
        vec3 midSkyCol = vec3(0.028, 0.040, 0.118);
        vec3 horizMist = vec3(0.066, 0.088, 0.172);

        vec3 sky = mix(horizMist, midSkyCol, smoothstep(0.01, 0.26, h));
        sky = mix(sky, zenithCol, smoothstep(0.24, 0.78, h));

        // Soft polar mist glow right along horizon (seamless with ocean fog)
        float mistBand = exp(-pow(abs(d.y) / 0.085, 1.4));
        sky = mix(sky, horizMist * 1.18, mistBand * 0.42);

        // Wide, soft atmospheric emerald glow in the upper-right sky behind the aurora
        vec3 auroraCenter = normalize(vec3(0.28, 0.32, -0.90));
        float aScatter = pow(max(dot(d, auroraCenter), 0.0), 3.0) * smoothstep(0.0, 0.14, h);
        sky += vec3(0.010, 0.108, 0.052) * aScatter * 0.82 * uAuroraIntensity;

        if (d.y < 0.0) {
          sky = mix(horizMist * 1.02, vec3(0.014, 0.024, 0.052), smoothstep(0.0, -0.22, d.y));
        }

        fragColor = vec4(sky, 1.0);
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.renderOrder = 10; // Shade Device Lab ROI #4: Sky LAST for Early-Z culling!
  skyDome.matrixAutoUpdate = false;
  skyDome.updateMatrix();
  group.add(skyDome);

  // B. Sparse, Crisp Realistic Starfield (~420 stars)
  const STAR_COUNT = 340;
  const starPos = new Float32Array(STAR_COUNT * 3);
  const starCol = new Float32Array(STAR_COUNT * 3);
  const starSize = new Float32Array(STAR_COUNT);
  const starPhase = new Float32Array(STAR_COUNT);

  let seed = 133742;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < STAR_COUNT; i++) {
    const u = rand();
    const v = rand();
    const theta = u * Math.PI * 2.0;
    const sinElev = 0.08 + Math.pow(v, 0.84) * 0.91;
    const cosElev = Math.sqrt(Math.max(0.0, 1.0 - sinElev * sinElev));
    const r = 268.0;
    starPos[i * 3]     = r * cosElev * Math.cos(theta);
    starPos[i * 3 + 1] = r * sinElev;
    starPos[i * 3 + 2] = r * cosElev * Math.sin(theta);

    const temp = rand();
    let cr = 0.92, cg = 0.96, cb = 1.0;
    if (temp < 0.25) { cr = 0.78; cg = 0.90; cb = 1.00; }
    else if (temp > 0.84) { cr = 1.00; cg = 0.93; cb = 0.82; }

    const mag = Math.pow(rand(), 2.3);
    const bright = 0.88 + mag * 1.45;
    starCol[i * 3]     = cr * bright;
    starCol[i * 3 + 1] = cg * bright;
    starCol[i * 3 + 2] = cb * bright;

    starSize[i] = 1.15 + mag * 1.35;
    starPhase[i] = rand() * Math.PI * 2.0;
  }

  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  starGeo.setAttribute('aColor', new THREE.BufferAttribute(starCol, 3));
  starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSize, 1));
  starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhase, 1));

  const starMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: ARCTIC_LIGHT_UNIFORMS.uTime,
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.2) },
    },
    vertexShader: /* glsl */ `
      in vec3 aColor;
      in float aSize;
      in float aPhase;
      uniform float uTime;
      uniform float uPixelRatio;
      out vec3 vColor;
      out float vElevFade;
      void main() {
        vec3 dir = normalize(position);
        vElevFade = smoothstep(0.08, 0.22, dir.y);
        float twinkle = 0.86 + 0.14 * sin(uTime * (0.80 + fract(aPhase) * 1.2) + aPhase);
        vColor = aColor * twinkle;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * uPixelRatio, 1.45, 2.80);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      in vec3 vColor;
      in float vElevFade;
      out vec4 fragColor;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r2 = dot(c, c);
        if (r2 > 0.25) discard;
        float core = exp(-r2 * 18.0);
        float a = core * vElevFade;
        fragColor = vec4(vColor * a, a);
      }
    `,
  });
  const stars = new THREE.Points(starGeo, starMat);
  stars.renderOrder = 11;
  stars.matrixAutoUpdate = false;
  stars.updateMatrix();
  group.add(stars);

  // C. BIGGER, WIDER, BLURRIER, GLOWING AURORA BOREALIS (ZERO micro-barcode streaks!)
  //    Sweeps wide and high across the right-center sky in a velvety S-curve ribbon
  function buildAuroraCurtainGeo(controlPts, heightBottom, heightTop, ribbonWidth, segU = 112, segV = 18) {
    const curve = new THREE.CatmullRomCurve3(controlPts, false, 'centripetal', 0.5);
    const positions = [];
    const uvs = [];
    const indices = [];

    for (let iu = 0; iu <= segU; iu++) {
      const u = iu / segU;
      const basePt = curve.getPoint(u);
      const tangent = curve.getTangent(u);
      const normal = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();

      for (let iv = 0; iv <= segV; iv++) {
        const v = iv / segV;
        // Sweeping broad S-curve lift matching the reference image's grand arc!
        const arcLift = Math.pow(u, 1.22) * 44.0 + Math.sin(u * Math.PI) * 5.0;
        const y = heightBottom + arcLift + v * (heightTop - heightBottom) * (0.78 + 0.62 * u);
        // Wide volumetric outward flare for broad glowing presence
        const flare = (v - 0.15) * ribbonWidth + v * v * 8.5;
        positions.push(
          basePt.x + normal.x * flare,
          y,
          basePt.z + normal.z * flare
        );
        uvs.push(u, v);
      }
    }

    const row = segV + 1;
    for (let iu = 0; iu < segU; iu++) {
      for (let iv = 0; iv < segV; iv++) {
        const a = iu * row + iv;
        const b = (iu + 1) * row + iv;
        const c = (iu + 1) * row + (iv + 1);
        const d = iu * row + (iv + 1);
        indices.push(a, b, c, a, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  const auroraVertexShader = /* glsl */ `
    uniform float uTime;
    uniform float uPhaseOffset;
    out vec2 vUv;
    out vec3 vWorldPos;
    out vec3 vWorldNormal;

    void main() {
      vUv = uv;
      vec3 p = position;
      // Slow, dreamy large-scale curtain undulation
      float wave1 = sin(uv.x * 6.5 - uTime * 0.18 + uPhaseOffset) * 3.2;
      float wave2 = cos(uv.x * 11.0 + uTime * 0.13 + uPhaseOffset * 1.4) * 1.4;
      float sway = (wave1 + wave2) * (0.35 + 0.65 * uv.y);
      p.x += sway;
      p.z += cos(uv.x * 5.2 - uTime * 0.16 + uPhaseOffset) * 2.2 * (0.4 + 0.6 * uv.y);

      vec4 wp = modelMatrix * vec4(p, 1.0);
      vWorldPos = wp.xyz;
      vWorldNormal = normalize(mat3(modelMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `;

  const auroraFragmentShader = /* glsl */ `
    precision highp float;
    uniform float uTime;
    uniform float uAuroraIntensity;
    uniform float uLayerOpacity;
    uniform float uPhaseOffset;
    uniform float uSoftness;

    in vec2 vUv;
    in vec3 vWorldPos;
    in vec3 vWorldNormal;
    out vec4 fragColor;

    float aHash(vec2 p) {
      vec3 a = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
      a += dot(a, a.yzx + 33.33);
      return fract((a.x + a.y) * a.z);
    }
    float aNoise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(aHash(i), aHash(i + vec2(1.0, 0.0)), u.x),
        mix(aHash(i + vec2(0.0, 1.0)), aHash(i + vec2(1.0, 1.0)), u.x),
        u.y
      );
    }

    void main() {
      float u = vUv.x;
      float v = vUv.y;

      // Wide, velvety smooth end fade
      float endFade = smoothstep(0.0, 0.28, u) * smoothstep(1.0, 0.80, u);

      // Broad, soft glowing bell-curve vertical envelope (NO harsh sharp line, NO micro-stripes!)
      float bottomEdge = smoothstep(0.0, mix(0.22, 0.34, uSoftness), v);
      float topFade    = pow(1.0 - smoothstep(0.18, 1.0, v), mix(1.25, 0.95, uSoftness));
      float coreGlow   = exp(-pow((v - 0.24) / mix(0.18, 0.28, uSoftness), 2.0));

      // ONLY broad, smooth, dreamy vertical luminous undulations (reduced micro details!)
      float drift = uTime * 0.08 + uPhaseOffset;
      float broadWave1 = aNoise(vec2(u * 7.5 - drift * 0.6, v * 0.55));
      float broadWave2 = aNoise(vec2(u * 15.0 + drift * 0.4, v * 0.85));
      float softStriation = mix(0.58, 1.0, smoothstep(0.18, 0.88, broadWave1 * 0.65 + broadWave2 * 0.35));

      float intensity = endFade * bottomEdge * (topFade * 0.62 + coreGlow * 0.78) * softStriation;

      // Luminous velvety emerald-green core -> serene sea-cyan -> gentle upper teal-indigo mist
      vec3 coreEmerald = vec3(0.08, 0.98, 0.44);
      vec3 midMint     = vec3(0.06, 0.80, 0.48);
      vec3 upperMist   = vec3(0.08, 0.28, 0.52);

      vec3 col = mix(coreEmerald, midMint, smoothstep(0.18, 0.56, v));
      col = mix(col, upperMist, smoothstep(0.52, 0.96, v));
      col += vec3(0.10, 0.28, 0.16) * coreGlow * softStriation * 0.42;

      vec3 V = normalize(cameraPosition - vWorldPos);
      float NoV = abs(dot(normalize(vWorldNormal), V));
      float viewFade = smoothstep(0.08, 0.48, NoV);

      float alpha = clamp(intensity * uLayerOpacity * uAuroraIntensity * viewFade, 0.0, 0.92);
      if (alpha < 0.002) discard;

      fragColor = vec4(col * alpha * 1.12, alpha);
    }
  `;

  // Grand sweeping S-curve ribbon filling the upper-right sky and dipping gracefully down center-right!
  const mainCurvePts = [
    new THREE.Vector3( 14.0, 0, -150.0),
    new THREE.Vector3( -9.0, 0, -134.0),
    new THREE.Vector3( -8.0, 0, -112.0),
    new THREE.Vector3( 16.0, 0,  -96.0),
    new THREE.Vector3( 50.0, 0,  -84.0),
    new THREE.Vector3( 86.0, 0,  -64.0),
    new THREE.Vector3(118.0, 0,  -36.0),
  ];

  // Wide dreamy atmospheric outer glow veil (creates the big blurry luminous halo!)
  const haloCurvePts = [
    new THREE.Vector3( 18.0, 0, -156.0),
    new THREE.Vector3( -4.0, 0, -139.0),
    new THREE.Vector3( -2.0, 0, -116.0),
    new THREE.Vector3( 22.0, 0, -100.0),
    new THREE.Vector3( 56.0, 0,  -88.0),
    new THREE.Vector3( 92.0, 0,  -68.0),
    new THREE.Vector3(124.0, 0,  -40.0),
  ];

  // Two optimized layers (saves 1 draw call while looking BIGGER, WIDER, and BLURRIER!)
  const layers = [
    { pts: mainCurvePts, hBot: 4.5, hTop: 58.0, width:  6.0, opacity: 0.62, phase: 0.0, softness: 0.35 },
    { pts: haloCurvePts, hBot: 1.5, hTop: 72.0, width: 15.0, opacity: 0.40, phase: 2.1, softness: 0.92 },
  ];

  layers.forEach((cfg, idx) => {
    const geo = buildAuroraCurtainGeo(cfg.pts, cfg.hBot, cfg.hTop, cfg.width, 108, 16);
    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: auroraVertexShader,
      fragmentShader: auroraFragmentShader,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: ARCTIC_LIGHT_UNIFORMS.uTime,
        uAuroraIntensity: ARCTIC_LIGHT_UNIFORMS.uAuroraIntensity,
        uLayerOpacity: { value: cfg.opacity },
        uPhaseOffset: { value: cfg.phase },
        uSoftness: { value: cfg.softness },
      },
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 12 + idx;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  });

  return { group, skyDome, stars };
}
