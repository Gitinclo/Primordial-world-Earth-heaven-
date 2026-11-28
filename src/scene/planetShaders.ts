import * as THREE from 'three';

/**
 * Generates a tileable grayscale procedural stone ashlar & micro-grain bump texture
 * so voxel castle walls show authentic cut-stone courses and mortar bevels.
 */
export function createStoneAshlarBumpTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const rows = 4;
    const rowH = size / rows;
    const brickW = size / 2;

    for (let y = 0; y < size; y++) {
      const rowIdx = Math.floor(y / rowH);
      const localY = y % rowH;
      const offsetX = (rowIdx % 2) * (brickW * 0.5);
      for (let x = 0; x < size; x++) {
        const sx = (x + offsetX) % size;
        const localX = sx % brickW;

        const isMortarH = localY < 4 || localY >= rowH - 3;
        const isMortarV = localX < 4 || localX >= brickW - 3;

        const ux = (x / size) * Math.PI * 2;
        const uy = (y / size) * Math.PI * 2;
        const micro =
          Math.sin(ux * 9 + Math.cos(uy * 7)) * 0.14 +
          Math.cos(uy * 15 + Math.sin(ux * 13)) * 0.10 +
          Math.sin((ux - uy) * 23) * 0.06;

        let height = 0.72 + micro;
        if (isMortarH || isMortarV) {
          height = 0.18 + micro * 0.25;
        }
        const val = Math.max(0, Math.min(255, Math.round(height * 255)));
        const idx = (y * size + x) * 4;
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

/**
 * Generates an organic multi-frequency ground/grass/rock bump texture for walkable hills.
 */
export function createTerrainMicroBumpTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const ux = (x / size) * Math.PI * 2;
        const uy = (y / size) * Math.PI * 2;
        const n =
          Math.sin(ux * 4 + Math.cos(uy * 3)) * 0.30 +
          Math.cos(uy * 9 + Math.sin(ux * 7)) * 0.22 +
          Math.sin((ux + uy) * 17) * 0.15 +
          Math.cos((ux * 2 - uy) * 25) * 0.08;
        const val = Math.max(0, Math.min(255, Math.round((0.5 + n * 0.45) * 255)));
        const idx = (y * size + x) * 4;
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 16);
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

/**
 * Unified Float64-safe Rayleigh + Mie Atmospheric Scattering & Crisp Pinpoint Starfield Sky Shader.
 * Uses CPU-normalized camera altitude `uCamAltNorm = (camR - R) / R` and radial `uCamUpDir`
 * to eliminate float32 catastrophic cancellation at R = 500,000,000 m.
 */
export function createAtmosphereSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.65, 0.38, 0.65).normalize() },
      uCamUpDir: { value: new THREE.Vector3(0, 1, 0) },
      uCamAltNorm: { value: 1.8 },
      uAtmoTopNorm: { value: 1.038 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vRayDir;
      void main() {
        vRayDir = normalize(position);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;

      uniform vec3 uSunDir;
      uniform vec3 uCamUpDir;
      uniform float uCamAltNorm;
      uniform float uAtmoTopNorm;
      uniform float uTime;

      varying vec3 vRayDir;

      vec3 hash33(vec3 p) {
        p = fract(p * vec3(443.8975, 397.2973, 491.1871));
        p += dot(p, p.yxz + 19.19);
        return fract((p.xxy + p.yxx) * p.zyx);
      }

      // Smooth circular pinpoint starfield layer (zero square pixel blocks!)
      vec3 starLayer(vec3 rd, float scale, float density) {
        vec3 p = rd * scale;
        vec3 cell = floor(p);
        vec3 f = fract(p);
        vec3 rnd = hash33(cell);
        if (rnd.z < density) return vec3(0.0);
        vec3 center = 0.2 + 0.6 * rnd;
        float d = length(f - center);
        float radius = mix(0.07, 0.17, fract(rnd.x * 13.7));
        float intensity = smoothstep(radius, 0.0, d);
        intensity *= intensity;
        float twinkle = 0.78 + 0.22 * sin(uTime * 1.6 + rnd.y * 62.8);
        vec3 tint = mix(vec3(0.76, 0.88, 1.0), vec3(1.0, 0.91, 0.76), rnd.x);
        return tint * intensity * twinkle;
      }

      vec2 intersectNormalizedSphere(vec3 upDir, float camAlt, vec3 rd, float sphereR) {
        float camR = 1.0 + camAlt;
        float b = camR * dot(upDir, rd);
        float c = (camR - sphereR) * (camR + sphereR);
        float disc = b * b - c;
        if (disc < 0.0) return vec2(1e6, -1e6);
        float s = sqrt(disc);
        return vec2(-b - s, -b + s);
      }

      void main() {
        vec3 rd = normalize(vRayDir);
        vec3 sun = normalize(uSunDir);
        vec3 upDir = normalize(uCamUpDir);

        // 1. Crisp multi-scale pinpoint starfield & subtle galactic dust band
        vec3 stars = starLayer(rd, 135.0, 0.965) * 1.15 + starLayer(rd, 260.0, 0.978) * 0.75;
        float galactic = exp(-pow(dot(rd, normalize(vec3(0.32, 0.79, -0.52))) * 3.6, 2.0));
        vec3 spaceBg = vec3(0.004, 0.007, 0.018) + vec3(0.014, 0.022, 0.044) * galactic + stars;

        // 2. Solar disc & soft corona
        float sunCos = dot(rd, sun);
        float sunDisc = smoothstep(0.99945, 0.99982, sunCos);
        float sunHalo = pow(max(sunCos, 0.0), 42.0) * 0.42 + pow(max(sunCos, 0.0), 6.0) * 0.05;
        vec3 sunGlow = vec3(1.0, 0.94, 0.80) * sunDisc * 3.0 + vec3(1.0, 0.76, 0.48) * sunHalo;

        // 3. Analytical Rayleigh + Mie Atmospheric Scattering
        vec2 atmoHit = intersectNormalizedSphere(upDir, uCamAltNorm, rd, uAtmoTopNorm);
        vec3 atmoColor = vec3(0.0);
        float skyOpacity = 0.0;

        if (atmoHit.y > 0.0) {
          float tStart = max(0.0, atmoHit.x);
          float tEnd = atmoHit.y;
          vec2 planetHit = intersectNormalizedSphere(upDir, uCamAltNorm, rd, 1.0);
          if (planetHit.x > 0.0) {
            tEnd = min(tEnd, planetHit.x);
          }

          float pathLen = max(0.0, tEnd - tStart);
          float atmoH = uAtmoTopNorm - 1.0;

          if (uCamAltNorm < atmoH * 0.85) {
            // Surface & low-flight sky dome: rich Rayleigh azure zenith -> soft misty horizon -> golden sunset
            float elevCos = dot(rd, upDir);
            float sunElev = dot(upDir, sun);
            float dayFactor = smoothstep(-0.18, 0.28, sunElev);
            float sunsetFactor = exp(-pow((sunElev + 0.02) * 5.2, 2.0));

            float horizonGrad = pow(1.0 - clamp(elevCos, 0.0, 1.0), 2.4);
            vec3 zenithDay = vec3(0.08, 0.25, 0.62);
            vec3 horizonDay = vec3(0.50, 0.72, 0.92);
            vec3 sunsetHue = vec3(0.96, 0.46, 0.20);

            vec3 daySky = mix(zenithDay, horizonDay, horizonGrad);
            daySky = mix(daySky, sunsetHue, sunsetFactor * (0.35 + 0.65 * horizonGrad) * (0.4 + 0.6 * max(sunCos, 0.0)));
            vec3 nightSky = vec3(0.012, 0.022, 0.052) * (0.5 + 0.5 * horizonGrad);

            float groundFade = smoothstep(-0.14, 0.01, elevCos);
            vec3 skyDome = mix(nightSky, daySky, dayFactor) + vec3(1.0, 0.85, 0.62) * pow(max(sunCos, 0.0), 28.0) * (0.35 + 0.55 * dayFactor);
            float altBlend = clamp(1.0 - uCamAltNorm / (atmoH * 0.85), 0.0, 1.0);
            atmoColor = skyDome * groundFade;
            skyOpacity = altBlend * dayFactor * 0.95;
          } else if (pathLen > 0.0) {
            // Orbital atmospheric limb halo
            vec3 ro = upDir * (1.0 + uCamAltNorm);
            float stepLen = pathLen / 8.0;
            float scaleH = atmoH * 0.22;
            vec3 betaR = vec3(4.2, 11.2, 26.5) / atmoH;
            float phaseR = 0.75 * (1.0 + sunCos * sunCos);
            float g = 0.72;
            float phaseM = 0.5 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * sunCos, 1.5);

            vec3 scatter = vec3(0.0);
            float optDepth = 0.0;
            for (int i = 0; i < 8; i++) {
              vec3 p = ro + rd * (tStart + (float(i) + 0.5) * stepLen);
              float hNorm = max(0.0, length(p) - 1.0);
              float dens = exp(-hNorm / scaleH) * stepLen;
              optDepth += dens;
              float sunDot = dot(normalize(p), sun);
              float dayMask = smoothstep(-0.22, 0.24, sunDot);
              float terminator = exp(-pow((sunDot + 0.02) * 5.0, 2.0));
              vec3 tint = mix(betaR * phaseR, vec3(22.0, 9.0, 3.8) / atmoH, terminator * 0.52);
              scatter += (tint + vec3(1.4 / atmoH) * phaseM) * dens * dayMask * exp(-optDepth * 3.2 / atmoH);
            }
            atmoColor = scatter * 1.25;
          }
        }

        vec3 finalCol = mix(spaceBg + sunGlow, atmoColor, skyOpacity) + (1.0 - skyOpacity) * atmoColor;
        gl_FragColor = vec4(finalCol, 1.0);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
}

/**
 * Aliasing-free Animated Fresnel Ocean Shader (supports Three.js logarithmicDepthBuffer).
 * Uses low-amplitude organic wave ripples so orbital specular sun glint is silky smooth with zero moiré!
 */
export function createOceanMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.65, 0.38, 0.65).normalize() },
      uTime: { value: 0 },
      uWaveScale: { value: 18.0 },
      uWaveAmp: { value: 0.008 },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>

      varying vec3 vNormalDir;
      varying vec3 vCamRelPos;
      varying vec3 vUnitDir;

      void main() {
        vUnitDir = normalize(normal);
        vNormalDir = normalize(mat3(modelMatrix) * normal);
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vCamRelPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      #include <common>
      #include <logdepthbuf_pars_fragment>

      uniform vec3 uSunDir;
      uniform float uTime;
      uniform float uWaveScale;
      uniform float uWaveAmp;

      varying vec3 vNormalDir;
      varying vec3 vCamRelPos;
      varying vec3 vUnitDir;

      void main() {
        #include <logdepthbuf_fragment>

        vec3 sun = normalize(uSunDir);
        vec3 n = normalize(vNormalDir);
        vec3 viewDir = normalize(-vCamRelPos);

        // Smooth non-aliasing organic swell
        vec3 p = vUnitDir * uWaveScale;
        float w1 = sin(p.x * 1.3 + p.y * 0.9 + uTime * 0.9) * cos(p.z * 1.1 - uTime * 0.7);
        float w2 = sin(p.y * 2.1 - p.z * 1.7 + uTime * 1.15);
        vec3 wn = normalize(n + vec3(w1, w2 * 0.6, -w1) * uWaveAmp);

        float ndotl = max(dot(wn, sun), 0.0);
        float dayMask = smoothstep(-0.20, 0.28, dot(n, sun));
        float fresnel = pow(1.0 - max(dot(wn, viewDir), 0.0), 4.0);

        vec3 halfVec = normalize(sun + viewDir);
        float spec = pow(max(dot(wn, halfVec), 0.0), 58.0) * 0.55 * dayMask;

        vec3 abyss = vec3(0.012, 0.055, 0.16);
        vec3 shallow = vec3(0.025, 0.15, 0.30);
        vec3 skyReflect = mix(vec3(0.02, 0.04, 0.10), vec3(0.22, 0.45, 0.78), dayMask);

        vec3 waterBase = mix(abyss, shallow, 0.22 + 0.35 * ndotl) * (0.10 + 0.95 * ndotl);
        vec3 col = mix(waterBase, skyReflect, clamp(0.10 + fresnel * 0.62, 0.0, 0.80));
        col += vec3(1.0, 0.92, 0.76) * spec;

        float limb = pow(1.0 - max(dot(n, viewDir), 0.0), 2.8) * dayMask;
        col += vec3(0.14, 0.34, 0.68) * limb * 0.42;

        gl_FragColor = vec4(col, 0.94);
      }
    `,
    transparent: true,
    depthWrite: true,
  });
}

/**
 * Procedural drifting Earth Cloud Shell for orbital & mid-altitude realism.
 */
export function createCloudLayerMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.65, 0.38, 0.65).normalize() },
      uTime: { value: 0 },
      uOpacity: { value: 0.62 },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>

      varying vec3 vUnitDir;
      void main() {
        vUnitDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      #include <common>
      #include <logdepthbuf_pars_fragment>

      uniform vec3 uSunDir;
      uniform float uTime;
      uniform float uOpacity;

      varying vec3 vUnitDir;

      float hash(vec3 p) {
        p = fract(p * 0.3183099 + 0.1);
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }

      float noise(vec3 x) {
        vec3 i = floor(x);
        vec3 f = fract(x);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
              mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
              mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
          f.z
        );
      }

      float fbm(vec3 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p = p * 2.06 + vec3(1.7, 3.1, 2.3);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        #include <logdepthbuf_fragment>

        vec3 d = normalize(vUnitDir);
        float rot = uTime * 0.008;
        float cs = cos(rot), sn = sin(rot);
        vec3 drifted = vec3(d.x * cs - d.z * sn, d.y, d.x * sn + d.z * cs);

        vec3 warp = vec3(fbm(drifted * 3.2), fbm(drifted * 3.2 + 4.1), fbm(drifted * 3.2 + 8.3));
        float cloud = fbm(drifted * 4.5 + warp * 1.15);
        float alpha = smoothstep(0.54, 0.80, cloud) * uOpacity;
        if (alpha < 0.015) discard;

        float sunDot = dot(d, normalize(uSunDir));
        float light = smoothstep(-0.22, 0.35, sunDot);
        float sunset = exp(-pow((sunDot + 0.02) * 5.0, 2.0));
        vec3 col = mix(vec3(0.04, 0.07, 0.14), vec3(0.92, 0.94, 0.97), light);
        col = mix(col, vec3(0.98, 0.62, 0.38), sunset * 0.45);

        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}
