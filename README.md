# CHIRON Zero-3D Atelier

Interactive Zero-3D WebGL2 configurator and W16 X-Ray shader studio built with Vite and procedural WebAudio — zero external 3D meshes.

![CHIRON Zero-3D Atelier](public/assets/base_blue.jpg)

## Overview

Instead of loading heavy glTF geometry, the atelier displaces and relights a dense quad using **16 pixel-locked 2D texture maps** (`public/assets/`):

- **Relighting & parallax:** `depth.jpg`, `normal.jpg`, and `roughness.jpg` drive real-time specular reflections, Fresnel rim highlights, and pointer-driven 2.5D camera parallax.
- **Live finish & wheel swaps:** Packed channel masks (`masks_a.png`, `masks_b.png`, `car_mask.jpg`) blend carbon, silver, and blue finishes alongside carbon/gold wheel variants.
- **W16 X-Ray cutaway:** Interactive reveal pass blending `xray_w16.jpg` and `xray_normal.jpg` inside the engine bay.
- **Track Aero state:** Active rear wing & aero maps (`aero_track.jpg`, `aero_normal.jpg`) with procedural WebAudio foley (`src/audio.js`).

## Local Development

```bash
npm ci
npm run dev
```

Production build:

```bash
npm run build
```

## Asset Preparation

`scripts/prepare_assets.py` packs aligned source plates and derived masks into `public/assets/`.

## License

[MIT](LICENSE)
