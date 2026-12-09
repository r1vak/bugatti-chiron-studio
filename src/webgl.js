// WebGL2 Zero-3D Bugatti Chiron PBR Relighting & Multi-Layer Exploded Compositor

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

// 14 textures (well within WebGL2 minimum of 16)
uniform sampler2D uPaintCurr;
uniform sampler2D uPaintPrev;
uniform sampler2D uWheelTex;
uniform sampler2D uAeroTex;
uniform sampler2D uXrayTex;
uniform sampler2D uBgTex;
uniform sampler2D uNormalTex;
uniform sampler2D uAeroNormalTex;
uniform sampler2D uXrayNormalTex;
uniform sampler2D uDepthTex;
uniform sampler2D uRoughnessTex;
uniform sampler2D uMasksA;      // R=car, G=wheel, B=aero, A=emissive
uniform sampler2D uMasksB;      // R=carTrack, G=xray, B=wingAbove
uniform sampler2D uTypeTex;     // Monumental occluded CHIRON typography

uniform vec2  uResolution;      // Canvas pixel dimensions
uniform vec2  uTexAspect;       // Source image aspect (1344/756 = 1.7778)
uniform vec2  uLightPos;        // Normalized [0..1] light position in stage space
uniform vec2  uTilt;            // Interactive 2.5D orbit tilt [-1..1]
uniform float uTime;

uniform float uPaintMix;        // Crossfade 0->1 from uPaintPrev to uPaintCurr
uniform float uWheelActive;     // 0 = base paint wheels, 1 = swapped uWheelTex
uniform float uAeroMix;         // 0 = GT retracted + chrome, 1 = Track wing + titanium exhaust
uniform float uXrayAmount;      // 0..1 W16 cutaway reveal (wipe or lens intensity)
uniform float uXrayLensMode;    // 0 = horizontal sweep wipe, 1 = circular cursor lens
uniform vec2  uLensPos;         // Normalized lens center in image UV
uniform float uExplode;         // 0..1 physical 2.5D/3D layer separation
uniform int   uLightPreset;     // 0=Softbox, 1=Neon, 2=Tunnel, 3=Sunset
uniform int   uViewPass;        // 0=Studio, 1=Normal, 2=Depth, 3=Roughness, 4=Layers
uniform float uSplitActive;     // 0 or 1
uniform float uSplitX;          // [0..1] screen X divider
uniform int   uSplitPass;       // Which NB3 map shows on left half (1=Normal, 2=Depth, 4=Layers)

// Map canvas vUv to source 16:9 image UV with hero framing in both 16:9 and 4:5 / portrait modes
vec2 canvasToImageUv(vec2 uv) {
  float canvasAspect = uResolution.x / max(uResolution.y, 1.0);
  float imgAspect = uTexAspect.x;
  vec2 centered = uv - 0.5;
  if (canvasAspect >= imgAspect) {
    // Wider than 16:9 -> fit width cleanly with gentle vertical cover
    float scale = imgAspect / canvasAspect;
    centered.y *= scale;
  } else {
    // 4:5 or portrait -> fit the FULL Bugatti Chiron nose-to-tail horizontally (x in [0.06..0.94])
    // while extending the dark architectural studio cyclorama cleanly above and below!
    float horizFit = 0.88;
    centered.x *= horizFit;
    centered.y = (centered.y - 0.03) * (horizFit * imgAspect / canvasAspect);
  }
  return centered + 0.5;
}

// Seamless studio cyclorama extension for 4:5 and mobile portrait frames (zero clamp streaks or seam!)
vec3 sampleExtendedStudio(vec2 uv, vec3 inBoundsColor) {
  float topBlend = smoothstep(-0.02, 0.08, uv.y);
  float botBlend = smoothstep(1.02, 0.92, uv.y);
  float edgeMask = topBlend * botBlend;
  if (edgeMask > 0.999 && uv.x >= 0.0 && uv.x <= 1.0) {
    return inBoundsColor;
  }

  // Mirror cleanly into the actual concrete wall (top) or matte concrete floor (bottom)
  // and gently soften with a wide 5-tap blur so texture grain flows naturally with zero vertical streaks!
  float extY = (uv.y < 0.0)
    ? clamp(-uv.y * 0.55, 0.015, 0.28)
    : (uv.y > 1.0 ? clamp(1.0 - (uv.y - 1.0) * 0.65, 0.72, 0.985) : uv.y);
  float cx = clamp(uv.x, 0.02, 0.98);

  vec3 extCol = (
    texture(uBgTex, vec2(cx, extY)).rgb * 0.32 +
    texture(uBgTex, vec2(clamp(cx - 0.035, 0.01, 0.99), extY)).rgb * 0.17 +
    texture(uBgTex, vec2(clamp(cx + 0.035, 0.01, 0.99), extY)).rgb * 0.17 +
    texture(uBgTex, vec2(cx, clamp(extY + 0.025, 0.01, 0.99))).rgb * 0.17 +
    texture(uBgTex, vec2(cx, clamp(extY - 0.025, 0.01, 0.99))).rgb * 0.17
  );

  // Subtle architectural fade deeper into ceiling darkness above and foreground concrete below
  float outDist = max(max(-uv.y, uv.y - 1.0), 0.0);
  float shade = (uv.y < 0.0)
    ? mix(1.0, 0.36, clamp(outDist * 1.15, 0.0, 1.0))
    : mix(1.0, 0.45, clamp(outDist * 1.10, 0.0, 1.0));
  extCol *= shade;

  return mix(extCol, inBoundsColor, edgeMask);
}

// Reconstruct world-space normal from NB3 XYZ-to-RGB map
vec3 decodeNormal(vec3 rgb) {
  vec3 n = rgb * 2.0 - 1.0;
  // Ensure Z faces forward toward camera
  n.z = max(n.z, 0.08);
  return normalize(n);
}

// Compute subtle 2.5D depth parallax UV offset for a continuous scene
vec2 depthParallaxUv(vec2 uv, float depthVal) {
  float d = depthVal - 0.52;
  vec2 offset = uTilt * vec2(0.024, 0.015) * d;
  return clamp(uv - offset, vec2(0.002), vec2(0.998));
}

// Compute layer-specific perspective projection UV for Exploded View
vec2 layerUv(vec2 uv, float zPlane, out float insideFrame, out float borderGlow) {
  // Architectural perspective scale + crisp diagonal 3D stack fan-out as explode increases
  float e = uExplode;
  float perspScale = 1.0 - zPlane * 0.15 * e;
  vec2 pan = vec2(zPlane * 0.135, -zPlane * 0.068) * e;
  vec2 tiltShift = uTilt * vec2(0.048, 0.028) * (zPlane * (0.45 + 0.95 * e));
  // Subtle keystone shear when exploded to emphasize 3D layered planes
  vec2 c = uv - 0.5 - pan - tiltShift;
  c.y += c.x * (0.042 * e);
  c *= perspScale;
  vec2 outUv = c + 0.5;

  // Frame bounds check (so exploded layer planes show sleek hairline architectural borders!)
  vec2 edgeDist = min(outUv, 1.0 - outUv);
  float minEdge = min(edgeDist.x * uTexAspect.x, edgeDist.y);
  insideFrame = step(0.0, edgeDist.x) * step(0.0, edgeDist.y);
  float frameLine = smoothstep(0.0036, 0.0008, abs(minEdge)) * insideFrame;
  borderGlow = frameLine * smoothstep(0.05, 0.25, e);
  return outUv;
}

// GGX Microfacet Specular distribution
float ggxD(float NoH, float rough) {
  float a = max(rough * rough, 0.012);
  float a2 = a * a;
  float d = (NoH * NoH) * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 1e-5);
}

// Short tight micro-shadow ray-march restricted to local surface creases (zero wall haloing!)
float computeDepthShadow(vec2 uv, float surfaceDepth, float carMask, vec3 lightPos3) {
  // Never project stepped car-silhouette halos onto the distant cyclorama wall
  if (carMask < 0.35 && surfaceDepth < 0.38) return 1.0;
  vec2 dir = lightPos3.xy - uv;
  float dist = length(dir);
  if (dist < 0.01) return 1.0;
  vec2 stepUv = (dir / max(dist, 0.35)) * 0.0036;
  float occ = 0.0;
  for (int i = 1; i <= 5; i++) {
    float fi = float(i) / 5.0;
    vec2 sampleUv = clamp(uv + stepUv * float(i), vec2(0.002), vec2(0.998));
    float dSample = texture(uDepthTex, sampleUv).r;
    float rayZ = mix(surfaceDepth, lightPos3.z, fi * 0.25);
    float diff = dSample - rayZ;
    if (diff > 0.025 && diff < 0.14) {
      occ += smoothstep(0.025, 0.065, diff) * (1.0 - fi * 0.5);
    }
  }
  return clamp(1.0 - occ * 0.16 * carMask, 0.58, 1.0);
}

// Automotive PBR + Dual-Lobe Clearcoat Relighting
vec3 relightSurface(
  vec3 albedo,
  vec3 N,
  float depth,
  float rough,
  float carMask,
  float emissive,
  vec2 uv,
  vec2 lightUv
) {
  // Position in right-handed 3D studio coordinates (+X right, +Y up, +Z toward camera)
  vec3 P = vec3((uv.x - 0.5) * uTexAspect.x, -(uv.y - 0.5), depth * 0.85);
  vec3 V = normalize(vec3(0.0, 0.04, 2.3) - P);

  // Neutralize baked neutral studio shading slightly so relighting has wide dynamic range
  vec3 baseColor = albedo;

  // Primary movable studio light position in 3D space
  float lightZ = (uLightPreset == 2) ? 0.92 : 1.15;
  vec3 L1pos = vec3((lightUv.x - 0.5) * uTexAspect.x, -(lightUv.y - 0.5), lightZ);
  vec3 L1vec = L1pos - P;
  float L1dist = length(L1vec);
  vec3 L1 = L1vec / max(L1dist, 0.001);

  float NoV = max(dot(N, V), 0.001);
  float fresnel = pow(1.0 - NoV, 4.2);

  // Clearcoat strength: strongest on glossy painted/carbon car bodywork
  float isGlossyCar = carMask * smoothstep(0.55, 0.14, rough);

  // Depth shadow from key light
  float shadow = computeDepthShadow(uv, depth, carMask, vec3(lightUv, 1.05));

  vec3 col = vec3(0.0);

  if (uLightPreset == 0) {
    // 0: ATELIER SOFTBOX — crisp overhead Molsheim studio strip light + cool fill
    float atten = 1.0 / (1.0 + 0.55 * L1dist * L1dist);
    float NoL = max(dot(N, L1), 0.0);
    vec3 H = normalize(L1 + V);
    float NoH = max(dot(N, H), 0.0);

    // Subtle softbox strip reflection (anisotropic highlight along horizontal bar)
    float specBase = ggxD(NoH, clamp(rough, 0.12, 0.95)) * 0.18;
    float specCoat = ggxD(NoH, 0.095) * 0.42 * isGlossyCar;

    // Gentle opposing studio bounce rim
    vec3 L2 = normalize(vec3(-0.75, 0.55, 0.45));
    float NoL2 = max(dot(N, L2), 0.0);
    vec3 H2 = normalize(L2 + V);
    float rimSpec = ggxD(max(dot(N, H2), 0.0), 0.18) * 0.12 * isGlossyCar;

    vec3 ambient = baseColor * mix(0.56, 0.46, carMask);
    vec3 keyDiff = baseColor * vec3(1.0, 0.99, 0.97) * NoL * atten * 0.95 * shadow;
    vec3 fillDiff = baseColor * vec3(0.76, 0.84, 0.96) * NoL2 * 0.24;
    vec3 spec = vec3(1.0, 0.99, 0.98) * (specBase + specCoat) * atten * (0.45 + 0.55 * shadow);
    spec += vec3(0.78, 0.88, 1.0) * (rimSpec + fresnel * 0.24 * isGlossyCar);

    col = ambient + keyDiff + fillDiff + spec;
    // Subtle crimson LED tail light bloom
    col += vec3(1.4, 0.12, 0.08) * emissive * 0.65;

  } else if (uLightPreset == 1) {
    // 1: TOKYO NEON — moody dark concrete + electric cyan movable key + crimson counter-rim
    float atten1 = 1.0 / (1.0 + 0.95 * L1dist * L1dist);
    float NoL1 = max(dot(N, L1), 0.0);
    vec3 H1 = normalize(L1 + V);
    float spec1 = (ggxD(max(dot(N, H1), 0.0), max(rough, 0.14)) * 0.22 + ggxD(max(dot(N, H1), 0.0), 0.085) * 0.55 * isGlossyCar);

    // Opposite crimson/magenta neon bank on left rear
    vec3 L2pos = vec3(-0.78, 0.12, 0.72);
    vec3 L2vec = L2pos - P;
    float L2dist = length(L2vec);
    vec3 L2 = L2vec / max(L2dist, 0.001);
    float atten2 = 1.0 / (1.0 + 0.85 * L2dist * L2dist);
    float NoL2 = max(dot(N, L2), 0.0);
    vec3 H2 = normalize(L2 + V);
    float spec2 = (ggxD(max(dot(N, H2), 0.0), max(rough, 0.16)) * 0.2 + ggxD(max(dot(N, H2), 0.0), 0.09) * 0.5 * isGlossyCar);

    vec3 cyanCol = vec3(0.08, 0.84, 1.0);
    vec3 crimCol = vec3(1.0, 0.12, 0.34);

    vec3 ambient = baseColor * vec3(0.16, 0.18, 0.24);
    col = ambient;
    col += baseColor * cyanCol * NoL1 * atten1 * 1.45 * shadow;
    col += cyanCol * spec1 * atten1 * 0.95;
    col += baseColor * crimCol * NoL2 * atten2 * 1.35;
    col += crimCol * spec2 * atten2 * 0.85;
    col += mix(crimCol, cyanCol, clamp(uv.x, 0.0, 1.0)) * fresnel * 0.42 * isGlossyCar;

    // Intense red LED light bar + soft red bounce onto nearby rear diffuser & concrete floor!
    float ledDist = length((uv - vec2(0.24, 0.555)) * vec2(1.4, 2.2));
    float ledBounce = exp(-ledDist * 4.4) * (0.35 + 0.65 * max(dot(N, normalize(vec3(-0.2, 0.3, 0.7))), 0.0));
    col += vec3(1.0, 0.09, 0.12) * ledBounce * 0.48;
    col += vec3(2.4, 0.18, 0.16) * emissive * 1.15;

  } else if (uLightPreset == 2) {
    // 2: DARK TUNNEL — pitch-dark architectural vault with tight overhead spotlight beam
    float beamRadius = length((uv - lightUv) * vec2(uTexAspect.x, 1.0));
    float spotCone = exp(-beamRadius * beamRadius * 2.8);
    float atten = (0.32 + 1.65 * spotCone) / (1.0 + 0.65 * L1dist * L1dist);
    float NoL = max(dot(N, L1), 0.0);
    vec3 H = normalize(L1 + V);
    float NoH = max(dot(N, H), 0.0);
    float specBase = ggxD(NoH, max(rough, 0.14)) * 0.26;
    float specCoat = ggxD(NoH, 0.075) * 0.72 * isGlossyCar;

    vec3 ambient = baseColor * 0.085;
    col = ambient;
    col += baseColor * vec3(0.95, 0.97, 1.0) * NoL * atten * 1.25 * shadow;
    col += vec3(0.98, 0.99, 1.0) * (specBase + specCoat) * atten * 0.95;
    col += vec3(0.55, 0.72, 0.95) * fresnel * (0.14 + 0.36 * spotCone) * isGlossyCar;

    // Vivid glowing red LED tail light bar & red bounce light on floor/diffuser
    float ledDist = length((uv - vec2(0.24, 0.555)) * vec2(1.3, 2.1));
    float ledBounce = exp(-ledDist * 3.8);
    col += vec3(1.0, 0.08, 0.08) * ledBounce * (0.38 * (1.0 - carMask * 0.45) + 0.25 * carMask);
    col += vec3(2.8, 0.20, 0.16) * emissive * 1.35;

  } else {
    // 3: GOLDEN HOUR — warm low Molsheim amber key + cool twilight sky overhead fill
    float atten = 1.0 / (1.0 + 0.62 * L1dist * L1dist);
    float NoL = max(dot(N, L1), 0.0);
    vec3 H = normalize(L1 + V);
    float NoH = max(dot(N, H), 0.0);
    float specBase = ggxD(NoH, max(rough, 0.14)) * 0.22;
    float specCoat = ggxD(NoH, 0.085) * 0.58 * isGlossyCar;

    vec3 skyDir = normalize(vec3(-0.2, 0.92, 0.32));
    float NoSky = max(dot(N, skyDir), 0.0);

    vec3 warmCol = vec3(1.0, 0.64, 0.34);
    vec3 skyCol = vec3(0.36, 0.52, 0.82);

    col = baseColor * vec3(0.24, 0.26, 0.34);
    col += baseColor * warmCol * NoL * atten * 1.55 * shadow;
    col += baseColor * skyCol * NoSky * 0.48;
    col += warmCol * (specBase + specCoat) * atten * 0.95;
    col += mix(skyCol, warmCol, 0.65) * fresnel * 0.38 * isGlossyCar;
    col += vec3(1.8, 0.14, 0.10) * emissive * 0.85;
  }

  // Gentle ACES filmic tone curve to protect bright clearcoat highlights from harsh clipping
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  return clamp(col, 0.0, 1.0);
}

// Evaluate the composite Bugatti Chiron material (Paint + Wheels + Aero + W16 X-Ray) at a given image UV
void sampleChironComposite(
  vec2 uv,
  out vec3 albedo,
  out vec3 normal,
  out float depth,
  out float rough,
  out vec4 masksA,
  out vec3 masksB,
  out float xrayReveal,
  out float scanEdge
) {
  masksA = texture(uMasksA, uv); // car, wheel, aero, emissive
  masksB = texture(uMasksB, uv).rgb; // carTrack, xray, wingAbove
  depth  = texture(uDepthTex, uv).r;
  rough  = texture(uRoughnessTex, uv).r;

  // 1) Base Paint (smooth crossfade)
  vec3 paintCurr = texture(uPaintCurr, uv).rgb;
  vec3 paintPrev = texture(uPaintPrev, uv).rgb;
  albedo = mix(paintPrev, paintCurr, uPaintMix);

  // 2) Swappable Wheels
  if (uWheelActive > 0.001) {
    vec3 wheelCol = texture(uWheelTex, uv).rgb;
    albedo = mix(albedo, wheelCol, masksA.g * uWheelActive);
  }

  // 3) Swappable Track Aero & Burnt-Titanium Exhaust
  vec3 baseNormal = decodeNormal(texture(uNormalTex, uv).rgb);
  normal = baseNormal;
  if (uAeroMix > 0.001) {
    vec3 aeroCol = texture(uAeroTex, uv).rgb;
    vec3 aeroNorm = decodeNormal(texture(uAeroNormalTex, uv).rgb);
    float aMask = masksA.b * uAeroMix;
    albedo = mix(albedo, aeroCol, aMask);
    normal = normalize(mix(normal, aeroNorm, aMask));
    // Give the deployed rear wing a crisp raised depth & glossy carbon roughness
    float wingAbove = masksB.b * uAeroMix;
    depth = mix(depth, 0.72, wingAbove);
    rough = mix(rough, 0.24, wingAbove);
  }

  // 4) W16 Mechanical Cutaway X-Ray (either horizontal wipe OR circular cursor lens)
  xrayReveal = 0.0;
  scanEdge = 0.0;
  if (uXrayAmount > 0.001) {
    float maskGate = 0.0;
    if (uXrayLensMode > 0.5) {
      vec2 lensImgUv = canvasToImageUv(uLensPos);
      vec2 delta = (uv - lensImgUv) * vec2(uTexAspect.x, 1.0);
      float r = length(delta);
      float radius = 0.24 * uXrayAmount;
      maskGate = 1.0 - smoothstep(radius - 0.014, radius + 0.006, r);
      scanEdge = smoothstep(0.006, 0.0, abs(r - radius)) * smoothstep(0.05, 0.2, uXrayAmount);
    } else {
      // Smooth horizontal engineering wipe sweeping from rear-left across engine bay
      float edgeX = mix(0.14, 0.62, uXrayAmount);
      maskGate = 1.0 - smoothstep(edgeX - 0.022, edgeX + 0.008, uv.x);
      scanEdge = smoothstep(0.0045, 0.0, abs(uv.x - edgeX)) * masksB.g * smoothstep(0.02, 0.12, uXrayAmount) * smoothstep(0.99, 0.9, uXrayAmount);
    }
    xrayReveal = masksB.g * maskGate;
    vec3 xrayCol = texture(uXrayTex, uv).rgb;
    vec3 xrayNorm = decodeNormal(texture(uXrayNormalTex, uv).rgb);
    albedo = mix(albedo, xrayCol, xrayReveal);
    normal = normalize(mix(normal, xrayNorm, xrayReveal));
    rough = mix(rough, 0.26, xrayReveal * 0.75);
  }
}

// Render NB3 Technical Perception Pass visualization
vec3 renderPerceptionPass(int passId, vec3 normal, float depth, float rough, vec4 masksA, vec3 masksB, float xrayReveal, float activeCarMask) {
  if (passId == 1) {
    // Camera-Space Normal Map (XYZ -> RGB)
    return normal * 0.5 + 0.5;
  } else if (passId == 2) {
    // Smooth Metric Depth Buffer with refined architectural contrast
    float d = pow(clamp(depth, 0.0, 1.0), 0.92);
    return vec3(d);
  } else if (passId == 3) {
    // PBR Roughness Map
    return vec3(rough);
  } else {
    // 4: NB3 Semantic Layer Breakdown (clean architectural color coding)
    vec3 cBg     = vec3(0.09, 0.10, 0.13);
    vec3 cBody   = vec3(0.16, 0.44, 0.88);
    vec3 cWheels = vec3(0.95, 0.62, 0.18);
    vec3 cAero   = vec3(0.12, 0.78, 0.62);
    vec3 cXray   = vec3(0.68, 0.42, 0.96);
    vec3 cLed    = vec3(1.00, 0.22, 0.26);

    vec3 outC = mix(cBg, cBody, activeCarMask);
    outC = mix(outC, cXray, masksB.g * (0.42 + 0.58 * xrayReveal));
    outC = mix(outC, cWheels, masksA.g);
    outC = mix(outC, cAero, masksA.b * (0.35 + 0.65 * uAeroMix));
    outC = mix(outC, cLed, masksA.a);
    // Subtle normal shading so 3D volumes remain crisp in Layer view
    outC *= 0.72 + 0.38 * clamp(dot(normal, normalize(vec3(0.3, 0.6, 0.7))), 0.0, 1.0);
    return outC;
  }
}

// Render continuous unified Studio Scene (explode == 0)
vec3 renderUnifiedScene(vec2 imgUv, vec2 lightImgUv, int passId) {
  bool outOfImage = (imgUv.x < 0.0 || imgUv.x > 1.0 || imgUv.y < 0.0 || imgUv.y > 1.0);
  vec2 safeUv = clamp(imgUv, vec2(0.002), vec2(0.998));

  // Two-step depth parallax refinement (gentle on car, zero bleed across silhouette onto wall)
  float d0 = texture(uDepthTex, safeUv).r;
  vec2 pUv = outOfImage ? safeUv : depthParallaxUv(safeUv, d0);

  vec3 albedo, normal;
  float depth, rough, xrayReveal, scanEdge;
  vec4 masksA;
  vec3 masksB;
  sampleChironComposite(pUv, albedo, normal, depth, rough, masksA, masksB, xrayReveal, scanEdge);

  float activeCarMask = outOfImage ? 0.0 : mix(masksA.r, masksB.r, uAeroMix);

  if (passId != 0) {
    if (outOfImage) {
      vec3 bgN = vec3(0.0, imgUv.y > 1.0 ? 0.92 : 0.04, imgUv.y > 1.0 ? 0.36 : 0.99);
      float bgD = imgUv.y > 1.0 ? 0.85 : 0.08;
      return renderPerceptionPass(passId, bgN, bgD, 0.84, vec4(0.0), vec3(0.0), 0.0, 0.0);
    }
    return renderPerceptionPass(passId, normal, depth, rough, masksA, masksB, xrayReveal, activeCarMask);
  }

  // Seamless studio cyclorama extension above/below in 4:5 and mobile portrait frames
  vec3 baseAlbedo = sampleExtendedStudio(imgUv, albedo);
  float outBlend = 1.0 - smoothstep(-0.01, 0.06, imgUv.y) * smoothstep(1.01, 0.94, imgUv.y);
  if (outBlend > 0.001) {
    vec3 extN = normalize(vec3(0.0, imgUv.y > 0.5 ? 0.92 : 0.04, imgUv.y > 0.5 ? 0.36 : 0.99));
    float extD = imgUv.y > 0.5 ? 0.85 : 0.10;
    float extR = imgUv.y > 0.5 ? 0.72 : 0.88;
    normal = normalize(mix(normal, extN, outBlend));
    depth = mix(depth, extD, outBlend);
    rough = mix(rough, extR, outBlend);
  }

  // Composite monumental occluded CHIRON typography BEHIND the car and ON TOP of the dark studio wall!
  vec2 typeUv = depthParallaxUv(imgUv, 0.14);
  float inType = step(0.0, typeUv.x) * step(typeUv.x, 1.0) * step(0.0, typeUv.y) * step(typeUv.y, 1.0);
  vec4 typeSample = texture(uTypeTex, clamp(typeUv, vec2(0.002), vec2(0.998)));
  float typeAlpha = typeSample.a * inType * (1.0 - activeCarMask) * 0.27;
  vec3 studioAlbedowithType = mix(baseAlbedo, vec3(0.88, 0.91, 0.96), typeAlpha);

  vec3 lit = relightSurface(
    studioAlbedowithType,
    normal,
    depth,
    rough,
    activeCarMask,
    outOfImage ? 0.0 : masksA.a,
    safeUv,
    clamp(lightImgUv, vec2(0.02), vec2(0.98))
  );

  // Subtle architectural hairline edge on active W16 X-Ray scanner
  lit += vec3(0.88, 0.94, 1.0) * scanEdge * 0.65 * (outOfImage ? 0.0 : 1.0);
  return lit;
}

// Render True Multi-Layer 2.5D/3D Exploded View (5 physically separated NB3 planes!)
vec3 renderExplodedScene(vec2 imgUv, vec2 lightImgUv, int passId) {
  // Deep Atelier void behind floating layers
  vec3 col = vec3(0.032, 0.036, 0.046);
  float e = uExplode;

  // LAYER 0: Clean Empty Studio Cyclorama (z = -0.34)
  float in0, border0;
  vec2 uv0 = layerUv(imgUv, -0.34, in0, border0);
  if (in0 > 0.5) {
    vec3 bgRgb = texture(uBgTex, uv0).rgb;
    vec3 bgNorm = decodeNormal(texture(uNormalTex, uv0).rgb);
    // Flatten wall normal cleanly where car used to be
    bgNorm = normalize(mix(bgNorm, vec3(0.0, uv0.y > 0.66 ? 0.92 : 0.05, uv0.y > 0.66 ? 0.35 : 0.99), 0.72));
    vec3 bgLit = (passId == 0)
      ? relightSurface(bgRgb, bgNorm, 0.15, 0.82, 0.0, 0.0, uv0, lightImgUv)
      : renderPerceptionPass(passId, bgNorm, 0.15, 0.82, vec4(0.0), vec3(0.0), 0.0, 0.0);
    col = bgLit;
    col += vec3(0.55, 0.62, 0.75) * border0 * 0.32;
  }

  // LAYER 1: Monumental CHIRON Background Typography (z = -0.17)
  float in1, border1;
  vec2 uv1 = layerUv(imgUv, -0.17, in1, border1);
  if (in1 > 0.5) {
    vec4 t = texture(uTypeTex, uv1);
    float tVis = t.a * mix(0.22, 0.86, e);
    // Subtle glass-pane sheen across the separated typography card
    col = mix(col, vec3(0.92, 0.95, 1.0), tVis);
    col += vec3(0.60, 0.70, 0.88) * border1 * 0.22;
  }

  // LAYER 2: W16 Mechanical Core (z = -0.01) — revealed inside the exploded stack!
  float in2, border2;
  vec2 uv2 = layerUv(imgUv, -0.01, in2, border2);
  if (in2 > 0.5) {
    vec3 mB = texture(uMasksB, uv2).rgb;
    float w16Alpha = mB.g * smoothstep(0.08, 0.42, e);
    if (w16Alpha > 0.01) {
      vec3 xRgb = texture(uXrayTex, uv2).rgb;
      vec3 xNorm = decodeNormal(texture(uXrayNormalTex, uv2).rgb);
      float xDepth = texture(uDepthTex, uv2).r;
      vec3 xLit = (passId == 0)
        ? relightSurface(xRgb, xNorm, xDepth, 0.25, 1.0, 0.0, uv2, lightImgUv)
        : renderPerceptionPass(passId, xNorm, xDepth, 0.25, vec4(1.0, 0.0, 0.0, 0.0), mB, 1.0, 1.0);
      // Soft drop shadow on layers behind W16 core
      col *= (1.0 - w16Alpha * 0.35);
      col = mix(col, xLit, w16Alpha);
    }
    col += vec3(0.68, 0.52, 0.96) * border2 * 0.24 * smoothstep(0.15, 0.4, e);
  }

  // LAYER 3: Sculpted Bugatti Chiron Body Shell + Track Aero (z = +0.16, with wheel cutouts!)
  float in3, border3;
  vec2 uv3 = layerUv(imgUv, 0.16, in3, border3);
  if (in3 > 0.5) {
    vec3 albedo, normal;
    float depth, rough, xrayReveal, scanEdge;
    vec4 masksA;
    vec3 masksB;
    sampleChironComposite(uv3, albedo, normal, depth, rough, masksA, masksB, xrayReveal, scanEdge);

    float activeCarMask = mix(masksA.r, masksB.r, uAeroMix);
    // Cut wheels cleanly out of the body shell as they pull forward onto Layer 4,
    // and gently ghost the rear engine deck skin at high explode so the W16 Core shines inside!
    float wheelCut = masksA.g * smoothstep(0.10, 0.40, e);
    float engineWindow = masksB.g * smoothstep(0.35, 0.85, e) * 0.42;
    float bodyAlpha = clamp(activeCarMask * (1.0 - wheelCut * 0.96) * (1.0 - engineWindow), 0.0, 1.0);

    if (bodyAlpha > 0.01) {
      vec3 bodyLit = (passId == 0)
        ? relightSurface(albedo, normal, depth, rough, 1.0, masksA.a, uv3, lightImgUv)
        : renderPerceptionPass(passId, normal, depth, rough, masksA, masksB, xrayReveal, 1.0);
      bodyLit += vec3(0.88, 0.94, 1.0) * scanEdge * 0.65;
      col = mix(col, bodyLit, bodyAlpha);
    }
    col += vec3(0.45, 0.72, 1.0) * border3 * 0.30;
  }

  // LAYER 4: Detached Forged Wheels & Carbon-Ceramic Brakes (z = +0.34)
  float in4, border4;
  vec2 uv4 = layerUv(imgUv, 0.34, in4, border4);
  if (in4 > 0.5) {
    vec4 mA = texture(uMasksA, uv4);
    float wAlpha = mA.g * smoothstep(0.08, 0.38, e);
    if (wAlpha > 0.01) {
      vec3 wCol = (uWheelActive > 0.001)
        ? mix(mix(texture(uPaintPrev, uv4).rgb, texture(uPaintCurr, uv4).rgb, uPaintMix), texture(uWheelTex, uv4).rgb, uWheelActive)
        : mix(texture(uPaintPrev, uv4).rgb, texture(uPaintCurr, uv4).rgb, uPaintMix);
      vec3 wNorm = decodeNormal(texture(uNormalTex, uv4).rgb);
      float wDepth = texture(uDepthTex, uv4).r;
      float wRough = texture(uRoughnessTex, uv4).r;
      vec3 wLit = (passId == 0)
        ? relightSurface(wCol, wNorm, wDepth, wRough, 1.0, 0.0, uv4, lightImgUv)
        : renderPerceptionPass(passId, wNorm, wDepth, wRough, mA, vec3(1.0, 0.0, 0.0), 0.0, 1.0);
      col = mix(col, wLit, wAlpha);
    }
    col += vec3(0.95, 0.72, 0.30) * border4 * 0.28 * smoothstep(0.15, 0.4, e);
  }

  return col;
}

void main() {
  // Flip Y because HTML canvas textures have top=0
  vec2 canvasUv = vec2(vUv.x, 1.0 - vUv.y);
  vec2 imgUv = canvasToImageUv(canvasUv);
  vec2 lightImgUv = canvasToImageUv(uLightPos);

  // Determine active pass (handle Split comparison wipe)
  int passId = uViewPass;
  if (uSplitActive > 0.5) {
    passId = (vUv.x < uSplitX) ? uSplitPass : 0;
  }

  vec3 color;
  if (uExplode > 0.004) {
    // Seamless blend between unified parallax scene and multi-layer exploded stack
    vec3 exploded = renderExplodedScene(imgUv, lightImgUv, passId);
    if (uExplode < 0.08) {
      vec3 unified = renderUnifiedScene(imgUv, lightImgUv, passId);
      color = mix(unified, exploded, smoothstep(0.004, 0.08, uExplode));
    } else {
      color = exploded;
    }
  } else {
    color = renderUnifiedScene(imgUv, lightImgUv, passId);
  }

  // Subtle architectural vignette on Studio pass only
  if (passId == 0) {
    float vig = 1.0 - smoothstep(0.58, 1.12, length((vUv - 0.5) * vec2(1.15, 1.05)));
    color *= mix(0.84, 1.0, vig);
  }

  fragColor = vec4(color, 1.0);
}
`;

const ASSET_MANIFEST = {
  base_blue: './assets/base_blue.jpg',
  paint_carbon: './assets/paint_carbon.jpg',
  paint_silver: './assets/paint_silver.jpg',
  wheels_carbon: './assets/wheels_carbon.jpg',
  wheels_gold: './assets/wheels_gold.jpg',
  aero_track: './assets/aero_track.jpg',
  xray_w16: './assets/xray_w16.jpg',
  bg_studio: './assets/bg_studio.jpg',
  normal: './assets/normal.jpg',
  aero_normal: './assets/aero_normal.jpg',
  xray_normal: './assets/xray_normal.jpg',
  depth: './assets/depth.jpg',
  roughness: './assets/roughness.jpg',
  masks_a: './assets/masks_a.png',
  masks_b: './assets/masks_b.png',
};

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`Shader compile error: ${info}`);
  }
  return s;
}

function createProgram(gl, vertSrc, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
  }
  return prog;
}

function makeTexture(gl, source) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  return tex;
}

function renderTypographyCanvas() {
  const c = document.createElement('canvas');
  c.width = 1344;
  c.height = 756;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // Monumental architectural CHIRON lettering placed cleanly across the upper cyclorama behind the roof
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 228px "Syne", sans-serif';
  ctx.fillText('CHIRON', c.width * 0.50, c.height * 0.305);

  ctx.font = '600 26px "Inter", sans-serif';
  ctx.letterSpacing = '14px';
  ctx.fillStyle = 'rgba(255,255,255,0.68)';
  ctx.fillText('MOLSHEIM  ATELIER  W16', c.width * 0.50, c.height * 0.445);
  return c;
}

export class ChironWebGL {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    if (!this.gl) throw new Error('WebGL2 is required');

    this.program = createProgram(this.gl, VERT_SRC, FRAG_SRC);
    this.vao = this.gl.createVertexArray();
    this.textures = {};
    this.uniforms = {};
    this.texAspect = 1344 / 756;

    const uNames = [
      'uPaintCurr', 'uPaintPrev', 'uWheelTex', 'uAeroTex', 'uXrayTex', 'uBgTex',
      'uNormalTex', 'uAeroNormalTex', 'uXrayNormalTex', 'uDepthTex', 'uRoughnessTex',
      'uMasksA', 'uMasksB', 'uTypeTex',
      'uResolution', 'uTexAspect', 'uLightPos', 'uTilt', 'uTime',
      'uPaintMix', 'uWheelActive', 'uAeroMix', 'uXrayAmount', 'uXrayLensMode',
      'uLensPos', 'uExplode', 'uLightPreset', 'uViewPass', 'uSplitActive', 'uSplitX', 'uSplitPass',
    ];
    for (const name of uNames) {
      this.uniforms[name] = this.gl.getUniformLocation(this.program, name);
    }
  }

  async loadAssets(onProgress) {
    // Wait briefly for Syne font so occluded typography texture renders crisp
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1200))]);
    }
    const entries = Object.entries(ASSET_MANIFEST);
    let done = 0;
    await Promise.all(
      entries.map(async ([key, url]) => {
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
        await img.decode();
        this.textures[key] = makeTexture(this.gl, img);
        if (key === 'base_blue') this.texAspect = img.naturalWidth / img.naturalHeight;
        done += 1;
        if (onProgress) onProgress(done / entries.length);
      }),
    );

    const typeCanvas = renderTypographyCanvas();
    this.textures.type = makeTexture(this.gl, typeCanvas);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  render(state, timeSec) {
    const gl = this.gl;
    this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    const paintKeys = ['base_blue', 'paint_carbon', 'paint_silver'];
    const wheelKeys = ['base_blue', 'wheels_carbon', 'wheels_gold'];

    const bindings = [
      [0, 'uPaintCurr', this.textures[paintKeys[state.paintCurr]]],
      [1, 'uPaintPrev', this.textures[paintKeys[state.paintPrev]]],
      [2, 'uWheelTex', this.textures[wheelKeys[state.wheelIdx]]],
      [3, 'uAeroTex', this.textures.aero_track],
      [4, 'uXrayTex', this.textures.xray_w16],
      [5, 'uBgTex', this.textures.bg_studio],
      [6, 'uNormalTex', this.textures.normal],
      [7, 'uAeroNormalTex', this.textures.aero_normal],
      [8, 'uXrayNormalTex', this.textures.xray_normal],
      [9, 'uDepthTex', this.textures.depth],
      [10, 'uRoughnessTex', this.textures.roughness],
      [11, 'uMasksA', this.textures.masks_a],
      [12, 'uMasksB', this.textures.masks_b],
      [13, 'uTypeTex', this.textures.type],
    ];

    for (const [unit, uniformName, tex] of bindings) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(this.uniforms[uniformName], unit);
    }

    const u = this.uniforms;
    gl.uniform2f(u.uResolution, this.canvas.width, this.canvas.height);
    gl.uniform2f(u.uTexAspect, this.texAspect, 1.0);
    gl.uniform2f(u.uLightPos, state.lightX, state.lightY);
    gl.uniform2f(u.uTilt, state.tiltX, state.tiltY);
    gl.uniform1f(u.uTime, timeSec);
    gl.uniform1f(u.uPaintMix, state.paintMix);
    gl.uniform1f(u.uWheelActive, state.wheelActive);
    gl.uniform1f(u.uAeroMix, state.aeroMix);
    gl.uniform1f(u.uXrayAmount, state.xrayAmount);
    gl.uniform1f(u.uXrayLensMode, state.lensMode ? 1.0 : 0.0);
    gl.uniform2f(u.uLensPos, state.lensX, state.lensY);
    gl.uniform1f(u.uExplode, state.explode);
    gl.uniform1i(u.uLightPreset, state.lightPreset);
    gl.uniform1i(u.uViewPass, state.viewPass);
    gl.uniform1f(u.uSplitActive, state.splitActive ? 1.0 : 0.0);
    gl.uniform1f(u.uSplitX, state.splitX);
    gl.uniform1i(u.uSplitPass, state.splitPass);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
