// grid.js — calibration grid geometry + sweep value tables.
// Direct port of generate_calibration.py; values must stay in lockstep
// (docs/tests/run-tests.mjs diffs buildManifest() against the Python manifest).

export const IMG = 2048;          // texture size (iRacing paint dimension)
export const MARGIN = 64;         // px margin around the grid
export const GRID = 16;           // 16x16 = 256 swatches
export const CELL = Math.floor((IMG - 2 * MARGIN) / GRID);  // 120 px
export const BORDER = 4;          // grid line width

export const SWATCH_GRAY = 160;   // diffuse swatch fill
export const MARGIN_GRAY = 40;    // margin background
export const BORDER_SPEC = [0, 128, 255];  // spec under grid lines / margin

export const FIDUCIAL = 56;       // outer size of nested-square fiducial
export const FID_INSET = 4;       // px from image corner

export const BASELINE = {
  R: { fixed: { G: 128, B: 255 } },
  G: { fixed: { R: 0, B: 255 } },
  B: { fixed: { R: 0, G: 128 } },
};

export const SWEEP_FILES = {
  R: "spec_sweep_R.tga",
  G: "spec_sweep_G.tga",
  B: "spec_sweep_B.tga",
  RG: "spec_matrix_RG.tga",
};

/** Pixel rect [x0, y0, x1, y1] of a cell (x1/y1 exclusive). */
export function cellRect(row, col) {
  const x0 = MARGIN + col * CELL;
  const y0 = MARGIN + row * CELL;
  return [x0, y0, x0 + CELL, y0 + CELL];
}

/** Outer corners of the grid area, TL TR BR BL, in texture pixels. */
export function gridCorners() {
  const lo = MARGIN, hi = MARGIN + GRID * CELL;
  return [[lo, lo], [hi, lo], [hi, hi], [lo, hi]];
}

/** Centers of the four corner fiducials, TL TR BR BL. */
export function fiducialCenters() {
  const c = FID_INSET + FIDUCIAL / 2.0;
  const f = IMG - FID_INSET - FIDUCIAL / 2.0;
  return [[c, c], [f, c], [f, f], [c, f]];
}

/** Spec [R, G, B] for a cell in a given sweep. */
export function sweepSpecValue(sweep, row, col) {
  const idx = row * GRID + col;
  if (sweep === "R" || sweep === "G" || sweep === "B") {
    const vals = { R: 0, G: 0, B: 0, ...BASELINE[sweep].fixed };
    vals[sweep] = idx;
    return [vals.R, vals.G, vals.B];
  }
  if (sweep === "RG") return [col * 17, row * 17, 255];
  throw new Error(`unknown sweep ${sweep}`);
}

/** Manifest identical (numerically) to the Python generator's manifest.json. */
export function buildManifest(files = SWEEP_FILES) {
  const sweeps = {};
  for (const [sweep, fname] of Object.entries(files)) {
    const cells = [];
    for (let row = 0; row < GRID; row++) {
      for (let col = 0; col < GRID; col++) {
        cells.push({
          row, col, index: row * GRID + col,
          spec: sweepSpecValue(sweep, row, col),
        });
      }
    }
    sweeps[sweep] = { file: fname, cells };
  }
  return {
    format: "spec-lab/1",
    channel_semantics: {
      R: "metallic (0=dielectric, 255=metal)",
      G: "roughness (0=smooth, 255=rough)",
      B: "clearcoat (per iRacing docs; empirically TBD)",
      A: "specular mask (255 everywhere in this set)",
    },
    grid: {
      image_size: IMG, margin: MARGIN, rows: GRID, cols: GRID,
      cell: CELL, border: BORDER,
      corners_tl_tr_br_bl: gridCorners(),
      fiducial_centers_tl_tr_br_bl: fiducialCenters(),
      fiducial_size: FIDUCIAL,
    },
    diffuse: {
      file: "diffuse_grid.tga",
      swatch_gray: SWATCH_GRAY, margin_gray: MARGIN_GRAY,
    },
    border_spec: [...BORDER_SPEC],
    sweeps,
  };
}
