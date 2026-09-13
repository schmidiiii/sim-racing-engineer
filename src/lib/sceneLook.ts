/** What makes the replay look like a place rather than a diagram: a sky with a
 *  horizon, surfaces with grain, trees with a shape, and light for the car paint
 *  to reflect.
 *
 *  All of it is generated. Photographs would mean licence terms and megabytes in
 *  the installer for surfaces seen at speed from behind a car, and what actually
 *  reads at that distance is the grain, the haze and the shading — which noise and
 *  a few shaders give for nothing. */

import * as THREE from 'three'

// ── Noise ────────────────────────────────────────────────────────────────────

/** Deterministic, so a circuit looks the same every time it is opened */
export function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5
    return ((s >>> 0) % 1_000_000) / 1_000_000
  }
}

/** Tileable value noise: `n` lattice cells across the tile, so it wraps */
function tileNoise(n: number, rand: () => number) {
  const g = new Float32Array(n * n)
  for (let i = 0; i < g.length; i++) g[i] = rand()
  return (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y)
    const tx = x - xi, ty = y - yi
    const at = (a: number, b: number) => g[(((b % n) + n) % n) * n + (((a % n) + n) % n)]
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty)
    const a = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx
    const b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx
    return a + (b - a) * sy
  }
}

/** Several octaves of tileable noise, 0…1 */
function fractal(rand: () => number, base: number, octaves: number) {
  const layers = Array.from({ length: octaves }, (_, o) => tileNoise(base << o, rand))
  return (u: number, v: number) => {
    let sum = 0, amp = 1, norm = 0
    layers.forEach((f, o) => {
      sum += f(u * (base << o), v * (base << o)) * amp
      norm += amp; amp *= 0.5
    })
    return sum / norm
  }
}

// ── Surface textures ─────────────────────────────────────────────────────────

export type Surface = 'asphalt' | 'grass' | 'gravel' | 'kerb'

/** A detail texture and, for the surfaces that shine differently in patches, a
 *  roughness map. Near white on average: the texture multiplies the material or
 *  vertex colour, so it carries grain and not a shade of its own. */
export const surfaceMaps = (() => {
  const cache = new Map<Surface, { map: THREE.Texture; rough: THREE.Texture | null }>()
  return (kind: Surface, anisotropy = 8) => {
    const hit = cache.get(kind)
    if (hit) return hit
    const S = 512
    const rand = rng({ asphalt: 11, grass: 23, gravel: 37, kerb: 41 }[kind])
    const colour = document.createElement('canvas'), rough = document.createElement('canvas')
    colour.width = colour.height = rough.width = rough.height = S
    const cImg = colour.getContext('2d')!.createImageData(S, S)
    const rImg = rough.getContext('2d')!.createImageData(S, S)
    const patches = fractal(rand, 4, 3)
    const grain = fractal(rand, 64, 2)
    const clumps = fractal(rand, 16, 3)

    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const u = x / S, v = y / S
        let lum = 1, r = 0.9, warm = 0
        if (kind === 'asphalt') {
          // Aggregate: a fine dark and light speckle over slow patches of wear
          const speck = rand()
          lum = 0.84 + (patches(u, v) - 0.5) * 0.22 + (grain(u, v) - 0.5) * 0.3
          if (speck > 0.955) lum += 0.45 * rand()          // light stones
          else if (speck < 0.07) lum -= 0.3 * rand()       // voids
          r = 0.82 + (patches(u + 0.37, v) - 0.5) * 0.3 + (speck > 0.965 ? -0.25 : 0)
        } else if (kind === 'grass') {
          // Clumps and blades: coarse mottling with streaky fine detail
          const blade = grain(u * 0.5, v * 2)
          lum = 0.82 + (clumps(u, v) - 0.5) * 0.38 + (blade - 0.5) * 0.3 + (patches(u, v) - 0.5) * 0.14
          warm = (patches(u + 0.5, v + 0.2) - 0.5) * 0.25     // dry patches go yellow
          r = 0.95
        } else if (kind === 'gravel') {
          // Pebbles: blobs of different brightness with dark gaps between them
          const c = clumps(u * 2, v * 2), f = grain(u, v)
          lum = 0.8 + (c - 0.5) * 0.35 + (f - 0.5) * 0.45
          if (rand() > 0.92) lum -= 0.3
          r = 1
        } else {
          // Paint worn by tyres: mostly clean, rubbered in streaks along it
          lum = 0.93 + (grain(u, v) - 0.5) * 0.1 - Math.max(0, patches(u * 0.25, v) - 0.55) * 0.6
          r = 0.6 + (grain(u, v) - 0.5) * 0.2
        }
        const o = (y * S + x) * 4
        const L = Math.max(0, Math.min(1, lum)) * 255
        cImg.data[o] = Math.min(255, L * (1 + warm * 0.3))
        cImg.data[o + 1] = L
        cImg.data[o + 2] = Math.max(0, L * (1 - warm * 0.6))
        cImg.data[o + 3] = 255
        const R = Math.max(0, Math.min(1, r)) * 255
        rImg.data[o] = rImg.data[o + 1] = rImg.data[o + 2] = R
        rImg.data[o + 3] = 255
      }
    }
    colour.getContext('2d')!.putImageData(cImg, 0, 0)
    rough.getContext('2d')!.putImageData(rImg, 0, 0)
    const make = (cv: HTMLCanvasElement, srgb: boolean) => {
      const t = new THREE.CanvasTexture(cv)
      t.wrapS = t.wrapT = THREE.RepeatWrapping
      t.anisotropy = anisotropy
      if (srgb) t.colorSpace = THREE.SRGBColorSpace
      return t
    }
    const out = {
      map: make(colour, true),
      rough: kind === 'asphalt' || kind === 'kerb' ? make(rough, false) : null,
    }
    cache.set(kind, out)
    return out
  }
})()

/** Texture coordinates straight from the ground plan, in world units. A strip
 *  that bends round a corner then shows its grain at the same size and the same
 *  way round as the ground beside it. */
export function planarUV(geo: THREE.BufferGeometry) {
  const p = geo.attributes.position as THREE.BufferAttribute
  const uv = new Float32Array(p.count * 2)
  for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getX(i); uv[i * 2 + 1] = p.getZ(i) }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  return geo
}

/** One texture per material, so each can repeat at its own scale */
export function tiled(tex: THREE.Texture, tileUnits: number) {
  const t = tex.clone()
  t.repeat.set(1 / tileUnits, 1 / tileUnits)
  t.needsUpdate = true
  return t
}

// ── Sky ──────────────────────────────────────────────────────────────────────

const SKY_VERT = /* glsl */`
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 p = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * p;
    gl_Position.z = gl_Position.w;          // always at the far plane
  }`
const SKY_FRAG = /* glsl */`
  uniform vec3 topColor;
  uniform vec3 horizonColor;
  uniform vec3 groundColor;
  uniform vec3 sunDir;
  uniform vec3 sunColor;
  uniform float sunStrength;
  uniform float horizonGlow;
  varying vec3 vDir;
  void main() {
    vec3 d = normalize(vDir);
    float h = d.y;
    // Haze is thickest at the horizon and thins quickly with height
    vec3 sky = mix(horizonColor, topColor, pow(clamp(h, 0.0, 1.0), 0.45));
    vec3 col = h >= 0.0 ? sky : mix(horizonColor, groundColor, clamp(-h * 4.0, 0.0, 1.0));
    float s = max(dot(d, normalize(sunDir)), 0.0);
    col += sunColor * (pow(s, 900.0) * 6.0 + pow(s, 12.0) * 0.18) * sunStrength;
    // Afterglow: a broad warm band low on the horizon towards the sun, fading
    // upwards and round the sky away from it
    float band = pow(1.0 - clamp(abs(h), 0.0, 1.0), 7.0);
    col += sunColor * (pow(s, 3.0) * 0.9 + 0.12) * band * horizonGlow;
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`

export interface SkyDome {
  mesh: THREE.Mesh
  uniforms: {
    topColor: { value: THREE.Color }
    horizonColor: { value: THREE.Color }
    groundColor: { value: THREE.Color }
    sunDir: { value: THREE.Vector3 }
    sunColor: { value: THREE.Color }
    sunStrength: { value: number }
    horizonGlow: { value: number }
  }
}

export function buildSky(radius: number): SkyDome {
  const uniforms = {
    topColor: { value: new THREE.Color(0x3f7fcf) },
    horizonColor: { value: new THREE.Color(0xcfe3f2) },
    groundColor: { value: new THREE.Color(0x6f7d68) },
    sunDir: { value: new THREE.Vector3(0.4, 0.8, 0.3) },
    sunColor: { value: new THREE.Color(0xfff3e0) },
    sunStrength: { value: 1 },
    horizonGlow: { value: 0 },
  }
  const mat = new THREE.ShaderMaterial({
    uniforms, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
    side: THREE.BackSide, depthWrite: false, fog: false,
  })
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 16), mat)
  mesh.frustumCulled = false
  mesh.renderOrder = -1
  return { mesh, uniforms }
}

/** The colours of a sky, from the plain tint the rest of the viewer works with */
export function skyColours(tint: THREE.Color, dark: boolean) {
  const hsl = { h: 0, s: 0, l: 0 }
  tint.getHSL(hsl)
  return {
    top: new THREE.Color().setHSL(hsl.h, Math.min(1, hsl.s * 1.25), hsl.l * (dark ? 0.55 : 0.62)),
    horizon: new THREE.Color().setHSL(hsl.h, hsl.s * 0.55, Math.min(0.92, hsl.l * (dark ? 1.15 : 1.12) + 0.04)),
  }
}

/** Reflections for the paint and the rims: the same sky, blurred into an
 *  environment map, with a bright patch where the sun is */
export function buildEnvironment(renderer: THREE.WebGLRenderer, dark: boolean) {
  const envScene = new THREE.Scene()
  const sky = buildSky(10)
  const tint = new THREE.Color(dark ? 0x1a1e2a : 0x9ec8e8)
  const c = skyColours(tint, dark)
  sky.uniforms.topColor.value.copy(c.top)
  sky.uniforms.horizonColor.value.copy(c.horizon)
  sky.uniforms.groundColor.value.set(dark ? 0x0c0f0c : 0x4a5a3c)
  sky.uniforms.sunStrength.value = dark ? 0.2 : 3
  // The shader tone maps for the screen; an environment has to stay linear
  ;(sky.mesh.material as THREE.ShaderMaterial).toneMapped = false
  envScene.add(sky.mesh)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const rt = pmrem.fromScene(envScene, 0.02)
  pmrem.dispose()
  sky.mesh.geometry.dispose()
  ;(sky.mesh.material as THREE.Material).dispose()
  return rt
}

// ── Trees ────────────────────────────────────────────────────────────────────

/** Leaf clusters and conifer sprays, drawn once. Grey-green on transparency: the
 *  tree's own colour comes from its instance, so one texture serves every shade.
 *
 *  A crown built from these reads as foliage because its outline is broken up —
 *  a closed shape, however lumpy, is what made the trees look like broccoli. */
export const foliageTextures = (() => {
  let cached: { leaves: THREE.Texture; needles: THREE.Texture } | null = null
  return (anisotropy = 8) => {
    if (cached) return cached
    const S = 512
    const draw = (paint: (ctx: CanvasRenderingContext2D, rand: () => number) => void, seed: number) => {
      const cv = document.createElement('canvas')
      cv.width = cv.height = S
      const ctx = cv.getContext('2d')!
      paint(ctx, rng(seed))
      const t = new THREE.CanvasTexture(cv)
      t.colorSpace = THREE.SRGBColorSpace
      t.anisotropy = anisotropy
      return t
    }
    // Colour of a leaf at a point of a clump: lit from above and one side,
    // darker underneath and inside. It is this — not detail — that makes a card
    // read as a mass of leaves rather than as speckle.
    const tone = (lx: number, ly: number, rand: () => number) => {
      const light = Math.max(0, Math.min(1, 0.55 - ly * 0.55 - lx * 0.2 + (rand() - 0.5) * 0.25))
      return 70 + light * 175
    }
    const leaves = draw((ctx, rand) => {
      // Clumps of leaves, overlapping, filling the middle of the card with a
      // ragged edge. Each clump shaded as a small ball.
      const CLUMPS = 16
      for (let c = 0; c < CLUMPS; c++) {
        const a = rand() * Math.PI * 2
        const rr = Math.pow(rand(), 0.8) * S * 0.28
        const cx = S / 2 + Math.cos(a) * rr, cy = S / 2 + Math.sin(a) * rr * 0.85
        const R = S * (0.1 + rand() * 0.08)
        for (let k = 0; k < 150; k++) {
          const aa = rand() * Math.PI * 2, d = Math.sqrt(rand()) * R
          const lx = Math.cos(aa) * d / R, ly = Math.sin(aa) * d / R
          const g = tone(lx, ly, rand)
          ctx.fillStyle = `rgb(${g * (0.84 + rand() * 0.1)},${g},${g * (0.66 + rand() * 0.12)})`
          ctx.save()
          ctx.translate(cx + lx * R, cy + ly * R)
          ctx.rotate(aa + (rand() - 0.5) * 1.2)
          ctx.beginPath()
          // A leaf: pointed at both ends
          const L = 10 + rand() * 9, Wd = 5 + rand() * 3
          ctx.moveTo(-L, 0)
          ctx.quadraticCurveTo(0, -Wd, L, 0)
          ctx.quadraticCurveTo(0, Wd, -L, 0)
          ctx.fill()
          ctx.restore()
        }
      }
    }, 71)
    const needles = draw((ctx, rand) => {
      // A spray of fir: a stem across the card with dense short needles either
      // side, shaded lighter along the top where the light falls on it
      ctx.lineCap = 'round'
      // A body of needle tufts under the strokes, shaded light on top and dark
      // beneath: strokes alone read as fine lines that shimmer in motion
      for (let k = 0; k < 1400; k++) {
        const t = rand()
        const cx = S * (0.06 + t * 0.88)
        const mid = S * (0.5 + t * t * 0.1)
        const half = S * 0.22 * (1 - t * 0.7)
        const ly = (rand() * 2 - 1) * Math.sqrt(rand())
        const g = tone(0, ly, rand)
        ctx.fillStyle = `rgb(${g * 0.84},${g},${g * 0.74})`
        ctx.beginPath()
        ctx.ellipse(cx, mid + ly * half, 7 + rand() * 8, 3 + rand() * 3, (rand() - 0.5) * 1.2, 0, Math.PI * 2)
        ctx.fill()
      }
      for (let b = 0; b < 4; b++) {
        const y0 = S * (0.32 + b * 0.12)
        const x0 = S * (0.04 + rand() * 0.1)
        for (let k = 0; k < 90; k++) {
          const t = k / 90
          const x = x0 + t * S * 0.86
          const y = y0 + t * t * S * 0.1
          const len = (1 - t * 0.65) * S * (0.07 + rand() * 0.03)
          for (const side of [-1, 1]) {
            const ang = side * (1.0 + rand() * 0.5) + 0.35
            const g = side < 0 ? 150 + rand() * 90 : 80 + rand() * 60
            ctx.strokeStyle = `rgb(${g * 0.86},${g},${g * 0.76})`
            ctx.lineWidth = 3 + rand() * 2
            ctx.beginPath()
            ctx.moveTo(x, y)
            ctx.lineTo(x + Math.cos(ang) * len * 0.45, y + Math.sin(ang) * len)
            ctx.stroke()
          }
        }
      }
    }, 83)
    cached = { leaves, needles }
    return cached
  }
})()

/** Wind, shared by every tree: the time it has been blowing and how hard.
 *  Advanced by the animation loop and set from the session's wind speed. */
export const windUniforms = { uWindTime: { value: 0 }, uWindStrength: { value: 0.008 } }

const WIND_VERTEX = /* glsl */`
  #include <begin_vertex>
  {
    #ifdef USE_INSTANCING
      vec2 seedXZ = instanceMatrix[3].xz;
    #else
      vec2 seedXZ = vec2(0.0);
    #endif
    // Unit-height tree: the higher, the more it moves, the trunk foot not at all
    float hgt = max(transformed.y, 0.0);
    float phase = dot(seedXZ, vec2(3.7, 6.1));
    float sway = sin(uWindTime * 1.1 + phase) * 0.6 + sin(uWindTime * 2.3 + phase * 1.7) * 0.4;
    transformed.x += sway * uWindStrength * hgt * hgt;
    transformed.z += cos(uWindTime * 0.9 + phase) * uWindStrength * 0.6 * hgt * hgt;
    #ifdef FLUTTER
      // Leaves flutter on their own, faster and smaller
      transformed += objectNormal * sin(uWindTime * 7.0 + phase + position.x * 60.0 + position.z * 60.0)
        * uWindStrength * 0.35 * hgt;
    #endif
  }
`

/** Keeps a leaf card as covered at a distance as it is up close. A texture's
 *  smaller mip levels average the alpha down, and the cut-off then eats the
 *  crown away into flickering holes; this lifts the alpha back up with the mip
 *  level the fragment samples. */
const ALPHA_MIP_FRAGMENT = /* glsl */`
  #include <map_fragment>
  #ifdef USE_MAP
  {
    vec2 texSize = vec2(textureSize(map, 0));
    vec2 ddx = dFdx(vMapUv * texSize), ddy = dFdy(vMapUv * texSize);
    float mip = max(0.0, 0.5 * log2(max(dot(ddx, ddx), dot(ddy, ddy))));
    diffuseColor.a *= 1.0 + mip * 0.28;
  }
  #endif
`

function addWind(shader: { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string }, flutter: boolean, alphaMip: boolean) {
  shader.uniforms.uWindTime = windUniforms.uWindTime
  shader.uniforms.uWindStrength = windUniforms.uWindStrength
  shader.vertexShader = (flutter ? '#define FLUTTER\n' : '') +
    'uniform float uWindTime;\nuniform float uWindStrength;\n' +
    shader.vertexShader.replace('#include <begin_vertex>', WIND_VERTEX)
  if (alphaMip) shader.fragmentShader = shader.fragmentShader
    .replace('#include <map_fragment>', ALPHA_MIP_FRAGMENT)
    .replace('#include <lights_fragment_end>', LEAF_LIGHT_FRAGMENT)
}

/** Light through the leaves. A leaf is thin: lit from behind it glows, which is
 *  what makes a crown against the sun read as living foliage rather than a
 *  black cut-out — and a little of the sun comes through on the shaded side of
 *  any crown, so its far half is never dead flat. Strongest looking into the
 *  sun, tinted by the leaf's own colour, dimmed where the leaf is deep in the
 *  crown (its vertex colour). */
const LEAF_LIGHT_FRAGMENT = /* glsl */`
  #include <lights_fragment_end>
  #if NUM_DIR_LIGHTS > 0
  {
    vec3 toSun = directionalLights[ 0 ].direction;
    float into = max( 0.0, dot( -geometryViewDir, toSun ) );
    float into2 = into * into;
    float through = 0.035 + 0.3 * into2 * into2;
    // Only where the sun is on the far side of the leaf
    float behind = clamp( -dot( geometryNormal, toSun ) * 0.5 + 0.5, 0.0, 1.0 );
    reflectedLight.directDiffuse += diffuseColor.rgb * vec3( 1.0, 1.05, 0.7 ) * directionalLights[ 0 ].color * through * behind;
  }
  #endif
`

/** Cut-out figures — spectators, crew — kept whole at a distance, the way the
 *  leaf cards are: without it the smaller mip levels thin a figure's alpha below
 *  the cut-off and a grandstand's crowd vanished beyond a few dozen metres,
 *  filling in only as the camera came close. Edges are smoothed by coverage. */
export function keepCutoutAtDistance<T extends THREE.MeshStandardMaterial>(material: T): T {
  material.alphaToCoverage = true
  material.onBeforeCompile = s => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', ALPHA_MIP_FRAGMENT.replace('mip * 0.28', 'mip * 0.45'))
  }
  material.customProgramCacheKey = () => 'cutout-alpha-mip'
  return material
}

/** Material for leaf cards, and the matching one its shadows are drawn with, so
 *  the shadow sways with the tree and has the leaves' holes in it */
export function foliageMaterial(map: THREE.Texture, cut: number) {
  const material = new THREE.MeshStandardMaterial({
    map, vertexColors: true, roughness: 0.85, side: THREE.DoubleSide,
    alphaTest: cut, alphaToCoverage: true,
  })
  material.onBeforeCompile = s => addWind(s, true, true)
  material.customProgramCacheKey = () => 'foliage-wind'
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: cut })
  // No flutter in the shadow pass: the depth shader has no normal to push along
  depth.onBeforeCompile = s => addWind(s, false, false)
  depth.customProgramCacheKey = () => 'foliage-wind-depth'
  return { material, depth }
}

/** Material for trunks and branches, swaying with the crown they carry */
export function woodMaterial(map: THREE.Texture) {
  const material = new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 1 })
  material.onBeforeCompile = s => addWind(s, false, false)
  material.customProgramCacheKey = () => 'wood-wind'
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  depth.onBeforeCompile = s => addWind(s, false, false)
  depth.customProgramCacheKey = () => 'wood-wind-depth'
  return { material, depth }
}

/** A soft round shadow for the foot of a tree: the shade under a crown that a
 *  shadow map this far from the car never draws */
export const groundShadeTexture = (() => {
  let cached: THREE.Texture | null = null
  return () => {
    if (cached) return cached
    const S = 128
    const cv = document.createElement('canvas')
    cv.width = cv.height = S
    const c = cv.getContext('2d')!
    const g = c.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2)
    g.addColorStop(0, 'rgba(0,0,0,0.55)')
    g.addColorStop(0.45, 'rgba(0,0,0,0.35)')
    g.addColorStop(1, 'rgba(0,0,0,0)')
    c.fillStyle = g
    c.fillRect(0, 0, S, S)
    cached = new THREE.CanvasTexture(cv)
    return cached
  }
})()

/** Bark: grey-brown streaks running up the trunk, knots here and there. Near
 *  white on average — the wood's vertex colour gives each species its shade,
 *  so a birch can be white and a beech grey with the same map. */
export const barkTexture = (() => {
  let cached: THREE.Texture | null = null
  return () => {
    if (cached) return cached
    const W = 64, H = 256
    const cv = document.createElement('canvas')
    cv.width = W; cv.height = H
    const c = cv.getContext('2d')!
    const img = c.createImageData(W, H)
    const r = rng(203)
    const streak = new Float32Array(W).map(() => r())
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const s = streak[x] * 0.6 + streak[(x + 1) % W] * 0.4
      const L = 150 + s * 90 + (r() - 0.5) * 40 - (Math.sin(y * 0.21 + streak[x] * 9) > 0.93 ? 70 : 0)
      const o = (y * W + x) * 4
      img.data[o] = img.data[o + 1] = img.data[o + 2] = Math.max(0, Math.min(255, L))
      img.data[o + 3] = 255
    }
    c.putImageData(img, 0, 0)
    cached = new THREE.CanvasTexture(cv)
    cached.colorSpace = THREE.SRGBColorSpace
    cached.wrapS = cached.wrapT = THREE.RepeatWrapping
    return cached
  }
})()

type V3 = THREE.Vector3
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z)

/** Geometry being assembled: wood as tubes, foliage as cards */
class TreeBuilder {
  wood = { pos: [] as number[], nor: [] as number[], uv: [] as number[], col: [] as number[], idx: [] as number[] }
  leaf = { pos: [] as number[], nor: [] as number[], uv: [] as number[], col: [] as number[], idx: [] as number[] }

  /** A tapering tube along a polyline, rings oriented to the path */
  tube(path: V3[], radius: (t: number) => number, sides: number, bark: (t: number, a: number) => [number, number, number]) {
    const w = this.wood
    const base = w.pos.length / 3
    let ref = v3(1, 0, 0)
    let along = 0
    path.forEach((p, k) => {
      const next = path[Math.min(k + 1, path.length - 1)], prev = path[Math.max(k - 1, 0)]
      const tan = next.clone().sub(prev).normalize()
      if (Math.abs(tan.dot(ref)) > 0.9) ref = v3(0, 0, 1)
      const n1 = ref.clone().cross(tan).normalize(), n2 = tan.clone().cross(n1).normalize()
      ref = n1
      if (k > 0) along += p.distanceTo(path[k - 1])
      const t = k / (path.length - 1), rad = radius(t)
      for (let s = 0; s <= sides; s++) {
        const a = (s / sides) * Math.PI * 2
        const dir = n1.clone().multiplyScalar(Math.cos(a)).addScaledVector(n2, Math.sin(a))
        const q = p.clone().addScaledVector(dir, rad)
        w.pos.push(q.x, q.y, q.z); w.nor.push(dir.x, dir.y, dir.z)
        w.uv.push(s / sides, along * 6)
        w.col.push(...bark(t, a))
      }
    })
    for (let k = 0; k < path.length - 1; k++) for (let s = 0; s < sides; s++) {
      const a = base + k * (sides + 1) + s, b = a + sides + 1
      w.idx.push(a, b, a + 1, a + 1, b, b + 1)
    }
  }

  /** One leaf card: centre, half size, facing, a lean for its up direction,
   *  the point its light is judged from, and how deep in the crown it sits */
  card(p: V3, size: number, facing: V3, centre: V3, shade: number) {
    const L = this.leaf
    const n = facing.clone().normalize()
    const ref = Math.abs(n.y) > 0.9 ? v3(1, 0, 0) : v3(0, 1, 0)
    const t = ref.clone().cross(n).normalize(), b = n.clone().cross(t).normalize()
    const base = L.pos.length / 3
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const q = p.clone().addScaledVector(t, su * size).addScaledVector(b, sv * size)
      L.pos.push(q.x, q.y, q.z)
      // Lit as part of the whole crown, not by the card's own face
      const nn = q.clone().sub(centre).normalize().lerp(v3(0, 1, 0), 0.2).normalize()
      L.nor.push(nn.x, nn.y, nn.z)
      L.uv.push(0.04 + (su + 1) / 2 * 0.92, 0.04 + (sv + 1) / 2 * 0.92)
      L.col.push(shade, shade, shade)
    }
    L.idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }

  geometry(part: 'wood' | 'leaf') {
    const d = this[part]
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(d.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(d.nor, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(d.uv, 2))
    g.setAttribute('color', new THREE.Float32BufferAttribute(d.col, 3))
    g.setIndex(d.idx)
    g.computeBoundingSphere()
    return g
  }
}

const randomDir = (r: () => number) => {
  const z = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - z * z)
  return v3(Math.cos(a) * s, z, Math.sin(a) * s)
}
/** A branch: from `start`, heading `dir`, bending up (or down) as it goes */
const bough = (start: V3, dir: V3, length: number, bend: number, r: () => number, segs = 4) => {
  const path = [start.clone()]
  const d = dir.clone().normalize()
  for (let k = 1; k <= segs; k++) {
    d.y += bend / segs
    d.add(randomDir(r).multiplyScalar(0.12)).normalize()
    path.push(path[k - 1].clone().addScaledVector(d, length / segs))
  }
  return path
}
const at = (path: V3[], t: number) => {
  const f = t * (path.length - 1), k = Math.min(path.length - 2, Math.floor(f))
  return path[k].clone().lerp(path[k + 1], f - k)
}

export interface TreeModel {
  /** Full detail: branches and leaf clusters */
  near: { wood: THREE.BufferGeometry; leaf: THREE.BufferGeometry }
  /** From a distance: trunk and a few large clusters */
  far: { wood: THREE.BufferGeometry; leaf: THREE.BufferGeometry }
  kind: 'broadleaf' | 'birch' | 'spruce'
}

/** A broadleaf — beech or oak: a trunk that carries on as a leader into the
 *  crown, with two tiers of limbs off it, limbs splitting into branches and
 *  leaves clustered along the outer part of each. Unit height. */
function broadleafModel(seed: number): TreeModel {
  const r = rng(seed)
  const near = new TreeBuilder(), far = new TreeBuilder()
  const bark = (t: number): [number, number, number] => [0.5 + 0.08 * t, 0.44 + 0.07 * t, 0.37 + 0.05 * t]
  const lean = v3((r() - 0.5) * 0.08, 1, (r() - 0.5) * 0.08).normalize()
  const trunk = bough(v3(), lean, 0.72, 0, r, 5)
  const trunkR = (t: number) => 0.036 * (1 - t * 0.7) + (t < 0.06 ? (0.06 - t) * 0.3 : 0)
  near.tube(trunk, trunkR, 7, bark)
  far.tube(trunk, trunkR, 5, bark)
  const clusters: V3[] = []
  const LIMBS = 9 + Math.floor(r() * 3)
  for (let l = 0; l < LIMBS; l++) {
    // Lower limbs long and spreading, upper ones short and steep
    const t = 0.34 + (l / LIMBS) * 0.62
    const a = l * 2.4 + r() * 0.6
    const tilt = 1.05 - t * 0.55 + (r() - 0.5) * 0.25
    const dir = v3(Math.cos(a) * Math.sin(tilt), Math.cos(tilt), Math.sin(a) * Math.sin(tilt))
    const len = (0.34 - t * 0.2) + r() * 0.08
    const limb = bough(at(trunk, t), dir, len, 0.22, r)
    near.tube(limb, u => 0.016 * (1 - t * 0.5) * (1 - u * 0.75), 5, bark)
    const SUB = 3 + Math.floor(r() * 2)
    for (let k = 0; k < SUB; k++) {
      const from = at(limb, 0.3 + (k / SUB) * 0.65)
      const sd = dir.clone().add(randomDir(r).multiplyScalar(0.8)).add(v3(0, 0.3, 0)).normalize()
      const sub = bough(from, sd, 0.08 + r() * 0.08, 0.08, r, 2)
      near.tube(sub, u => 0.006 * (1 - u * 0.7), 3, bark)
      clusters.push(sub[sub.length - 1], at(sub, 0.5))
    }
    clusters.push(limb[limb.length - 1], at(limb, 0.6))
  }
  clusters.push(trunk[trunk.length - 1].clone().add(v3(0, 0.05, 0)))
  const centre = clusters.reduce((acc, p) => acc.add(p), v3()).multiplyScalar(1 / clusters.length)
  const lo = Math.min(...clusters.map(p => p.y)), hi = Math.max(...clusters.map(p => p.y))
  // Darker low in the crown and deep inside it, where the outer leaves shade
  // the inner ones: the crown gets a lit skin and a shadowed heart
  const crownR = Math.max(...clusters.map(p => p.distanceTo(centre))) + 0.08
  const shadeAt = (p: V3) => (0.55 + 0.45 * Math.max(0, Math.min(1, (p.y - lo) / (hi - lo + 1e-6))))
    * (0.5 + 0.5 * Math.min(1, p.distanceTo(centre) / crownR))
  for (const c of clusters) {
    for (let k = 0; k < 6; k++) {
      const p = c.clone().addScaledVector(randomDir(r), 0.03 + r() * 0.05)
      const out = p.clone().sub(centre).normalize().add(randomDir(r).multiplyScalar(0.9))
      near.card(p, 0.065 + r() * 0.045, out, centre, shadeAt(p))
    }
  }
  // Far: fewer, bigger clusters in the same places
  for (let k = 0; k < clusters.length; k += 2) {
    const p = clusters[k]
    far.card(p, 0.13, p.clone().sub(centre).normalize().add(randomDir(r).multiplyScalar(0.6)), centre, shadeAt(p))
    far.card(p, 0.12, randomDir(r), centre, shadeAt(p) * 0.92)
  }
  return {
    near: { wood: near.geometry('wood'), leaf: near.geometry('leaf') },
    far: { wood: far.geometry('wood'), leaf: far.geometry('leaf') },
    kind: 'broadleaf',
  }
}

/** A birch: tall slim white trunk with dark marks, light upswept branches, a
 *  narrow airy crown. Unit height. */
function birchModel(seed: number): TreeModel {
  const r = rng(seed)
  const near = new TreeBuilder(), far = new TreeBuilder()
  // White bark, dark bands low down and in patches higher up
  const bark = (t: number, a: number): [number, number, number] =>
    (t < 0.1 || Math.sin(t * 70 + a * 2) > 0.8) ? [0.16, 0.15, 0.14] : [0.92, 0.9, 0.86]
  const trunk = bough(v3(), v3((r() - 0.5) * 0.1, 1, (r() - 0.5) * 0.1), 0.92, 0, r, 6)
  const trunkR = (t: number) => 0.02 * (1 - t * 0.8)
  near.tube(trunk, trunkR, 6, bark)
  far.tube(trunk, trunkR, 4, bark)
  const clusters: V3[] = []
  for (let k = 0; k < 26; k++) {
    const t = 0.3 + (k / 26) * 0.66
    const from = at(trunk, t)
    const a = r() * Math.PI * 2
    const dir = v3(Math.cos(a), 0.9 + r() * 0.5, Math.sin(a)).normalize()
    const br = bough(from, dir, (0.14 + r() * 0.12) * (1 - t * 0.45), -0.15, r, 3)
    near.tube(br, u => 0.005 * (1 - u * 0.7), 3, () => [0.28, 0.24, 0.2])
    clusters.push(br[br.length - 1], at(br, 0.55))
  }
  clusters.push(trunk[trunk.length - 1])
  const centre = v3(0, 0.68, 0)
  const shadeAt = (p: V3) => (0.6 + 0.4 * Math.max(0, Math.min(1, (p.y - 0.35) / 0.6)))
    * (0.6 + 0.4 * Math.min(1, Math.hypot(p.x - centre.x, p.z - centre.z) / 0.25))
  for (const c of clusters) for (let k = 0; k < 5; k++) {
    const p = c.clone().addScaledVector(randomDir(r), 0.025 + r() * 0.045)
    near.card(p, 0.05 + r() * 0.035, randomDir(r).add(v3(0, -0.3, 0)), centre, shadeAt(p))
  }
  for (let k = 0; k < clusters.length; k += 3) far.card(clusters[k], 0.08, randomDir(r), centre, shadeAt(clusters[k]))
  return {
    near: { wood: near.geometry('wood'), leaf: near.geometry('leaf') },
    far: { wood: far.geometry('wood'), leaf: far.geometry('leaf') },
    kind: 'birch',
  }
}

/** A spruce: one straight trunk to the tip, whorls of branches that droop and
 *  shorten upwards, needle sprays laid along each branch. Unit height. */
function spruceModel(seed: number): TreeModel {
  const r = rng(seed)
  const near = new TreeBuilder(), far = new TreeBuilder()
  const bark = (): [number, number, number] => [0.42, 0.33, 0.25]
  const trunk = [v3(), v3(0, 0.5, 0), v3(0, 1.0, 0)]
  const trunkR = (t: number) => 0.028 * (1 - t * 0.92)
  near.tube(trunk, trunkR, 6, bark)
  far.tube(trunk, trunkR, 4, bark)
  const WHORLS = 18
  for (let w = 0; w < WHORLS; w++) {
    const t = w / (WHORLS - 1)
    const y = 0.12 + t * 0.84
    const reach = 0.25 * Math.pow(1 - t, 0.85) + 0.025
    const count = Math.max(5, Math.round(8 - t * 3))
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + w * 0.7 + r() * 0.4
      const out = v3(Math.cos(a), -0.12 - r() * 0.15, Math.sin(a)).normalize()
      const br = bough(v3(0, y, 0), out, reach, -0.12, r, 3)
      if (reach > 0.06) near.tube(br, u => 0.004 * (1 - u * 0.7), 3, bark)
      // Sprays along the branch, lying on it and hanging a little
      const axis = v3(0, y, 0)
      const SPRAYS = Math.max(2, Math.round(reach * 16))
      for (let s = 0; s < SPRAYS; s++) {
        const u = 0.25 + (s / SPRAYS) * 0.8
        const p = at(br, Math.min(1, u)).add(v3(0, -0.01, 0))
        const facing = v3(0, 1, 0).add(out.clone().multiplyScalar(0.45)).add(randomDir(r).multiplyScalar(0.25))
        // Brighter up the tree and out along each branch, dark by the trunk
        const shade = (0.72 + 0.28 * t) * (0.55 + 0.45 * Math.min(1, u))
        near.card(p, reach * 0.36 + 0.025, facing, axis.clone().setY(y + 0.1), shade)
      }
      if (k % 2 === 0) {
        const p = at(br, 0.6)
        far.card(p, reach * 0.55 + 0.03, v3(0, 1, 0).add(out.clone().multiplyScalar(0.6)), v3(0, y + 0.1, 0), 0.55 + 0.45 * t)
      }
    }
  }
  return {
    near: { wood: near.geometry('wood'), leaf: near.geometry('leaf') },
    far: { wood: far.geometry('wood'), leaf: far.geometry('leaf') },
    kind: 'spruce',
  }
}

/** The tree models, a few variants of each species, each at two levels of detail */
export function treeModels(): TreeModel[] {
  return [
    broadleafModel(3), broadleafModel(11), broadleafModel(29),
    birchModel(5), birchModel(17),
    spruceModel(7), spruceModel(23),
  ]
}

/** A bush: leaf clusters heaped low, no wood showing. Unit height. */
export function bushGeometry() {
  const r = rng(41)
  const b = new TreeBuilder()
  const centre = v3(0, 0.35, 0)
  for (let k = 0; k < 14; k++) {
    const c = v3((r() - 0.5) * 0.7, 0.2 + r() * 0.45, (r() - 0.5) * 0.7)
    for (let j = 0; j < 5; j++) {
      const p = c.clone().addScaledVector(randomDir(r), 0.08 + r() * 0.1)
      b.card(p, 0.18 + r() * 0.1, p.clone().sub(centre).add(randomDir(r).multiplyScalar(0.7)), centre, 0.55 + 0.45 * Math.min(1, p.y / 0.8))
    }
  }
  return b.geometry('leaf')
}

// ── Clouds ───────────────────────────────────────────────────────────────────

/** Soft cumulus, drawn as billboards: a heap of blurred puffs with a flat base,
 *  lit from above and grey underneath. A few variants, so no two look alike. */
export const cloudTextures = (() => {
  let cached: THREE.Texture[] | null = null
  return () => {
    if (cached) return cached
    cached = [5, 13, 31, 47].map(seed => {
      const r = rng(seed)
      const W = 512, H = 256
      const cv = document.createElement('canvas')
      cv.width = W; cv.height = H
      const ctx = cv.getContext('2d')!
      const baseY = H * 0.78
      const puff = (x: number, y: number, rad: number, alpha: number) => {
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad)
        g.addColorStop(0, `rgba(255,255,255,${alpha})`)
        g.addColorStop(0.55, `rgba(255,255,255,${alpha * 0.6})`)
        g.addColorStop(1, 'rgba(255,255,255,0)')
        ctx.fillStyle = g
        ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill()
      }
      // Big towers along the middle, smaller puffs round the edge, wisps last
      for (let k = 0; k < 14; k++) {
        const x = W * (0.2 + r() * 0.6)
        const rad = H * (0.16 + r() * 0.18) * (1 - Math.abs(x / W - 0.5) * 1.2)
        puff(x, baseY - rad * (0.5 + r() * 0.6), rad, 0.55)
      }
      for (let k = 0; k < 40; k++) {
        const x = W * (0.1 + r() * 0.8)
        const rad = H * (0.05 + r() * 0.08)
        puff(x, baseY - rad * r() * 2.2, rad, 0.35)
      }
      // A flat base: clouds sit on a level where the air condenses
      ctx.globalCompositeOperation = 'destination-out'
      const cut = ctx.createLinearGradient(0, baseY - 6, 0, baseY + 14)
      cut.addColorStop(0, 'rgba(0,0,0,0)')
      cut.addColorStop(1, 'rgba(0,0,0,1)')
      ctx.fillStyle = cut
      ctx.fillRect(0, baseY - 6, W, H)
      // Light from above: white tops, grey bellies
      ctx.globalCompositeOperation = 'source-atop'
      const light = ctx.createLinearGradient(0, H * 0.15, 0, baseY)
      light.addColorStop(0, 'rgb(255,255,255)')
      light.addColorStop(0.6, 'rgb(232,236,242)')
      light.addColorStop(1, 'rgb(168,176,190)')
      ctx.fillStyle = light
      ctx.fillRect(0, 0, W, H)
      const t = new THREE.CanvasTexture(cv)
      t.colorSpace = THREE.SRGBColorSpace
      return t
    })
    return cached
  }
})()

// ── Particles ────────────────────────────────────────────────────────────────

/** Tyre smoke: a soft, uneven wisp that fades to nothing at its edge, so a heap
 *  of them reads as one cloud rather than a stack of cards. Several variants,
 *  each puff turned at its own angle. */
export const smokeTextures = (() => {
  let cached: THREE.Texture[] | null = null
  return () => {
    if (cached) return cached
    cached = [3, 19, 43].map(seed => {
      const S = 128
      const rand = rng(seed)
      const noise = fractal(rand, 4, 4)
      const cv = document.createElement('canvas')
      cv.width = cv.height = S
      const ctx = cv.getContext('2d')!
      const img = ctx.createImageData(S, S)
      for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
          const dx = (x + 0.5) / S - 0.5, dy = (y + 0.5) / S - 0.5
          const r = Math.hypot(dx, dy) * 2
          // Billows: the noise eats into the falloff, most of all near the rim
          const n = noise(x / S, y / S)
          const a = Math.max(0, 1 - r * (0.75 + (1 - n) * 0.7))
          const o = (y * S + x) * 4
          const shade = 225 + n * 30
          img.data[o] = img.data[o + 1] = img.data[o + 2] = shade
          img.data[o + 3] = Math.pow(a, 1.6) * 255
        }
      }
      ctx.putImageData(img, 0, 0)
      const t = new THREE.CanvasTexture(cv)
      t.colorSpace = THREE.SRGBColorSpace
      return t
    })
    return cached
  }
})()

/** A spark's glow: a white-hot centre falling off into orange */
export const sparkTexture = (() => {
  let cached: THREE.Texture | null = null
  return () => {
    if (cached) return cached
    const S = 64
    const cv = document.createElement('canvas')
    cv.width = cv.height = S
    const ctx = cv.getContext('2d')!
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2)
    g.addColorStop(0, 'rgba(255,255,240,1)')
    g.addColorStop(0.15, 'rgba(255,225,150,0.95)')
    g.addColorStop(0.4, 'rgba(255,140,40,0.45)')
    g.addColorStop(1, 'rgba(255,80,0,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, S, S)
    cached = new THREE.CanvasTexture(cv)
    cached.colorSpace = THREE.SRGBColorSpace
    return cached
  }
})()

// ── Barriers ─────────────────────────────────────────────────────────────────

/** Catch fence wire and a steel guardrail. The wire is a diamond mesh on
 *  transparency — up close it reads as fence, at a distance its mipmaps fade it
 *  to the faint haze a real one becomes. The rail is grey ridges: the shading of
 *  a W-profile, which is what tells a guardrail from a painted plank. */
export const barrierTextures = (() => {
  let cached: { wire: THREE.Texture; rail: THREE.Texture } | null = null
  return (anisotropy = 8) => {
    if (cached) return cached
    const wireCv = document.createElement('canvas')
    wireCv.width = wireCv.height = 128
    {
      const ctx = wireCv.getContext('2d')!
      // A faint fill between the wires: averaged down with distance the fence
      // stays a light grey screen instead of vanishing
      ctx.fillStyle = 'rgba(200,205,210,0.05)'
      ctx.fillRect(0, 0, 128, 128)
      ctx.strokeStyle = 'rgba(214,218,222,0.85)'
      ctx.lineWidth = 1.8
      // Spacing divides the tile, so the diagonals meet themselves across the seam
      for (let k = -8; k <= 16; k++) {
        ctx.beginPath(); ctx.moveTo(k * 16, 0); ctx.lineTo(k * 16 + 128, 128); ctx.stroke()
        ctx.beginPath(); ctx.moveTo(k * 16, 128); ctx.lineTo(k * 16 + 128, 0); ctx.stroke()
      }
    }
    const railCv = document.createElement('canvas')
    railCv.width = 256; railCv.height = 64
    {
      const ctx = railCv.getContext('2d')!
      const img = ctx.createImageData(256, 64)
      const rand = rng(97)
      const dirt = fractal(rand, 8, 3)
      for (let y = 0; y < 64; y++) {
        // Two ridges and a valley across the height of the beam
        const ridge = 0.72 + 0.28 * Math.cos((y / 64) * Math.PI * 4)
        for (let x = 0; x < 256; x++) {
          const grime = (dirt(x / 256, y / 64) - 0.5) * 0.16
          // A bolt every metre and a quarter of tile, where the beams overlap
          const bolt = (x % 128 > 120 && Math.abs(y - 32) < 5) ? -0.35 : 0
          const L = Math.max(0, Math.min(1, ridge + grime + bolt)) * 255
          const o = (y * 256 + x) * 4
          img.data[o] = img.data[o + 1] = L; img.data[o + 2] = Math.min(255, L * 1.02); img.data[o + 3] = 255
        }
      }
      ctx.putImageData(img, 0, 0)
    }
    const make = (cv: HTMLCanvasElement) => {
      const t = new THREE.CanvasTexture(cv)
      t.wrapS = t.wrapT = THREE.RepeatWrapping
      t.colorSpace = THREE.SRGBColorSpace
      t.anisotropy = anisotropy
      return t
    }
    cached = { wire: make(wireCv), rail: make(railCv) }
    return cached
  }
})()

// ── Forest edge ──────────────────────────────────────────────────────────────

/** A strip of treeline, drawn: overlapping rounded crowns and pointed firs of
 *  different heights, dark at the foot and catching light along the top. Stood
 *  far out beside the circuit and softened by the haze, it reads as woodland
 *  going on beyond the trees that are actually modelled. Tiles along its length. */
export const forestEdgeTexture = (() => {
  let cached: THREE.Texture | null = null
  return () => {
    if (cached) return cached
    const W = 1024, H = 256
    const cv = document.createElement('canvas')
    cv.width = W; cv.height = H
    const c = cv.getContext('2d')!
    const r = rng(151)
    // Back row darker and taller, front row lighter and lower; drawn three
    // times across so the ends of the tile match up
    for (const row of [0, 1]) {
      for (let k = 0; k < 70; k++) {
        const x = r() * W
        const conifer = r() < 0.4
        const h = H * (row === 0 ? 0.62 + r() * 0.33 : 0.45 + r() * 0.3)
        const w = conifer ? h * (0.28 + r() * 0.12) : h * (0.5 + r() * 0.3)
        const g = row === 0 ? 38 + r() * 20 : 52 + r() * 26
        const fill = c.createLinearGradient(0, H - h, 0, H)
        fill.addColorStop(0, `rgb(${g * 0.8 + 18},${g + 30},${g * 0.6 + 10})`)
        fill.addColorStop(1, `rgb(${g * 0.45},${g * 0.7},${g * 0.4})`)
        c.fillStyle = fill
        for (const dx of [-W, 0, W]) {
          c.beginPath()
          if (conifer) {
            c.moveTo(x + dx, H - h)
            c.lineTo(x + dx + w / 2, H); c.lineTo(x + dx - w / 2, H)
          } else {
            c.ellipse(x + dx, H - h + w * 0.45, w / 2, w * 0.5, 0, 0, Math.PI * 2)
            c.rect(x + dx - w * 0.35, H - h + w * 0.45, w * 0.7, h)
          }
          c.fill()
        }
      }
    }
    // Solid at the foot, so no light shows under the trees
    c.fillStyle = 'rgb(22,34,18)'
    c.fillRect(0, H * 0.78, W, H * 0.22)
    cached = new THREE.CanvasTexture(cv)
    cached.colorSpace = THREE.SRGBColorSpace
    cached.wrapS = THREE.RepeatWrapping
    return cached
  }
})()

/** A soft round glow, white, for lamps: tinted by whatever uses it */
export const glowTexture = (() => {
  let cached: THREE.Texture | null = null
  return () => {
    if (cached) return cached
    const S = 64
    const cv = document.createElement('canvas')
    cv.width = cv.height = S
    const c = cv.getContext('2d')!
    const g = c.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2)
    g.addColorStop(0, 'rgba(255,255,255,1)')
    g.addColorStop(0.2, 'rgba(255,255,255,0.75)')
    g.addColorStop(0.5, 'rgba(255,255,255,0.2)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    c.fillStyle = g
    c.fillRect(0, 0, S, S)
    cached = new THREE.CanvasTexture(cv)
    cached.colorSpace = THREE.SRGBColorSpace
    return cached
  }
})()
