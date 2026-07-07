// analysis.js — per-sweep analysis, port of analyze.py's analyze_sweep
// (minus file I/O and plotting, which the browser layer handles).

import { sampleGrid, linearLuminance } from "./sampling.js";
import { fitGammaCurve } from "./fit.js";

export const SWEPT_AXIS = { R: 0, G: 1, B: 2 };

/**
 * shots: array of { tag, img: {data,width,height}, corners: [[x,y] x4 TL TR BR BL] }.
 * exclude: iterable of cell indices to skip.
 * Returns { rows, fits } — rows matching analyze.py's CSV rows,
 * fits: Map "sweep/tag" -> { a, b, gamma, rmse } (single-channel sweeps only).
 */
export function analyzeSweep(manifest, sweep, shots, exclude = []) {
  const cells = manifest.sweeps[sweep].cells;
  const skip = new Set(exclude);
  const rows = [];

  for (const { tag, img, corners } of shots) {
    const samples = sampleGrid(img, corners, manifest);
    for (const cell of cells) {
      if (skip.has(cell.index)) continue;
      const rgb = samples.get(`${cell.row},${cell.col}`);
      const lum = linearLuminance(rgb);
      const chroma = Math.max(...rgb) - Math.min(...rgb);
      rows.push({
        sweep, shot: tag,
        row: cell.row, col: cell.col, index: cell.index,
        specR: cell.spec[0], specG: cell.spec[1], specB: cell.spec[2],
        srgbR: round2(rgb[0]), srgbG: round2(rgb[1]), srgbB: round2(rgb[2]),
        lum_linear: round5(lum), chroma: round2(chroma),
      });
    }
  }

  const fits = new Map();
  if (sweep in SWEPT_AXIS) {
    const key = ["specR", "specG", "specB"][SWEPT_AXIS[sweep]];
    for (const { tag } of shots) {
      const pts = rows.filter((r) => r.shot === tag);
      const x = pts.map((r) => r[key] / 255.0);
      const y = pts.map((r) => r.lum_linear);
      fits.set(`${sweep}/${tag}`, fitGammaCurve(x, y));
    }
  }
  return { rows, fits };
}

export const CSV_FIELDS = [
  "sweep", "shot", "row", "col", "index",
  "specR", "specG", "specB", "srgbR", "srgbG", "srgbB", "lum_linear", "chroma",
];

/** CSV text matching analyze.py's <sweep>_data.csv. */
export function rowsToCSV(rows) {
  const lines = [CSV_FIELDS.join(",")];
  for (const r of rows) lines.push(CSV_FIELDS.map((f) => r[f]).join(","));
  return lines.join("\r\n") + "\r\n";
}

function round2(v) { return Math.round(v * 100) / 100; }
function round5(v) { return Math.round(v * 100000) / 100000; }
