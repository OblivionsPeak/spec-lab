// sampling.js — swatch sampling + colorimetry, port of analyze.py.

import { homographyFromPoints, applyH } from "./homography.js";

/** Bilinear-sample an RGBA image ({ data, width, height }) at (x, y). Returns [r, g, b]. */
export function bilinearSample(img, x, y) {
  const { data, width, height } = img;
  x = Math.min(Math.max(x, 0), width - 1.001);
  y = Math.min(Math.max(y, 0), height - 1.001);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const p00 = (y0 * width + x0) * 4;
  const p01 = p00 + 4;
  const p10 = p00 + width * 4;
  const p11 = p10 + 4;
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    out[c] = data[p00 + c] * (1 - fx) * (1 - fy)
           + data[p01 + c] * fx * (1 - fy)
           + data[p10 + c] * (1 - fx) * fy
           + data[p11 + c] * fx * fy;
  }
  return out;
}

function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length, m = n >> 1;
  return n % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Evenly spaced array from lo to hi inclusive (numpy.linspace). */
export function linspace(lo, hi, n) {
  if (n === 1) return [lo];
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = lo + ((hi - lo) * i) / (n - 1);
  return out;
}

/**
 * Sample each cell's rendered sRGB (median over the projected cell center).
 * img:     { data (RGBA), width, height }
 * corners: TL TR BR BL of the grid outline in screenshot pixels [[x,y], ...].
 * Returns Map "row,col" -> [R, G, B] in 0..255 sRGB.
 */
export function sampleGrid(img, corners, manifest, inner = 0.30, sub = 7) {
  const { rows, cols } = manifest.grid;
  const unit = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const H = homographyFromPoints(unit, corners);
  const offs = linspace(-inner / 2, inner / 2, sub);
  const duv = [];
  for (const dv of offs) for (const du of offs) duv.push([du, dv]);

  const out = new Map();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const pts = duv.map(([du, dv]) => [
        (c + 0.5) / cols + du / cols,
        (r + 0.5) / rows + dv / rows,
      ]);
      const xy = applyH(H, pts);
      const samples = xy.map(([x, y]) => bilinearSample(img, x, y));
      out.set(`${r},${c}`, [0, 1, 2].map((ch) => median(samples.map((s) => s[ch]))));
    }
  }
  return out;
}

/** Projected cell-center points for overlay diagnostics. Returns array of [x, y]. */
export function projectedCellCenters(corners, manifest) {
  const { rows, cols } = manifest.grid;
  const H = homographyFromPoints([[0, 0], [1, 0], [1, 1], [0, 1]], corners);
  const centers = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) centers.push([(c + 0.5) / cols, (r + 0.5) / rows]);
  }
  return applyH(H, centers);
}

/** sRGB 0..255 -> linear 0..1 (per channel). */
export function srgbToLinear(c255) {
  const c = c255 / 255.0;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Linear (Rec. 709) luminance of an [R, G, B] 0..255 sRGB triple. */
export function linearLuminance(rgb255) {
  return srgbToLinear(rgb255[0]) * 0.2126
       + srgbToLinear(rgb255[1]) * 0.7152
       + srgbToLinear(rgb255[2]) * 0.0722;
}
