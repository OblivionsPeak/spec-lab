// render.js — pure pixel-buffer rendering of the calibration maps.
// No canvas dependency, so it runs under Node for the parity tests.
// Mirrors generate_calibration.py's Pillow/numpy drawing exactly (except the
// text labels, which the browser layer draws on top with canvas fillText).

import {
  IMG, MARGIN, GRID, CELL, BORDER, SWATCH_GRAY, MARGIN_GRAY, BORDER_SPEC,
  FIDUCIAL, FID_INSET, cellRect, fiducialCenters, sweepSpecValue,
} from "./grid.js";

/** Fill rect [x0, y0) .. (x1, y1) exclusive with RGBA. */
export function fillRect(buf, width, x0, y0, x1, y1, r, g, b, a = 255) {
  x0 = Math.max(0, x0); y0 = Math.max(0, y0);
  for (let y = y0; y < y1; y++) {
    let p = (y * width + x0) * 4;
    for (let x = x0; x < x1; x++, p += 4) {
      buf[p] = r; buf[p + 1] = g; buf[p + 2] = b; buf[p + 3] = a;
    }
  }
}

/** PIL-style outline: rect [x0..x1] INCLUSIVE, stroke of `w` px drawn inward. */
function outlineRect(buf, width, x0, y0, x1, y1, w, r, g, b) {
  fillRect(buf, width, x0, y0, x1 + 1, y0 + w, r, g, b);         // top
  fillRect(buf, width, x0, y1 - w + 1, x1 + 1, y1 + 1, r, g, b); // bottom
  fillRect(buf, width, x0, y0, x0 + w, y1 + 1, r, g, b);         // left
  fillRect(buf, width, x1 - w + 1, y0, x1 + 1, y1 + 1, r, g, b); // right
}

function drawFiducial(buf, width, cx, cy) {
  // nested black/white/black squares — same integer sizes as the Python code
  const sizes = [
    [FIDUCIAL, 0],
    [Math.floor((FIDUCIAL * 4) / 7), 255],
    [Math.floor((FIDUCIAL * 2) / 7), 0],
  ];
  for (const [size, val] of sizes) {
    const h = size / 2.0;
    // PIL rectangle [cx-h, cy-h, cx+h-1, cy+h-1] inclusive == [cx-h, cy-h) .. (cx+h, cy+h) exclusive
    fillRect(buf, width, cx - h, cy - h, cx + h, cy + h, val, val, val);
  }
}

/** Borders + fiducials (the non-text "grid furniture"). */
export function drawGridFurniture(buf, width = IMG) {
  const lo = MARGIN, hi = MARGIN + GRID * CELL;
  for (let i = 0; i <= GRID; i++) {
    const p = MARGIN + i * CELL;
    const hb = Math.floor(BORDER / 2);
    // PIL: [p-hb, lo, p+hb-1, hi-1] inclusive
    fillRect(buf, width, p - hb, lo, p + hb, hi, 0, 0, 0);
    fillRect(buf, width, lo, p - hb, hi, p + hb, 0, 0, 0);
  }
  outlineRect(buf, width, lo - 6, lo - 6, hi + 5, hi + 5, 4, 0, 0, 0);
  outlineRect(buf, width, lo - 2, lo - 2, hi + 1, hi + 1, 2, 255, 255, 255);
  for (const [cx, cy] of fiducialCenters()) drawFiducial(buf, width, cx, cy);
}

/**
 * Diffuse map WITHOUT text labels (margin, swatches, borders, fiducials).
 * The browser layer adds hex labels via canvas text before export.
 * Returns Uint8ClampedArray of IMG*IMG*4 RGBA.
 */
export function renderDiffuseBase() {
  const buf = new Uint8ClampedArray(IMG * IMG * 4);
  fillRect(buf, IMG, 0, 0, IMG, IMG, MARGIN_GRAY, MARGIN_GRAY, MARGIN_GRAY);
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const [x0, y0, x1, y1] = cellRect(row, col);
      fillRect(buf, IMG, x0, y0, x1, y1, SWATCH_GRAY, SWATCH_GRAY, SWATCH_GRAY);
    }
  }
  drawGridFurniture(buf, IMG);
  return buf;
}

/** Spec map for a sweep ("R" | "G" | "B" | "RG"). Pixel-identical to Python. */
export function renderSpecMap(sweep) {
  const buf = new Uint8ClampedArray(IMG * IMG * 4);
  const [br, bg, bb] = BORDER_SPEC;
  fillRect(buf, IMG, 0, 0, IMG, IMG, br, bg, bb);
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const [r, g, b] = sweepSpecValue(sweep, row, col);
      const [x0, y0, x1, y1] = cellRect(row, col);
      fillRect(buf, IMG, x0, y0, x1, y1, r, g, b);
    }
  }
  return buf;
}
