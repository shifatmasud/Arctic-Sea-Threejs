import * as THREE from 'three';
import { REAL_SCANS, ARCTIC_LIGHT_UNIFORMS, clamp, smoothstep } from './assets.js';

// =========================================================================
// PASS 7: DRAMATIC CRAGGY SCULPTED GLACIAL ICEBERGS (NOT IGLOOS, NOT LOW-POLY!)
// + REALISTIC LOW-FREEBOARD FLOATING SEA-ICE FLOES (GROUNDED IN ARCTIC PHOTOS)
// + TRANSPARENT REFRACTIVE AMBIENTCG ICE003 PARALLAX DEPTH + SNOW006
// + SHADE DEVICE LAB SINGLE UNIFIED SHADER PROGRAM
// =========================================================================

function hash2(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function noise2(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3.0 - 2.0 * fx);
  const uz = fz * fz * (3.0 - 2.0 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2(x, z) {
  return noise2(x, z) * 0.56
       + noise2(x * 2.11 + 3.1, z * 2.11 - 1.7) * 0.28
       + noise2(x * 4.27 - 2.3, z * 4.27 + 4.9) * 0.16;
}

function ridge2(x, z) {
  const n1 = 1.0 - Math.abs(noise2(x, z) * 2.0 - 1.0);
  const n2 = 1.0 - Math.abs(noise2(x * 2.17 + 4.3, z * 2.17 - 2.9) * 2.0 - 1.0);
  const n3 = 1.0 - Math.abs(noise2(x * 4.41 - 1.8, z * 4.41 + 5.7) * 2.0 - 1.0);
  return n1 * n1 * 0.56 + n2 * n2 * 0.30 + n3 * n3 * 0.14;
}

function smin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0.0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

// Pole-free, fully indexed welded sphere from IcosahedronGeometry (zero UV seam or polar pinch!)
function createWeldedUnitSphere(detail = 4) {
  const raw = new THREE.IcosahedronGeometry(1.0, detail);
  const srcPos = raw.attributes.position;
  const map = new Map();
  const uniquePos = [];
  const indices = [];
  for (let i = 0; i < srcPos.count; i++) {
    const x = srcPos.getX(i), y = srcPos.getY(i), z = srcPos.getZ(i);
    const key = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = uniquePos.length / 3;
      map.set(key, idx);
      uniquePos.push(x, y, z);
    }
    indices.push(idx);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(uniquePos, 3));
  geo.setIndex(indices);
  return geo;
}

function tagIceType(geo, typeVal) {
  const count = geo.attributes.position.count;
  const arr = new Float32Array(count);
  arr.fill(typeVal);
  geo.setAttribute('aIceType', new THREE.BufferAttribute(arr, 1));
  return geo;
}

// -------------------------------------------------------------------------
// ONE Unified Shade-Device-Lab Material for ALL Ice (Hero, Floes, Distant)
// Features: AmbientCG Ice003 + Snow006, 2-layer Snell-refracted interior
// crystalline parallax depth (n=1.309), dielectric ice Fresnel, backlit SSS
// -------------------------------------------------------------------------
function createUnifiedRefractiveIceMaterial() {
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#dcebfb'),
    map: REAL_SCANS.snowColor,
    normalMap: REAL_SCANS.snowNor,
    normalScale: new THREE.Vector2(0.40, 0.40),
    roughnessMap: REAL_SCANS.snowRough,
    roughness: 0.62,
    metalness: 0.0,
  });

  mat.customProgramCacheKey = () => 'arctic-ice-ambientcg-refractive-v7';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uIceColor = { value: REAL_SCANS.iceColor };
    shader.uniforms.uIceNor = { value: REAL_SCANS.iceNor };
    shader.uniforms.uIceRough = { value: REAL_SCANS.iceRough };
    shader.uniforms.uAuroraDir = ARCTIC_LIGHT_UNIFORMS.uAuroraDir;
    shader.uniforms.uAuroraIntensity = ARCTIC_LIGHT_UNIFORMS.uAuroraIntensity;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        attribute float aIceType; // 0.0 = hero/shelf, 0.5 = floe, 1.0 = distant
        varying vec3 vIceWorldPos;
        varying vec3 vIceWorldNormal;
        varying float vIceType;
      `)
      .replace('#include <worldpos_vertex>', /* glsl */ `
        #include <worldpos_vertex>
        vIceType = aIceType;
        vec4 iceWp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          iceWp = instanceMatrix * iceWp;
        #endif
        iceWp = modelMatrix * iceWp;
        vIceWorldPos = iceWp.xyz;
        mat3 iceNormMat = mat3(modelMatrix);
        #ifdef USE_INSTANCING
          iceNormMat = iceNormMat * mat3(instanceMatrix);
        #endif
        vIceWorldNormal = normalize(iceNormMat * objectNormal);
      `);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */ `
        #include <common>
        uniform sampler2D uIceColor;
        uniform sampler2D uIceNor;
        uniform sampler2D uIceRough;
        uniform vec3 uAuroraDir;
        uniform float uAuroraIntensity;
        varying vec3 vIceWorldPos;
        varying vec3 vIceWorldNormal;
        varying float vIceType;
      `)
      .replace('#include <map_fragment>', /* glsl */ `
        vec3 wn = normalize(vIceWorldNormal);
        vec3 Vw = normalize(cameraPosition - vIceWorldPos);
        float elev = vIceWorldPos.y;
        float isDistant = smoothstep(0.75, 0.98, vIceType);
        float isFloe    = smoothstep(0.25, 0.50, vIceType) * (1.0 - isDistant);

        // Snow clings to flatter upward ledges; steeper carved cliffs expose transparent glacial ice!
        float snowMask = smoothstep(0.50, 0.82, wn.y) * smoothstep(0.05, 0.65, elev + 0.14);

        vec3 wb = pow(abs(wn), vec3(3.0));
        wb /= max(wb.x + wb.y + wb.z, 1e-4);

        // Real AmbientCG Snow006 subtle frosted surface
        vec3 snowTex = texture2D(map, vIceWorldPos.xz * 0.22).rgb;
        float snowLuma = dot(snowTex, vec3(0.333));

        // FAST & FAKE-BUT-BEAUTIFUL SINGLE-PASS SNELL REFRACTION PARALLAX (n_ice = 1.309!)
        vec3 refrDir = refract(-Vw, wn, 1.0 / 1.309);
        vec3 pLayer1 = vIceWorldPos + refrDir * 0.65;
        vec3 pLayer2 = vIceWorldPos + refrDir * 1.65;

        vec2 iUv0 = (vIceWorldPos.xy * wb.z + vIceWorldPos.zy * wb.x + vIceWorldPos.xz * wb.y) * 0.18;
        vec2 iUv1 = (pLayer1.xy * wb.z + pLayer1.zy * wb.x + pLayer1.xz * wb.y) * 0.15 + vec2(0.21, 0.37);
        vec2 iUv2 = (pLayer2.xy * wb.z + pLayer2.zy * wb.x + pLayer2.xz * wb.y) * 0.12 + vec2(0.53, 0.19);

        float surfG = dot(texture2D(uIceColor, iUv0).rgb, vec3(0.333));
        float midG  = dot(texture2D(uIceColor, iUv1).rgb, vec3(0.333));
        float deepG = dot(texture2D(uIceColor, iUv2).rgb, vec3(0.333));

        // Crisp translucent glacial ice color depth: frosted cyan surface -> vivid glacial teal-blue -> deep sapphire core
        vec3 outerFrost   = vec3(0.52, 0.76, 0.92) * mix(0.84, 1.14, surfG);
        vec3 midRefract   = vec3(0.20, 0.58, 0.80) * mix(0.72, 1.28, midG);
        vec3 deepInterior = vec3(0.06, 0.24, 0.48) * mix(0.68, 1.32, deepG);

        float NoV = clamp(dot(wn, Vw), 0.0, 1.0);
        vec3 glacialIceCol = mix(outerFrost, mix(midRefract, deepInterior, 0.56), smoothstep(0.10, 0.80, NoV));
        // Subtle AmbientCG internal crystal fracture planes glowing softly inside the ice
        float vein = smoothstep(0.56, 0.84, midG) * (1.0 - isDistant);
        glacialIceCol += vec3(0.14, 0.38, 0.50) * vein * 0.48;

        // Real floating sea-ice floes have frosted snow tops with subtle wet darkened outer rims!
        float floeScale = mix(1.0, 0.72, isFloe);
        vec3 snowCol = vec3(0.64, 0.78, 0.94) * floeScale * mix(0.84, 1.12, snowLuma);

        vec3 col = mix(glacialIceCol, snowCol, snowMask * 0.84);

        // Crisp wet dark-ice waterline collar (0.0 .. +0.24m) — grounds icebergs & floes physically in water
        float wetBand = (1.0 - smoothstep(0.0, 0.24, elev)) * smoothstep(-0.14, 0.02, elev);
        col *= mix(1.0, 0.64, wetBand * (1.0 - isDistant * 0.85));

        // Luminous submerged glacial ice skirt (glows vivid aqua-turquoise through Snell's window!)
        float subMask = 1.0 - smoothstep(-0.35, 0.08, elev);
        float subDepth = exp(-max(0.0, -elev) * 0.58);
        col = mix(col, vec3(0.10, 0.82, 0.90) * (0.62 + 0.58 * subDepth), subMask * 0.92 * (1.0 - isDistant * 0.92));

        // Atmospheric polar twilight mist on distant peaks
        col = mix(col, vec3(0.24, 0.34, 0.50), isDistant * 0.50);

        diffuseColor.rgb = col;
      `)
      .replace('#include <normal_fragment_maps>', /* glsl */ `
        vec3 tWn = normalize(vIceWorldNormal);
        vec3 tWb = pow(abs(tWn), vec3(3.0));
        tWb /= max(tWb.x + tWb.y + tWb.z, 1e-4);
        float isDistN = smoothstep(0.75, 0.98, vIceType);
        float snowM = smoothstep(0.50, 0.82, tWn.y) * smoothstep(0.05, 0.65, vIceWorldPos.y + 0.14);
        vec2 nUv  = (vIceWorldPos.xy * tWb.z + vIceWorldPos.zy * tWb.x + vIceWorldPos.xz * tWb.y) * 0.19;
        vec2 nUv2 = nUv * 2.6 + vec2(0.37, 0.19);
        vec3 nIce  = texture2D(uIceNor, nUv).xyz * 2.0 - 1.0;
        vec3 nSnow = (texture2D(normalMap, vIceWorldPos.xz * 0.22).xyz * 2.0 - 1.0) * 0.65
                   + (texture2D(normalMap, vIceWorldPos.xz * 0.56 + vec2(0.4, 0.2)).xyz * 2.0 - 1.0) * 0.35;
        // Subtle real AmbientCG Ice003 crystalline fracture micro-relief via screen-space derivatives
        float rH = texture2D(uIceRough, nUv).r * 0.65 + texture2D(uIceRough, nUv2).r * 0.35;
        vec3 fracGrad = vec3(dFdx(rH), dFdy(rH), 0.0) * (1.0 - snowM * 0.75) * (1.0 - isDistN * 0.85) * 0.85;
        vec3 wP = mix(nIce * 0.55 + nSnow * 0.28, nSnow * 0.42, snowM) * (1.0 - isDistN * 0.72);
        normal = normalize(normal + (mat3(viewMatrix) * wP) - fracGrad);
      `)
      .replace('#include <roughnessmap_fragment>', /* glsl */ `
        float roughnessFactor = roughness;
        vec3 rn = normalize(vIceWorldNormal);
        float isDistR = smoothstep(0.75, 0.98, vIceType);
        float isFloeR = smoothstep(0.25, 0.50, vIceType) * (1.0 - isDistR);
        float isSnowR = smoothstep(0.50, 0.82, rn.y) * smoothstep(0.05, 0.65, vIceWorldPos.y + 0.14);
        float iceRScan = texture2D(uIceRough, vIceWorldPos.xz * 0.18 + vIceWorldPos.xy * 0.14).r;
        // Glossy refractive carved glacial ice (0.16..0.34) vs powdery snow ledges (0.86)
        float iceRough = mix(0.16, 0.34, iceRScan) + isFloeR * 0.26;
        roughnessFactor = mix(iceRough, 0.88, isSnowR);
        roughnessFactor = mix(roughnessFactor, 0.90, isDistR);
      `)
      .replace('#include <dithering_fragment>', /* glsl */ `
        {
          vec3 N = normalize(vIceWorldNormal);
          vec3 V = normalize(cameraPosition - vIceWorldPos);
          vec3 A = normalize(uAuroraDir);
          float elev = vIceWorldPos.y;
          float isDistE = smoothstep(0.75, 0.98, vIceType);
          float isFloeE = smoothstep(0.25, 0.50, vIceType) * (1.0 - isDistE);
          float snowMaskE = smoothstep(0.50, 0.82, N.y) * smoothstep(0.05, 0.65, elev + 0.14);
          float bareIce = 1.0 - snowMaskE * 0.78;

          // 1. Dielectric Ice Fresnel (n=1.309): crisp sky & aurora glint on refractive ice cliffs
          float NoV = clamp(dot(N, V), 0.0, 1.0);
          float iceFresnel = 0.018 + 0.982 * pow(1.0 - NoV, 4.2);
          vec3 R = reflect(-V, N);
          vec3 skyReflCol = mix(vec3(0.08, 0.15, 0.28), vec3(0.20, 0.38, 0.56), smoothstep(-0.1, 0.5, R.y));
          float aurAlign = pow(max(dot(R, A), 0.0), 2.8);
          skyReflCol += vec3(0.08, 0.44, 0.30) * aurAlign * uAuroraIntensity;
          vec3 glassySpec = skyReflCol * iceFresnel * bareIce * (1.0 - isDistE * 0.85) * 0.90;

          // 2. Translucent Glacial Subsurface Scattering (backlit turquoise edges & thin ridges)
          float backScatter = pow(clamp(dot(-A, V) * 0.5 + 0.5, 0.0, 1.0), 2.0);
          float rimSSS = pow(1.0 - NoV, 2.2);
          vec3 sss = vec3(0.10, 0.50, 0.68) * (0.10 + 0.32 * rimSSS + 0.14 * backScatter) * bareIce * (1.0 - isDistE * 0.75) * (1.0 - isFloeE * 0.45);

          // 3. Soft emerald-teal aurora sky bounce on aurora-facing glacial facets
          float aFace = clamp(dot(N, A), 0.0, 1.0) * smoothstep(-0.1, 0.6, N.y + 0.28);
          vec3 auroraBounce = vec3(0.05, 0.26, 0.18) * aFace * uAuroraIntensity * (0.45 + 0.55 * rimSSS) * (1.0 - isDistE * 0.70);

          // 4. Luminous underwater glacial turquoise shelf scatter (matches real Arctic submerged ice glow!)
          float subFade = exp(-max(0.0, -elev) * 0.62) * (1.0 - smoothstep(-0.32, 0.06, elev));
          vec3 underScatter = vec3(0.04, 0.62, 0.72) * subFade * 0.85 * (1.0 - isDistE * 0.92);

          gl_FragColor.rgb += (glassySpec + sss + auroraBounce + underScatter);

          // True height-attenuated exponential distance mist (matches ocean & skyDome horizon 1:1!)
          float camDistM = length(cameraPosition - vIceWorldPos);
          float hAtten = exp(-max(0.0, vIceWorldPos.y) * 0.045);
          float mistDist = max(0.0, camDistM - 16.0);
          float expoIceMist = (1.0 - exp(-pow(mistDist * 0.0112, 1.40))) * (0.48 + 0.52 * hAtten);
          vec3 iceMistLinear = vec3(0.066, 0.088, 0.172) + vec3(0.004, 0.018, 0.010) * uAuroraIntensity;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, iceMistLinear, clamp(expoIceMist, 0.0, 0.92));
        }
        #include <dithering_fragment>
      `);
  };

  return mat;
}

// -------------------------------------------------------------------------
// Dramatic Sculpted Craggy Glacial Massif Builder (Asymmetric multi-ridge peaks,
// sharp glacial arêtes, stepped cliff terraces, ZERO igloo domes, ZERO poles!)
// -------------------------------------------------------------------------
function createCraggyGlacialMassif({
  radiusX = 14.5,
  radiusZ = 9.8,
  height = 11.4,
  seed = 1.0,
  peaks = [],
  detail = 4,
  typeVal = 0.0,
}) {
  const geo = createWeldedUnitSphere(detail);
  const pos = geo.attributes.position;

  const ridgePeaks = peaks.length ? peaks : [
    { x: -0.18, z:  0.04, rx: 0.54, rz: 0.58, h: 1.00 },
    { x:  0.34, z: -0.08, rx: 0.46, rz: 0.52, h: 0.78 },
    { x: -0.58, z:  0.14, rx: 0.40, rz: 0.44, h: 0.54 },
  ];

  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);

    const ang = Math.atan2(uz, ux);
    // Angular jagged calving perimeter
    const perim = 0.84
      + 0.15 * Math.cos(ang * 2.0 + seed * 1.4)
      + 0.11 * Math.sin(ang * 3.0 - seed * 2.1)
      + 0.07 * Math.cos(ang * 5.0 + seed * 0.7);

    const nx = ux * perim;
    const nz = uz * perim;

    // Multi-peak craggy alpine/glacial elevation field (sharp ridges, NOT rounded igloos!)
    let peakH = 0.0;
    for (let k = 0; k < ridgePeaks.length; k++) {
      const pk = ridgePeaks[k];
      const d = Math.hypot((nx - pk.x) / pk.rx, (nz - pk.z) / pk.rz);
      // Concave-to-sharp glacial arête profile (1 - d)^1.15 -> dramatic chiseled mountain peaks!
      const c = pk.h * Math.pow(Math.max(0.0, 1.0 - Math.pow(d * 0.90, 1.65)), 1.20);
      peakH = Math.max(peakH, c) + 0.08 * Math.min(peakH, c);
    }

    const rNoise = ridge2(nx * 2.6 + seed * 5.3, nz * 2.6 - seed * 3.7);
    const fNoise = fbm2(nx * 3.8 - seed * 2.4, nz * 3.8 + seed * 4.1);
    const stepT = Math.floor(peakH * 4.5 + fNoise * 0.4) / 4.5;
    const strata = (stepT - peakH) * 0.22 + Math.sin(peakH * 12.0 + fNoise * 2.0) * 0.035;

    let wx = nx * radiusX;
    let wz = nz * radiusZ;
    let wy;

    if (uy >= 0.0) {
      // Steep faceted glacial cliff walls rising to sharp chiseled crests & stepped ledges!
      const rise = Math.pow(uy, 0.58);
      const sculptedH = peakH * (0.68 + 0.44 * rNoise) + strata * smoothstep(0.15, 0.75, peakH);
      wy = rise * sculptedH * height;

      // Carve deep vertical calving planes & angular cliff steps into the flanks
      const flank = smoothstep(0.05, 0.32, uy) * (1.0 - smoothstep(0.72, 0.98, uy));
      const carve = (rNoise - 0.46) * 2.3 + (fNoise - 0.50) * 1.4;
      wx += ux * carve * flank * (radiusX * 0.14);
      wz += uz * carve * flank * (radiusZ * 0.14);
    } else {
      const subD = -uy;
      const ramFlare = 1.0 + Math.sin(subD * Math.PI) * 0.24;
      wx *= ramFlare;
      wz *= ramFlare;
      wy = -subD * 4.2;
    }

    pos.setXYZ(i, wx, wy, wz);
  }

  geo.computeVertexNormals();
  return tagIceType(geo, typeVal);
}

// -------------------------------------------------------------------------
// Fractured Angular Tabular Foreground Ice Shelf (sharp cleaved cliff walls,
// flat stepped snow deck, sculpted angular corner crag)
// -------------------------------------------------------------------------
function createFracturedForegroundShelf(side = -1) {
  const geo = createWeldedUnitSphere(4);
  const pos = geo.attributes.position;
  const rx = 8.4;
  const rz = 5.8;
  const edgeAngles = [0.1, 0.9, 1.65, 2.4, 3.25, 4.1, 4.95, 5.75];

  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    const rXZ = Math.hypot(ux, uz);
    const dx = rXZ > 1e-5 ? ux / rXZ : 1.0;
    const dz = rXZ > 1e-5 ? uz / rXZ : 0.0;

    let polyR = 1.15;
    for (let k = 0; k < edgeAngles.length; k++) {
      const a = edgeAngles[k] + (side > 0 ? 0.38 : 0.0);
      const denom = dx * Math.cos(a) + dz * Math.sin(a);
      if (denom > 0.18) {
        const distK = 0.86 + 0.12 * Math.sin(k * 2.3 + side);
        polyR = smin(polyR, distK / denom, 0.08);
      }
    }

    let wx = ux * polyR * rx;
    let wz = uz * polyR * rz;
    let wy;

    if (uy >= 0.0) {
      const deckH = 0.72 + (fbm2(wx * 0.35 + side * 2.1, wz * 0.35) - 0.5) * 0.14;
      const outerT = clamp((side * ux + 0.16) / 0.82, 0.0, 1.0);
      const backT  = clamp((-uz + 0.42) / 1.10, 0.0, 1.0);
      const cragRidge = ridge2(wx * 0.28 + side * 3.1, wz * 0.28 - 1.2);
      const cragMask = smoothstep(0.28, 0.66, outerT * (0.55 + 0.45 * backT));
      const targetH = deckH + cragMask * (side < 0 ? 2.15 : 1.70) * (0.72 + 0.42 * cragRidge);
      wy = Math.pow(uy, 0.18) * targetH;
      const bevel = smoothstep(0.12, 0.45, uy) * 0.04;
      wx *= (1.0 - bevel);
      wz *= (1.0 - bevel);
    } else {
      const subD = -uy;
      const ramFlare = 1.02 + Math.sin(subD * Math.PI) * 0.08;
      wx *= ramFlare;
      wz *= ramFlare;
      wy = -subD * 2.2;
    }

    pos.setXYZ(i, wx, wy, wz);
  }

  geo.computeVertexNormals();
  return tagIceType(geo, 0.0);
}

// -------------------------------------------------------------------------
// Realistic Low-Freeboard Floating Sea-Ice Floes & Brash Ice
// Grounded in real Arctic floating sea-ice photography: thin crisp slabs
// sitting low in the water (~0.14..0.22m freeboard) with irregular fractured
// outlines and slightly raised snow-crusted edges!
// -------------------------------------------------------------------------
function createRealisticSeaIceFloe(variant = 0) {
  const isBrash = variant === 2;
  const geo = createWeldedUnitSphere(isBrash ? 2 : 3);
  const pos = geo.attributes.position;
  const edgeAngles = variant === 1
    ? [0.2, 1.25, 2.3, 3.4, 4.5, 5.5]
    : [0.0, 1.05, 2.1, 3.15, 4.2, 5.25];

  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);
    const rXZ = Math.hypot(ux, uz);
    const dx = rXZ > 1e-5 ? ux / rXZ : 1.0;
    const dz = rXZ > 1e-5 ? uz / rXZ : 0.0;

    let polyR = 1.12;
    for (let k = 0; k < edgeAngles.length; k++) {
      const denom = dx * Math.cos(edgeAngles[k]) + dz * Math.sin(edgeAngles[k]);
      if (denom > 0.18) {
        const dk = 0.82 + 0.16 * Math.sin(k * 2.7 + variant * 1.6);
        polyR = smin(polyR, dk / denom, 0.09);
      }
    }

    let rScale = polyR;
    let wy;
    if (!isBrash) {
      if (uy >= 0.0) {
        // Low-freeboard thin tabular sea ice with subtle pancake-ice edge lip
        const rimLip = smoothstep(0.60, 0.92, rXZ) * 0.04;
        wy = Math.pow(uy, 0.20) * (variant === 1 ? 0.15 : 0.20) + rimLip * smoothstep(0.2, 0.8, uy);
      } else {
        // Real Arctic floes have a wider submerged turquoise glacial ram visible through Snell's window!
        rScale *= 1.24;
        wy = uy * 0.72;
      }
    } else {
      wy = uy >= 0.0 ? Math.pow(uy, 0.42) * 0.24 : uy * 0.30;
    }

    pos.setXYZ(i, ux * rScale, wy, uz * rScale);
  }

  geo.computeVertexNormals();
  return tagIceType(geo, 0.5);
}

export function createArcticIcebergsAndFloes(fftOcean) {
  const group = new THREE.Group();
  const distantGroup = new THREE.Group();
  const iceMat = createUnifiedRefractiveIceMaterial();

  // 1. Two Art-Directed Craggy Sculpted Hero Icebergs
  const leftBergGeo = createCraggyGlacialMassif({
    radiusX: 15.8,
    radiusZ: 10.4,
    height: 12.2,
    seed: 1.7,
    detail: 4,
    typeVal: 0.0,
    peaks: [
      { x: -0.06, z:  0.00, rx: 0.60, rz: 0.62, h: 1.00 }, // dominant chiseled summit ridge
      { x:  0.38, z: -0.08, rx: 0.48, rz: 0.52, h: 0.78 }, // stepped right glacial shoulder
      { x: -0.48, z:  0.10, rx: 0.46, rz: 0.50, h: 0.66 }, // stepped left cliff buttress
      { x:  0.70, z:  0.14, rx: 0.34, rz: 0.40, h: 0.40 }, // low right calving shelf
      { x: -0.76, z:  0.14, rx: 0.32, rz: 0.38, h: 0.34 }, // low left calving spur
    ],
  });
  const leftBerg = new THREE.Mesh(leftBergGeo, iceMat);
  leftBerg.position.set(-19.2, -0.08, -27.5);
  leftBerg.rotation.y = 0.24;
  leftBerg.renderOrder = 1;
  leftBerg.castShadow = true;
  leftBerg.receiveShadow = true;
  leftBerg.matrixAutoUpdate = false;
  leftBerg.updateMatrix();
  group.add(leftBerg);

  const rightBergGeo = createCraggyGlacialMassif({
    radiusX: 11.8,
    radiusZ: 8.6,
    height: 9.6,
    seed: 4.9,
    detail: 4,
    typeVal: 0.0,
    peaks: [
      { x: -0.08, z:  0.02, rx: 0.56, rz: 0.58, h: 0.98 }, // primary sculpted twin-ridge crest
      { x:  0.34, z: -0.08, rx: 0.46, rz: 0.50, h: 0.72 }, // right faceted shoulder
      { x: -0.50, z:  0.12, rx: 0.40, rz: 0.44, h: 0.50 }, // left glacial spur
      { x:  0.64, z:  0.14, rx: 0.32, rz: 0.36, h: 0.32 }, // low trailing shelf
    ],
  });
  const rightBerg = new THREE.Mesh(rightBergGeo, iceMat);
  rightBerg.position.set(20.2, -0.08, -31.0);
  rightBerg.rotation.y = -0.38;
  rightBerg.renderOrder = 1;
  rightBerg.castShadow = true;
  rightBerg.receiveShadow = true;
  rightBerg.matrixAutoUpdate = false;
  rightBerg.updateMatrix();
  group.add(rightBerg);

  // 2. Two Crisp Fractured Tabular Foreground Framing Ice Shelves
  const fgLeft = new THREE.Mesh(createFracturedForegroundShelf(-1), iceMat);
  fgLeft.position.set(-11.0, -0.06, 15.8);
  fgLeft.rotation.y = 0.20;
  fgLeft.renderOrder = 1;
  fgLeft.castShadow = true;
  fgLeft.receiveShadow = true;
  fgLeft.matrixAutoUpdate = false;
  fgLeft.updateMatrix();
  group.add(fgLeft);

  const fgRight = new THREE.Mesh(createFracturedForegroundShelf(1), iceMat);
  fgRight.position.set(11.4, -0.06, 16.2);
  fgRight.rotation.y = -0.22;
  fgRight.renderOrder = 1;
  fgRight.castShadow = true;
  fgRight.receiveShadow = true;
  fgRight.matrixAutoUpdate = false;
  fgRight.updateMatrix();
  group.add(fgRight);

  // 3. 360-Degree Distant Craggy Polar Horizon Peaks
  const distantGeo = createCraggyGlacialMassif({
    radiusX: 1.0,
    radiusZ: 0.76,
    height: 1.0,
    seed: 8.3,
    detail: 3,
    typeVal: 1.0,
    peaks: [
      { x: -0.24, z:  0.00, rx: 0.56, rz: 0.58, h: 0.96 },
      { x:  0.28, z: -0.05, rx: 0.52, rz: 0.54, h: 0.84 },
      { x: -0.64, z:  0.12, rx: 0.38, rz: 0.42, h: 0.50 },
      { x:  0.64, z:  0.10, rx: 0.38, rz: 0.42, h: 0.46 },
    ],
  });

  const distantSpecs = [
    { x: -74, z: -64, sx: 22.0, sy:  9.8, sz: 14.0, ry: 0.3 },
    { x: -49, z: -78, sx: 20.0, sy: 10.2, sz: 13.5, ry: 1.1 },
    { x: -24, z: -92, sx: 18.0, sy:  7.2, sz: 12.0, ry: 2.2 },
    { x:  -1, z: -98, sx: 17.5, sy:  5.8, sz: 11.5, ry: 0.8 },
    { x:  21, z: -92, sx: 19.0, sy:  7.2, sz: 12.0, ry: 2.5 },
    { x:  44, z: -78, sx: 21.0, sy: 10.0, sz: 13.5, ry: 1.6 },
    { x:  70, z: -62, sx: 23.0, sy: 11.0, sz: 14.5, ry: 0.5 },
    { x:  88, z: -24, sx: 22.0, sy:  9.5, sz: 14.0, ry: 2.1 },
    { x:  86, z:  24, sx: 21.0, sy:  8.5, sz: 13.5, ry: 1.0 },
    { x:  58, z:  68, sx: 24.0, sy:  9.8, sz: 15.0, ry: 0.4 },
    { x:   6, z:  86, sx: 25.0, sy:  8.8, sz: 15.0, ry: 1.8 },
    { x: -48, z:  74, sx: 23.0, sy: 10.0, sz: 14.5, ry: 2.7 },
    { x: -86, z:  28, sx: 21.5, sy:  8.8, sz: 13.5, ry: 0.9 },
    { x: -88, z: -20, sx: 22.5, sy: 10.2, sz: 14.0, ry: 1.5 },
  ];

  const distantInst = new THREE.InstancedMesh(distantGeo, iceMat, distantSpecs.length);
  const dummy = new THREE.Object3D();
  distantSpecs.forEach((d, idx) => {
    dummy.position.set(d.x, -0.4, d.z);
    dummy.rotation.set(0, d.ry, 0);
    dummy.scale.set(d.sx, d.sy, d.sz);
    dummy.updateMatrix();
    distantInst.setMatrixAt(idx, dummy.matrix);
  });
  distantInst.instanceMatrix.needsUpdate = true;
  distantInst.renderOrder = 3;
  distantInst.matrixAutoUpdate = false;
  distantInst.updateMatrix();
  distantGroup.add(distantInst);
  group.add(distantGroup);

  // 4. Buoyancy-Driven Realistic Thin Sea-Ice Floes & Brash Ice
  const tabularSpecsA = [
    { x: -10.2, z:  -5.5, sx: 3.0, sy: 0.95, sz: 1.70, ry:  0.22 },
    { x:  16.4, z:  -6.5, sx: 2.6, sy: 0.90, sz: 1.60, ry: -0.32 },
    { x: -17.8, z:   1.8, sx: 1.9, sy: 0.85, sz: 1.25, ry:  0.58 },
    { x:  -4.2, z:  11.4, sx: 1.15, sy: 0.85, sz: 0.90, ry:  0.42 },
    { x:   5.4, z:  10.2, sx: 1.05, sy: 0.78, sz: 0.80, ry: -0.46 },
    { x:  -3.2, z: -15.5, sx: 1.45, sy: 0.82, sz: 1.02, ry: -0.20 },
    { x:  -7.0, z: -38.0, sx: 2.00, sy: 0.90, sz: 1.38, ry: -0.42 },
    { x: -29.0, z: -14.0, sx: 1.90, sy: 0.88, sz: 1.28, ry:  1.15 },
  ];

  const tabularSpecsB = [
    { x:   6.4, z:   1.5, sx: 1.10, sy: 0.78, sz: 0.76, ry:  0.15 },
    { x:   8.6, z:   3.0, sx: 0.80, sy: 0.72, sz: 0.62, ry:  1.05 },
    { x:  11.8, z: -16.5, sx: 1.40, sy: 0.80, sz: 0.96, ry:  0.76 },
    { x:  22.5, z:   3.4, sx: 1.30, sy: 0.78, sz: 0.88, ry: -0.68 },
    { x: -24.5, z:   7.2, sx: 1.78, sy: 0.85, sz: 1.12, ry:  0.38 },
    { x:   2.6, z: -28.0, sx: 1.65, sy: 0.82, sz: 1.08, ry:  0.90 },
    { x:   8.8, z: -43.0, sx: 2.15, sy: 0.92, sz: 1.42, ry:  0.28 },
    { x:  29.5, z: -16.0, sx: 1.85, sy: 0.86, sz: 1.22, ry: -0.85 },
  ];

  const brashSpecs = [];
  let bSeed = 88421;
  const bRand = () => {
    bSeed = (bSeed * 1664525 + 1013904223) >>> 0;
    return bSeed / 4294967296;
  };
  for (let i = 0; i < 62; i++) {
    const x = (bRand() - 0.5) * 62.0;
    const z = -46.0 + bRand() * 64.0;
    if (Math.hypot((x + 19.2) / 16.5, (z + 27.5) / 11.4) < 1.05) continue;
    if (Math.hypot((x - 20.2) / 12.8, (z + 31.0) / 9.6) < 1.05) continue;
    if (Math.hypot((x + 11.0) / 9.0, (z - 15.8) / 6.5) < 1.05) continue;
    if (Math.hypot((x - 11.4) / 9.0, (z - 16.2) / 6.5) < 1.05) continue;
    const s = 0.16 + Math.pow(bRand(), 2.0) * 0.48;
    brashSpecs.push({
      x, z,
      sx: s * (0.8 + bRand() * 0.55),
      sy: s * (0.24 + bRand() * 0.16),
      sz: s * (0.8 + bRand() * 0.55),
      ry: bRand() * Math.PI * 2.0,
    });
  }
  for (let i = 0; i < 16; i++) {
    const isLeft = i < 8;
    const cx = isLeft ? -4.8 : 5.2;
    const cz = 14.4 + (bRand() - 0.5) * 4.2;
    const x = cx + (isLeft ? 1 : -1) * bRand() * 2.6;
    const s = 0.14 + bRand() * 0.22;
    brashSpecs.push({
      x, z: cz,
      sx: s * (0.9 + bRand() * 0.5),
      sy: s * 0.36,
      sz: s * (0.8 + bRand() * 0.5),
      ry: bRand() * Math.PI * 2.0,
    });
  }

  const tabInstA = new THREE.InstancedMesh(createRealisticSeaIceFloe(0), iceMat, tabularSpecsA.length);
  const tabInstB = new THREE.InstancedMesh(createRealisticSeaIceFloe(1), iceMat, tabularSpecsB.length);
  const brashInst = new THREE.InstancedMesh(createRealisticSeaIceFloe(2), iceMat, brashSpecs.length);
  [tabInstA, tabInstB, brashInst].forEach((inst) => {
    inst.renderOrder = 2;
    inst.receiveShadow = true;
    inst.frustumCulled = false;
    group.add(inst);
  });

  const buoyancyTmp = { y: 0, pitch: 0, roll: 0, surgeX: 0, surgeZ: 0 };

  function updateBatch(inst, specs, elapsed, waveScale, ampMul = 1.0) {
    for (let i = 0; i < specs.length; i++) {
      const f = specs[i];
      const span = Math.max(f.sx, f.sz);
      fftOcean.solveBuoyancy(f.x, f.z, span, elapsed, waveScale, buoyancyTmp);
      dummy.position.set(f.x + buoyancyTmp.surgeX * ampMul, buoyancyTmp.y, f.z + buoyancyTmp.surgeZ * ampMul);
      dummy.rotation.set(
        buoyancyTmp.pitch * ampMul,
        f.ry + Math.sin(elapsed * 0.14 + i * 1.1) * 0.025 * ampMul,
        buoyancyTmp.roll * ampMul
      );
      dummy.scale.set(f.sx, f.sy, f.sz);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
  }

  function updateBuoyancy(elapsed, waveScale = 1.0) {
    updateBatch(tabInstA, tabularSpecsA, elapsed, waveScale, 1.0);
    updateBatch(tabInstB, tabularSpecsB, elapsed, waveScale, 1.0);
    updateBatch(brashInst, brashSpecs, elapsed, waveScale, 1.12);
  }

  updateBuoyancy(0.0, 1.0);

  return {
    group,
    distantGroup,
    updateBuoyancy,
    floeCount: tabularSpecsA.length + tabularSpecsB.length + brashSpecs.length,
  };
}
