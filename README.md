# spec-lab — the iRacing finish decoder

Toolkit for reverse-engineering iRacing's car paint shader response. It maps the
**full spec-map response curve** — what each spec channel value (R = metallic,
G = roughness, B = clearcoat; see `NOTES.md` for sourcing) actually does to the
rendered pixel in-sim — so that [Clearcoat](../clearcoat)'s WebGL preview can be
made to match in-sim rendering exactly.

## The workflow

```
generate  →  shoot  →  analyze
```

1. **Generate** — `python generate_calibration.py` writes a calibration livery
   into `output/`:
   - `diffuse_grid.tga` — 2048×2048 32-bit diffuse with a labeled 16×16 swatch
     grid (uniform mid-gray swatches, high-contrast borders, corner fiducials,
     row/column hex labels).
   - Four spec maps: `spec_sweep_R.tga`, `spec_sweep_G.tga`, `spec_sweep_B.tga`
     (each steps one channel 0→255 across the 256 cells while holding the
     others at a fixed baseline) and `spec_matrix_RG.tga` (R on columns ×
     G on rows in 17-step increments).
   - `manifest.json` — maps every grid cell to its exact spec RGB per sweep,
     plus the grid geometry the analyzer needs.
2. **Shoot** — follow `SHOOTING_PROTOCOL.md`: install the calibration paint,
   park the car, and capture screenshots at controlled sun angles, one set per
   spec map.
3. **Analyze** — `python analyze.py --manifest output/manifest.json --sweep R
   --shot am10=shots/r_am10.png ...` — click the four grid corners (or let
   fiducial auto-detection find them), and it samples every swatch, joins
   against the manifest, and writes to `results/`:
   - `<sweep>_data.csv` — spec value → rendered sRGB + linear luminance +
     chroma, per sun angle.
   - `<sweep>_curves.png` — fitted response curves (luminance vs spec value,
     one line per sun angle, with `a + b·xᵞ` fit parameters).

## End goal

A measured transfer function `spec RGB × sun angle → rendered response` that
can be ported into Clearcoat's fragment shader, replacing its current
hand-tuned approximation, so the browser preview and the sim agree.

## Web app

`docs/` contains a fully client-side port of the toolkit — vanilla JS, no build
step, no external dependencies, nothing uploaded anywhere. Open
`docs/index.html` (or the GitHub Pages deployment) and you get:

- **Generator tab** — renders the same calibration set and downloads
  `diffuse_grid.tga`, the four spec sweeps, and `manifest.json`. The spec-map
  TGAs are **byte-identical** to the Python generator's output (same grid
  geometry, sweep tables, TGA layout incl. the v2 footer); the diffuse differs
  only in label glyph rendering (canvas font vs Pillow's default font).
- **Analyzer tab** — load screenshots, tag them by sun angle, click the four
  grid corners (magnifier loupe for precision), and it warp-samples every
  swatch, fits `lum = a + b·xᵞ` in linear luminance, and renders response-curve
  plots, RG heatmaps, overlay diagnostics, and a CSV matching
  `analyze.py`'s `<sweep>_data.csv`.
- **How-to tab** — the shooting protocol, condensed.

The numeric core (grid math, TGA codec, homography, sampling, curve fitting)
lives in `docs/js/lib/` as plain ES modules that also run under Node. Test it
with:

```
node docs/tests/run-tests.mjs
```

This covers TGA round-trip, manifest parity against a committed
Python-generated manifest, homography recovery, and synthetic end-to-end gamma
recovery (mirroring `test_pipeline.py`). To additionally byte-compare the
generated TGAs against fresh Python output:

```
python generate_calibration.py --out output
SPEC_LAB_PY_OUT=output node docs/tests/run-tests.mjs
```

The Python tooling remains the reference implementation; the web app is an
additional interface, not a replacement.

## Requirements

Uses **system Python** (3.14 at time of writing) — no venv needed; the only
dependencies are Pillow, numpy, and matplotlib, all already installed. If you
ever rebuild the machine: `pip install pillow numpy matplotlib`.

## Testing

`python test_pipeline.py` runs the whole pipeline end-to-end with **synthetic
screenshots**: it generates the calibration set, renders the grid through a
fake known transfer function (with geometric warp), analyzes the render, and
asserts the recovered curve matches the known function. No sim required.

## Repo layout

```
generate_calibration.py   calibration livery generator
analyze.py                screenshot → response curves
test_pipeline.py          synthetic end-to-end test
SHOOTING_PROTOCOL.md      the in-sim capture procedure
NOTES.md                  spec channel semantics research + citations
docs/                     client-side web app (generator + analyzer) + Node tests
output/                   generated TGAs + manifest (gitignored, regenerable)
results/                  CSVs + plots from analyze.py (gitignored)
```
