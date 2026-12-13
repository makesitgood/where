# Living Scene Pipeline — Build Plan

## Overview

Three stages that share a common layer stack. Each stage builds on the last. The layer separation work in Stage 1 is the foundation everything else depends on — do it properly and Stages 2 and 3 are cleaner.

```
Photos → Depth → Layer Separation + Inpainting
    → Layer Stack (persistent asset)
        → Lighting Playground (browser, shader)
            → Pixel Art Conversion (Python, per-layer)
                → Browser Viewer (parallax + vitality)
```

---

## Stage 1 — Layer Separation Pipeline

**Goal:** Take a photo and its depth map, produce a set of clean separated layers with correct inpainting behind occluding elements. Fix the occlusion artifact problem in the current viewer.

### 1.1 Depth Map Refinement

The raw Depth Anything V2 output is good but edges are soft. Before segmenting, sharpen depth boundaries.

- Load depth map, apply bilateral filter (preserves edges, smooths interior)
- Optionally use guided filter with the original photo as guide — aligns depth edges to color edges
- Tools: OpenCV (`cv2.bilateralFilter`, `cv2.ximgproc.guidedFilter`)

### 1.2 Layer Segmentation

Divide the depth map into discrete layers. Not a hard threshold — soft masks with feathered edges for natural compositing.

- Define N depth bands (start with 4-5: sky, far, mid, near-mid, near)
- Generate a soft mask per band using gaussian falloff around each depth range
- Each mask is a greyscale PNG, same dimensions as photo
- Tools: NumPy, SciPy

Configurable per scene — some scenes want more layers, some fewer. Store layer definitions as a simple JSON alongside the assets.

### 1.3 Layer Extraction

Apply each mask to the original photo to extract layer images with alpha.

- Multiply photo by mask to get RGBA layer PNG
- Near layers will have transparent regions where background is occluded — these need inpainting
- Far layers (sky, distant background) are typically complete — no occlusion issue

### 1.4 Inpainting Occluded Regions

Fill the transparent/missing regions in each layer so they can move independently without revealing black holes.

- **LaMa** (Large Mask inpainting) — best open model for this, handles large structured regions well
- Run locally, your 3060 12GB handles it fine
- Input: layer PNG + mask of missing region
- Output: completed layer PNG

Install: `pip install torch simple-lama-inpainting`

This is the most compute-intensive step but only needs to run once per scene.

### 1.5 Layer Stack Output

Final output per scene is a folder:

```
scene_name/
  meta.json          # layer definitions, depth ranges, scene metadata
  photo_original.jpg # source photo
  depth_map.png      # refined depth map
  layer_00_sky.png   # RGBA, fully inpainted
  layer_01_far.png
  layer_02_mid.png
  layer_03_near.png
  layer_04_fg.png    # foreground, may have most inpainting
```

### 1.6 Multi-Shot Depth Improvement (optional but recommended)

For scenes where you shot lateral brackets, use stereo depth to improve the depth map before segmentation.

- Feed lateral shots to a stereo matching algorithm or run them through Depth Anything V2 and blend the results
- Stereo gives more accurate midground depth where single-image estimation is weakest
- Tools: OpenCV stereo matching, or nerfstudio if you want to go further

---

## Stage 2 — Lighting Playground

**Goal:** Browser-based tool to manipulate scene lighting interactively before committing to pixel art. Color temperature, time of day simulation, moveable light sources, atmospheric haze.

### 2.1 Layer Stack Loader

Update the parallax viewer to load a layer stack folder instead of a single photo + depth map. Each layer is a separate Three.js sprite at its correct depth plane, moving at the correct parallax rate.

This also fixes the occlusion artifact problem — layers composite correctly because each one moves within its own plane.

### 2.2 Color Temperature and Grade

Global color grade controls over the whole scene.

- Warm/cool temperature slider (shifts towards amber or blue-slate)
- Exposure control
- Contrast and saturation
- Implemented as a post-process pass in Three.js EffectComposer
- Presets for common moods: golden hour, blue hour, overcast, midday

### 2.3 Atmospheric Haze

Depth-driven fog/haze that thickens with distance.

- Haze color and density controllable
- Near layers clear, far layers progressively hazed
- Communicates temperature and humidity — warm dense haze vs cool thin mist
- Implemented per-layer based on depth position

### 2.4 Directional Light Simulation

A moveable light source that interacts with the depth map to fake directional lighting on the scene.

- Light direction (angle, elevation) controllable via UI
- Each layer gets a brightness modifier based on its orientation to the light
- Depth map used to approximate surface normals for more convincing shading
- Not physically accurate — emotionally accurate is the goal

### 2.5 Light Breathing

The temporal desync vitality effect, controllable:

- Breathing speed and intensity per layer
- Each layer gets a different non-harmonic cycle length by default
- Randomized punctuation events (occasional gust, distant light flicker)
- All desync parameters stored in meta.json so they're consistent across sessions

### 2.6 Scene Export

When lighting is dialed in, export current settings as a lighting preset JSON. This feeds into Stage 3 so the pixel art conversion uses the same color grade and temperature.

```json
{
  "temperature": 0.65,
  "exposure": 1.1,
  "haze_density": 0.3,
  "haze_color": [0.9, 0.85, 0.7],
  "light_angle": 220,
  "light_elevation": 35,
  "breathe_speed": 0.7,
  "breathe_intensity": 0.4
}
```

---

## Stage 3 — Pixel Art Conversion

**Goal:** Convert the lit, separated layer stack into pixel art layers that preserve the living scene structure. Output is a pixel art parallax scene, not a flat image.

### 3.1 Lighting Bake

Apply the lighting preset from Stage 2 to each layer as a static image operation in Python. This bakes the color grade, haze, and directional light into the layer PNGs before pixel art conversion.

- Tools: Pillow, NumPy, optional colour-science library for accurate color math
- Output: lit versions of each layer PNG

### 3.2 Resolution Targeting

Choose a canvas resolution early — this decision affects everything.

- Recommended starting point: 640×360 (16:9, scales cleanly to 1080p and 4K with nearest-neighbor)
- Downsample each lit layer to target resolution using high-quality Lanczos resampling
- This is not the final pixel art step — just getting to working resolution

### 3.3 Palette Reduction

Reduce each layer to a limited color palette. This is what makes it feel like pixel art rather than a blurry photo.

- **Per-scene palette:** Extract a unified palette from the full scene (all layers combined) using median cut or k-means clustering
- Target palette size: 32-64 colors for detailed scenes, 16 for more stylized
- Apply palette to each layer using dithering (Floyd-Steinberg for organic scenes, ordered dither for more graphic feel)
- Tools: Pillow quantize, or `hitherdither` library for more dither options

### 3.4 Edge Enhancement

Raw palette-reduced downsamples look muddy. Pixel art needs clean edges.

- Apply pixel art upscaling algorithms to enhance edges: **xBRZ** or **hqx** 
- These are designed specifically to detect and clean diagonal edges in pixel art
- Apply selectively — strong on structural elements (walls, poles), softer on organic elements (trees, foliage)
- Tools: `xbrz` Python package

### 3.5 Animation Frames

The breathing and vitality effects in pixel art are achieved through sprite animation rather than shaders.

- For each animated layer, generate a small number of frames (4-8) representing the breathing cycle
- Subtle brightness and slight position variations per frame
- Export as sprite sheets (Aseprite-compatible) or individual frame PNGs
- Frame timing stored in meta.json

### 3.6 Pixel Art Layer Stack Output

```
scene_name/
  pixel/
    meta_pixel.json     # palette, frame counts, timing
    palette.png         # the scene palette as a swatch
    layer_00_sky.png    # static layers as single PNGs
    layer_01_far.png
    layer_02_mid_f00.png  # animated layers as frame sequences
    layer_02_mid_f01.png
    layer_02_mid_f02.png
    layer_03_near_f00.png
    ...
```

### 3.7 Pixel Art Viewer

Update the browser viewer to handle pixel art layer stacks:

- Load frame sequences, animate at correct frame rate
- Nearest-neighbor scaling (no smoothing) to keep pixels crisp
- Same parallax and vitality system as Stage 2 viewer
- Canvas resolution locked, scales up to fill screen

---

## Build Order

Work in this sequence to stay unblocked:

1. **Depth refinement script** (bilateral + guided filter) — fast win, improves all downstream work
2. **Layer segmentation script** — produces masks, configurable N layers
3. **Layer extraction script** — applies masks, outputs RGBA PNGs
4. **LaMa inpainting integration** — fills occluded regions
5. **Updated parallax viewer** — loads layer stack, fixes occlusion artifacts
6. **Lighting controls in viewer** — color grade, haze, directional light
7. **Scene export** — lighting preset JSON
8. **Lighting bake script** — applies preset in Python
9. **Palette reduction pipeline** — downsample, quantize, dither
10. **Edge enhancement** — xBRZ pass
11. **Animation frame generation** — sprite sheets for breathing layers
12. **Pixel art viewer** — nearest-neighbor, frame animation

---

## Tools Summary

| Tool | Purpose | Stage |
|------|---------|-------|
| Depth Anything V2 | Depth estimation | 1 |
| OpenCV | Depth refinement, stereo | 1 |
| NumPy / SciPy | Mask generation | 1 |
| LaMa | Inpainting occluded regions | 1 |
| Pillow | Image processing throughout | 1, 3 |
| Three.js + EffectComposer | Lighting playground, viewer | 2 |
| colour-science | Accurate color math | 3 |
| hitherdither | Dithering options | 3 |
| xbrz | Pixel art edge enhancement | 3 |
| Aseprite | Manual pixel art refinement (optional) | 3 |

---

## Open Questions

- **How many layers per scene?** Start with 5, tune per scene. Cemetery shot probably wants: sky / far trees / wall + near trees / road / foreground shadow
- **Palette size?** Depends on desired aesthetic. More colors = richer, less = more graphic. Test at 32 and 16.
- **Dither style?** Floyd-Steinberg is safe. Ordered/Bayer dither gives a more intentional retro feel. Worth experimenting.
- **Automation vs manual?** The pipeline can be fully automated but leaving Aseprite as an optional manual refinement step at Stage 3 gives control over the result without requiring it.
