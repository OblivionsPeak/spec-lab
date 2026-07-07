#!/usr/bin/env node
// run-tests.mjs — spec-lab web app test suite (plain Node, no framework).
//
//   node docs/tests/run-tests.mjs
//
// Covers: TGA encoder round-trip, manifest / grid-value parity against the
// committed Python-generated manifest, spec-map pixel values, homography
// warping of known points, and gamma recovery on synthetic screenshots
// (mirrors test_pipeline.py). Optionally byte-compares TGAs against a Python
// output directory: set SPEC_LAB_PY_OUT=path/to/output.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import * as grid from "../js/lib/grid.js";
import { renderDiffuseBase, renderSpecMap, fillRect } from "../js/lib/render.js";
import { encodeTGA, decodeTGA } from "../js/lib/tga.js";
import { homographyFromPoints, applyH } from "../js/lib/homography.js";
import { sampleGrid, linearLuminance } from "../js/lib/sampling.js";
import { fitGammaCurve } from "../js/lib/fit.js";
import { analyzeSweep, rowsToCSV } from "../js/lib/analysis.js";

const HERE = dirname(fileURLToPath(import.meta.url));
let failures = 0;
let checks = 0;

function ok(cond, msg) {
  checks++;
  if (cond) { console.log(`  ok    ${msg}`); }
  else { failures++; console.log(`  FAIL  ${msg}`); }
}

// ---------------------------------------------------------------------------
console.log("[1/6] TGA encoder round-trip");
{
  const w = 64, h = 48;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 2654435761) & 0xff;
  const enc = encodeTGA(rgba, w, h);
  ok(enc.length === 18 + w * h * 4 + 26, "encoded size = 18 + w*h*4 + 26 (v2 footer)");
  ok(enc[2] === 2 && enc[16] === 32 && enc[17] === 0x08,
     "header: type 2, 32 bpp, descriptor 0x08 (Pillow layout)");
  const dec = decodeTGA(enc);
  ok(dec.width === w && dec.height === h, "decoded dimensions");
  let same = true;
  for (let i = 0; i < rgba.length; i++) if (dec.rgba[i] !== rgba[i]) { same = false; break; }
  ok(same, "round-trip pixels identical");
}

// ---------------------------------------------------------------------------
console.log("[2/6] manifest parity vs Python generator");
{
  const py = JSON.parse(readFileSync(join(HERE, "fixtures/manifest.python.json"), "utf8"));
  const js = grid.buildManifest();
  const diffs = [];
  deepCompare(py, js, "", diffs);
  ok(diffs.length === 0, `manifest deep-equal (${diffs.length} differences)`);
  for (const d of diffs.slice(0, 10)) console.log(`        diff at ${d}`);
  // spot-check the sweep tables directly
  ok(js.sweeps.R.cells[255].spec.join() === "255,128,255", "R sweep cell FF = [255,128,255]");
  ok(js.sweeps.G.cells[37].spec.join() === "0,37,255", "G sweep cell 25 = [0,37,255]");
  ok(js.sweeps.B.cells[0].spec.join() === "0,128,0", "B sweep cell 00 = [0,128,0]");
  ok(js.sweeps.RG.cells[16 * 3 + 5].spec.join() === "85,51,255", "RG cell (r3,c5) = [85,51,255]");
}

function deepCompare(a, b, path, diffs) {
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > 1e-9) diffs.push(`${path}: ${a} != ${b}`);
  } else if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) { diffs.push(`${path}: array shape`); return; }
    a.forEach((v, i) => deepCompare(v, b[i], `${path}[${i}]`, diffs));
  } else if (a && typeof a === "object") {
    const ka = Object.keys(a), kb = Object.keys(b ?? {});
    if (ka.length !== kb.length) diffs.push(`${path}: key count ${ka.length} != ${kb.length}`);
    for (const k of ka) {
      if (!(k in (b ?? {}))) { diffs.push(`${path}.${k}: missing`); continue; }
      deepCompare(a[k], b[k], `${path}.${k}`, diffs);
    }
  } else if (a !== b) diffs.push(`${path}: ${a} != ${b}`);
}

// ---------------------------------------------------------------------------
console.log("[3/6] rendered spec-map pixels");
{
  for (const sweep of ["R", "G", "B", "RG"]) {
    const buf = renderSpecMap(sweep);
    let bad = 0;
    for (let row = 0; row < grid.GRID; row++) {
      for (let col = 0; col < grid.GRID; col++) {
        const [x0, y0, x1, y1] = grid.cellRect(row, col);
        const exp = grid.sweepSpecValue(sweep, row, col);
        // every corner + center of the cell interior
        for (const [x, y] of [[x0, y0], [x1 - 1, y0], [x0, y1 - 1], [x1 - 1, y1 - 1],
                              [(x0 + x1) >> 1, (y0 + y1) >> 1]]) {
          const p = (y * grid.IMG + x) * 4;
          if (buf[p] !== exp[0] || buf[p + 1] !== exp[1] || buf[p + 2] !== exp[2] || buf[p + 3] !== 255) bad++;
        }
      }
    }
    // margin pixel carries BORDER_SPEC
    const p = (10 * grid.IMG + 10) * 4;
    const marginOK = buf[p] === 0 && buf[p + 1] === 128 && buf[p + 2] === 255;
    ok(bad === 0 && marginOK, `sweep ${sweep}: all 256 cells + margin correct (${bad} bad px)`);
  }

  const pyOut = process.env.SPEC_LAB_PY_OUT;
  if (pyOut && existsSync(join(pyOut, "spec_sweep_R.tga"))) {
    for (const [sweep, fname] of Object.entries(grid.SWEEP_FILES)) {
      const py = new Uint8Array(readFileSync(join(pyOut, fname)));
      const js = encodeTGA(renderSpecMap(sweep), grid.IMG, grid.IMG);
      let same = py.length === js.length;
      if (same) for (let i = 0; i < py.length; i++) if (py[i] !== js[i]) { same = false; break; }
      ok(same, `${fname}: byte-identical to Python output`);
    }
    // diffuse: compare only non-label pixels (labels are font-dependent)
    const pyD = decodeTGA(new Uint8Array(readFileSync(join(pyOut, "diffuse_grid.tga"))));
    const jsD = renderDiffuseBase();
    let diff = 0, total = 0;
    for (let row = 0; row < grid.GRID; row++) {
      for (let col = 0; col < grid.GRID; col++) {
        const [x0, y0, x1, y1] = grid.cellRect(row, col);
        // sample the center 30% of each cell (away from per-cell index labels)
        for (let y = Math.floor(y0 + 0.35 * (y1 - y0)); y < y0 + 0.65 * (y1 - y0); y += 3) {
          for (let x = Math.floor(x0 + 0.35 * (x1 - x0)); x < x0 + 0.65 * (x1 - x0); x += 3) {
            const p = (y * grid.IMG + x) * 4;
            total++;
            if (pyD.rgba[p] !== jsD[p] || pyD.rgba[p + 1] !== jsD[p + 1] || pyD.rgba[p + 2] !== jsD[p + 2]) diff++;
          }
        }
      }
    }
    ok(diff === 0, `diffuse_grid.tga: swatch interiors identical to Python (${diff}/${total} differ)`);
  } else {
    console.log("  skip  TGA byte-compare vs Python (set SPEC_LAB_PY_OUT=<dir> to enable)");
  }
}

// ---------------------------------------------------------------------------
console.log("[4/6] homography");
{
  // known projective transform
  const Htrue = [1.2, 0.1, 30, -0.05, 0.9, 55, 1e-4, -2e-4, 1];
  const src = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const dst = applyH(Htrue, src);
  const H = homographyFromPoints(src, dst);
  // recovered H must map arbitrary points the same way
  const probe = [[0.5, 0.5], [0.25, 0.8], [0.9, 0.1], [0.123, 0.456]];
  const a = applyH(Htrue, probe), b = applyH(H, probe);
  let worst = 0;
  for (let i = 0; i < probe.length; i++) {
    worst = Math.max(worst, Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]));
  }
  ok(worst < 1e-8, `4-point recovery, worst probe error ${worst.toExponential(2)} px`);

  // unit square -> screenshot quad: corners must map exactly
  const quad = [[412, 188], [1502, 201], [1489, 1290], [401, 1275]];
  const Hq = homographyFromPoints(src, quad);
  const back = applyH(Hq, src);
  worst = 0;
  for (let i = 0; i < 4; i++) {
    worst = Math.max(worst, Math.hypot(back[i][0] - quad[i][0], back[i][1] - quad[i][1]));
  }
  ok(worst < 1e-6, `corner correspondence exact (worst ${worst.toExponential(2)} px)`);
}

// ---------------------------------------------------------------------------
// synthetic end-to-end (mirrors test_pipeline.py)
// ---------------------------------------------------------------------------
console.log("[5/6] synthetic end-to-end: sampling + gamma recovery");

const TRUE_GAMMA = { R: 1.7, G: 0.8, B: 1.2 };

function linearToSrgb255(lin) {
  lin = Math.min(1, Math.max(0, lin));
  const s = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

function fakeTransfer(spec, sun = 1.0) {
  const [m, r, b] = spec.map((v) => v / 255.0);
  const lin = 0.06 + sun * (0.05 + 0.30 * Math.pow(m, TRUE_GAMMA.R)
                          - 0.15 * Math.pow(r, TRUE_GAMMA.G)
                          + 0.07 * Math.pow(b, TRUE_GAMMA.B));
  const v = linearToSrgb255(lin);
  return [v, v, v];
}

/** Render the grid recolored through fakeTransfer, affine-warped into a fake screenshot. */
function renderSyntheticShot(manifest, sweep, sun,
                             cw = 1600, ch = 1200, scale = 0.55,
                             rotDeg = 2.0, offset = [120, 60]) {
  const tex = renderDiffuseBase();
  for (const cell of manifest.sweeps[sweep].cells) {
    const [x0, y0, x1, y1] = grid.cellRect(cell.row, cell.col);
    const pad = 2;
    const [r, g, b] = fakeTransfer(cell.spec, sun);
    fillRect(tex, grid.IMG, x0 + pad, y0 + pad, x1 - pad, y1 - pad, r, g, b);
  }
  const th = (rotDeg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
  const fwd = ([x, y]) => [scale * (c * x - s * y) + offset[0],
                           scale * (s * x + c * y) + offset[1]];
  // inverse: src = R^-1 (dst - offset) / scale
  const shot = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const dx = x - offset[0], dy = y - offset[1];
      const sx = (c * dx + s * dy) / scale;
      const sy = (-s * dx + c * dy) / scale;
      const p = (y * cw + x) * 4;
      let r = 24, g = 28, b = 34;
      if (sx >= 0 && sy >= 0 && sx < grid.IMG - 1 && sy < grid.IMG - 1) {
        const x0 = Math.floor(sx), y0 = Math.floor(sy);
        const fx = sx - x0, fy = sy - y0;
        const q = (y0 * grid.IMG + x0) * 4;
        const lerp = (ci) =>
          tex[q + ci] * (1 - fx) * (1 - fy) + tex[q + 4 + ci] * fx * (1 - fy)
          + tex[q + grid.IMG * 4 + ci] * (1 - fx) * fy + tex[q + grid.IMG * 4 + 4 + ci] * fx * fy;
        r = lerp(0); g = lerp(1); b = lerp(2);
      }
      shot[p] = r; shot[p + 1] = g; shot[p + 2] = b; shot[p + 3] = 255;
    }
  }
  const corners = manifest.grid.corners_tl_tr_br_bl.map(fwd);
  return { img: { data: shot, width: cw, height: ch }, corners };
}

{
  const manifest = grid.buildManifest();
  for (const sweep of ["R", "G", "B"]) {
    const shots = [];
    for (const [tag, sun] of [["sunA", 1.0], ["sunB", 0.55]]) {
      const { img, corners } = renderSyntheticShot(manifest, sweep, sun);
      shots.push({ tag, img, corners, sun });
    }
    const { rows, fits } = analyzeSweep(manifest, sweep, shots);

    let worst = 0;
    for (const r of rows) {
      const sun = r.shot === "sunA" ? 1.0 : 0.55;
      const expect = fakeTransfer([r.specR, r.specG, r.specB], sun)[0];
      worst = Math.max(worst, Math.abs(r.srgbR - expect));
    }
    ok(worst <= 2.0, `sweep ${sweep}: worst per-cell sample error ${worst.toFixed(2)}/255 (<= 2.0)`);

    for (const [key, f] of fits) {
      const dg = Math.abs(f.gamma - TRUE_GAMMA[sweep]);
      ok(dg <= 0.15,
         `fit ${key}: gamma ${f.gamma.toFixed(3)} (true ${TRUE_GAMMA[sweep]}, err ${dg.toFixed(3)}) rmse ${f.rmse.toFixed(5)}`);
    }
    if (sweep === "R") {
      const csv = rowsToCSV(rows);
      ok(csv.startsWith("sweep,shot,row,col,index,specR"), "CSV header matches analyze.py");
      ok(csv.trim().split("\n").length === rows.length + 1, "CSV row count");
    }
  }

  // RG matrix path
  const { img, corners } = renderSyntheticShot(manifest, "RG", 1.0);
  const { rows } = analyzeSweep(manifest, "RG", [{ tag: "noon", img, corners }]);
  let worst = 0;
  for (const r of rows) {
    worst = Math.max(worst, Math.abs(r.srgbR - fakeTransfer([r.specR, r.specG, r.specB])[0]));
  }
  ok(worst <= 2.0, `RG matrix: worst per-cell error ${worst.toFixed(2)}/255 (<= 2.0)`);
}

// ---------------------------------------------------------------------------
console.log("[6/6] direct gamma fit on noiseless data");
{
  for (const [gTrue, aTrue, bTrue] of [[1.7, 0.11, 0.30], [0.8, 0.26, -0.15], [1.2, 0.11, 0.07]]) {
    const x = Array.from({ length: 256 }, (_, i) => i / 255);
    const y = x.map((v) => aTrue + bTrue * Math.pow(v, gTrue));
    const f = fitGammaCurve(x, y);
    const okFit = Math.abs(f.gamma - gTrue) < 0.02 && Math.abs(f.a - aTrue) < 1e-3
               && Math.abs(f.b - bTrue) < 1e-3 && f.rmse < 1e-4;
    ok(okFit, `recover a=${aTrue} b=${bTrue} gamma=${gTrue}: got a=${f.a.toFixed(4)} b=${f.b.toFixed(4)} g=${f.gamma.toFixed(3)} rmse=${f.rmse.toExponential(2)}`);
  }
}

// ---------------------------------------------------------------------------
console.log(failures ? `\n${failures}/${checks} checks FAILED` : `\nALL ${checks} CHECKS PASSED`);
process.exit(failures ? 1 : 0);
