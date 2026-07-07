// app.js — spec-lab web UI (generator + analyzer). Browser-only layer; all
// numeric logic lives in js/lib/* which also runs under Node for the tests.

import {
  IMG, MARGIN, GRID, CELL, buildManifest, cellRect, SWEEP_FILES,
} from "./lib/grid.js";
import { renderDiffuseBase, renderSpecMap } from "./lib/render.js";
import { encodeTGA } from "./lib/tga.js";
import { projectedCellCenters, linspace } from "./lib/sampling.js";
import { analyzeSweep, rowsToCSV, SWEPT_AXIS } from "./lib/analysis.js";

const $ = (sel) => document.querySelector(sel);
const el = (tag, attrs = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  n.append(...children);
  return n;
};

// ---------------------------------------------------------------------------
// tabs
// ---------------------------------------------------------------------------
for (const btn of document.querySelectorAll("nav.tabs button")) {
  btn.addEventListener("click", () => {
    document.querySelectorAll("nav.tabs button").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".tab-panel").forEach((p) =>
      p.classList.toggle("active", p.id === `panel-${btn.dataset.tab}`));
  });
}

// ---------------------------------------------------------------------------
// generator
// ---------------------------------------------------------------------------
const fullCanvasCache = new Map();

/** Full-resolution 2048x2048 canvas for a map key ("diffuse" | "R" | "G" | "B" | "RG"). */
function fullCanvas(key) {
  if (fullCanvasCache.has(key)) return fullCanvasCache.get(key);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = IMG;
  const ctx = canvas.getContext("2d");
  const buf = key === "diffuse" ? renderDiffuseBase() : renderSpecMap(key);
  ctx.putImageData(new ImageData(buf, IMG, IMG), 0, 0);
  if (key === "diffuse") drawDiffuseLabels(ctx);
  fullCanvasCache.set(key, canvas);
  return canvas;
}

/** Hex labels — canvas equivalent of the Python generator's Pillow text
 * (glyph shapes differ from Pillow's default font; positions are identical). */
function drawDiffuseLabels(ctx) {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgb(255,255,255)";
  ctx.font = "600 34px Consolas, 'Cascadia Code', monospace";
  for (let i = 0; i < GRID; i++) {
    const hx = i.toString(16).toUpperCase();
    const mid = MARGIN + i * CELL + CELL / 2;
    ctx.fillText(hx, mid, MARGIN / 2);            // top column labels
    ctx.fillText(hx, mid, IMG - MARGIN / 2);      // bottom
    ctx.fillText(hx, MARGIN / 2, mid);            // left row labels
    ctx.fillText(hx, IMG - MARGIN / 2, mid);      // right
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = "rgb(90,90,90)";
  ctx.font = "20px Consolas, 'Cascadia Code', monospace";
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const [x0, y0] = cellRect(row, col);
      ctx.fillText((row * GRID + col).toString(16).toUpperCase().padStart(2, "0"), x0 + 8, y0 + 6);
    }
  }
  ctx.restore();
}

function updateGenPreview() {
  const key = $("#gen-preview-select").value;
  const src = fullCanvas(key);
  const dst = $("#gen-preview");
  dst.getContext("2d").drawImage(src, 0, 0, dst.width, dst.height);
}
$("#gen-preview-select").addEventListener("change", updateGenPreview);

function downloadBlob(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function downloadMap(key) {
  if (key === "manifest") {
    downloadBlob(new Blob([JSON.stringify(buildManifest(), null, 2)],
      { type: "application/json" }), "manifest.json");
    return;
  }
  const ctx = fullCanvas(key).getContext("2d");
  const data = ctx.getImageData(0, 0, IMG, IMG).data;
  const tga = encodeTGA(data, IMG, IMG);
  const name = key === "diffuse" ? "diffuse_grid.tga" : SWEEP_FILES[key];
  downloadBlob(new Blob([tga], { type: "image/x-targa" }), name);
}

for (const btn of document.querySelectorAll("[data-dl]")) {
  btn.addEventListener("click", () => downloadMap(btn.dataset.dl));
}
$("#gen-dl-all").addEventListener("click", async () => {
  const status = $("#gen-status");
  const keys = ["diffuse", "R", "G", "B", "RG", "manifest"];
  for (let i = 0; i < keys.length; i++) {
    status.textContent = `writing ${i + 1}/6…`;
    downloadMap(keys[i]);
    await new Promise((r) => setTimeout(r, 350)); // let the browser breathe between downloads
  }
  status.textContent = "done — 6 files";
});

updateGenPreview();

// ---------------------------------------------------------------------------
// analyzer — state
// ---------------------------------------------------------------------------
let manifest = buildManifest();
let shots = [];       // { id, name, tag, img: HTMLImageElement, corners: null | [[x,y]x4] }
let lastRows = null;
let lastSweep = null;
let shotSeq = 0;

$("#an-manifest-load").addEventListener("click", () => $("#an-manifest-file").click());
$("#an-manifest-file").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const m = JSON.parse(await f.text());
    if (!m.grid || !m.sweeps) throw new Error("not a spec-lab manifest");
    manifest = m;
    $("#an-manifest-state").textContent = `manifest: ${f.name}`;
  } catch (err) {
    alert(`Could not load manifest: ${err.message}`);
  }
});

// ---- screenshot intake ----
const drop = $("#an-drop");
drop.addEventListener("click", () => $("#an-files").click());
$("#an-files").addEventListener("change", (e) => addFiles(e.target.files));
for (const [ev, on] of [["dragover", true], ["dragleave", false]]) {
  drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.toggle("drag", on); });
}
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("drag");
  addFiles(e.dataTransfer.files);
});

function addFiles(fileList) {
  for (const f of fileList) {
    if (!f.type.startsWith("image/")) continue;
    const img = new Image();
    img.onload = () => {
      shots.push({
        id: ++shotSeq, name: f.name,
        tag: f.name.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "_"),
        img, corners: null,
      });
      renderShotList();
    };
    img.src = URL.createObjectURL(f);
  }
  $("#an-files").value = "";
}

function renderShotList() {
  const list = $("#an-shots");
  list.textContent = "";
  for (const s of shots) {
    const tagInput = el("input", {
      class: "tag", type: "text", value: s.tag,
      title: "sun-angle tag (e.g. am10_sun)",
      oninput: (e) => { s.tag = e.target.value.trim(); },
    });
    const state = el("span", {
      class: `corner-state ${s.corners ? "set" : "unset"}`,
    }, s.corners ? "corners ✓" : "corners not set");
    list.append(el("div", { class: "shot-row" },
      Object.assign(s.img.cloneNode(), { className: "thumb" }),
      el("span", { class: "fname", title: s.name }, s.name),
      el("label", { class: "lbl" }, "tag"),
      tagInput,
      state,
      el("button", {
        class: "btn small", onclick: () => openPicker(s),
      }, s.corners ? "Re-pick corners" : "Pick corners"),
      el("button", {
        class: "btn small danger",
        onclick: () => { shots = shots.filter((x) => x !== s); renderShotList(); },
      }, "Remove"),
    ));
  }
  $("#an-run").disabled = !(shots.length && shots.every((s) => s.corners && s.tag));
}

// ---------------------------------------------------------------------------
// analyzer — corner picker with magnifier loupe
// ---------------------------------------------------------------------------
const picker = {
  overlay: $("#picker-overlay"), canvas: $("#picker-canvas"),
  loupe: $("#loupe"), shot: null, scale: 1, points: [],
};
const CORNER_NAMES = ["TL", "TR", "BR", "BL"];
const LOUPE_ZOOM = 6;

function openPicker(shot) {
  picker.shot = shot;
  picker.points = shot.corners ? shot.corners.map((p) => [...p]) : [];
  const maxW = window.innerWidth - 60, maxH = window.innerHeight - 120;
  picker.scale = Math.min(1, maxW / shot.img.naturalWidth, maxH / shot.img.naturalHeight);
  picker.canvas.width = Math.round(shot.img.naturalWidth * picker.scale);
  picker.canvas.height = Math.round(shot.img.naturalHeight * picker.scale);
  picker.overlay.classList.add("open");
  drawPicker();
}

function drawPicker() {
  const { canvas, shot, scale, points } = picker;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(shot.img, 0, 0, canvas.width, canvas.height);
  ctx.lineWidth = 1.5;
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i];
    const sx = x * scale, sy = y * scale;
    ctx.strokeStyle = "#7CFC00";
    ctx.beginPath();
    ctx.moveTo(sx - 10, sy); ctx.lineTo(sx + 10, sy);
    ctx.moveTo(sx, sy - 10); ctx.lineTo(sx, sy + 10);
    ctx.stroke();
    ctx.fillStyle = "#7CFC00";
    ctx.font = "600 13px monospace";
    ctx.fillText(CORNER_NAMES[i], sx + 8, sy - 8);
  }
  if (points.length === 4) {
    ctx.strokeStyle = "rgba(124,252,0,0.7)";
    ctx.beginPath();
    points.forEach(([x, y], i) => ctx[i ? "lineTo" : "moveTo"](x * scale, y * scale));
    ctx.closePath();
    ctx.stroke();
  }
  $("#picker-step").textContent = points.length < 4 ? CORNER_NAMES[points.length] : "done";
  $("#picker-save").disabled = points.length !== 4;
}

picker.canvas.addEventListener("click", (e) => {
  if (picker.points.length >= 4) return;
  const r = picker.canvas.getBoundingClientRect();
  picker.points.push([(e.clientX - r.left) / picker.scale, (e.clientY - r.top) / picker.scale]);
  drawPicker();
});

picker.canvas.addEventListener("mousemove", (e) => {
  const r = picker.canvas.getBoundingClientRect();
  const ix = (e.clientX - r.left) / picker.scale;
  const iy = (e.clientY - r.top) / picker.scale;
  const L = picker.loupe, lctx = L.getContext("2d");
  const w = L.width / LOUPE_ZOOM, h = L.height / LOUPE_ZOOM;
  lctx.imageSmoothingEnabled = false;
  lctx.fillStyle = "#000";
  lctx.fillRect(0, 0, L.width, L.height);
  lctx.drawImage(picker.shot.img, ix - w / 2, iy - h / 2, w, h, 0, 0, L.width, L.height);
  lctx.strokeStyle = "#f0b64b";
  lctx.lineWidth = 1;
  lctx.beginPath();
  lctx.moveTo(L.width / 2, 0); lctx.lineTo(L.width / 2, L.height);
  lctx.moveTo(0, L.height / 2); lctx.lineTo(L.width, L.height / 2);
  lctx.stroke();
  L.style.display = "block";
  const lx = e.clientX + 24, ly = e.clientY + 24;
  L.style.left = `${Math.min(lx, window.innerWidth - 180)}px`;
  L.style.top = `${Math.min(ly, window.innerHeight - 180)}px`;
});
picker.canvas.addEventListener("mouseleave", () => { picker.loupe.style.display = "none"; });

$("#picker-undo").addEventListener("click", () => { picker.points.pop(); drawPicker(); });
$("#picker-cancel").addEventListener("click", closePicker);
$("#picker-save").addEventListener("click", () => {
  picker.shot.corners = picker.points.map((p) => [...p]);
  closePicker();
  renderShotList();
});
function closePicker() {
  picker.overlay.classList.remove("open");
  picker.loupe.style.display = "none";
  picker.shot = null;
}

// ---------------------------------------------------------------------------
// analyzer — run
// ---------------------------------------------------------------------------
function imageDataOf(img) {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  return { data: d.data, width: d.width, height: d.height };
}

$("#an-run").addEventListener("click", () => {
  const sweep = $("#an-sweep").value;
  const exclude = $("#an-exclude").value.split(",").map((v) => parseInt(v, 10)).filter(Number.isInteger);
  const status = $("#an-status");
  status.textContent = "sampling…";
  // let the status paint before the synchronous work
  setTimeout(() => {
    try {
      const shotInputs = shots.map((s) => ({ tag: s.tag, img: imageDataOf(s.img), corners: s.corners }));
      const { rows, fits } = analyzeSweep(manifest, sweep, shotInputs, exclude);
      lastRows = rows;
      lastSweep = sweep;
      renderResults(sweep, rows, fits);
      $("#an-csv").disabled = false;
      status.textContent = `${rows.length} samples across ${shots.length} shot(s)`;
    } catch (err) {
      status.textContent = `error: ${err.message}`;
      console.error(err);
    }
  }, 30);
});

$("#an-csv").addEventListener("click", () => {
  if (!lastRows) return;
  downloadBlob(new Blob([rowsToCSV(lastRows)], { type: "text/csv" }), `${lastSweep}_data.csv`);
});

const PALETTE = ["#f0b64b", "#5ac8fa", "#e06fd8", "#4fc47f", "#e05555", "#c9c9d1", "#8f7bf0", "#f08f4b"];

function renderResults(sweep, rows, fits) {
  const box = $("#an-results");
  box.textContent = "";
  const tags = [...new Set(rows.map((r) => r.shot))];

  if (sweep in SWEPT_AXIS) {
    const key = ["specR", "specG", "specB"][SWEPT_AXIS[sweep]];
    // luminance + fit
    const lumSeries = tags.map((tag, i) => {
      const pts = rows.filter((r) => r.shot === tag).sort((a, b) => a[key] - b[key]);
      const f = fits.get(`${sweep}/${tag}`);
      return {
        color: PALETTE[i % PALETTE.length],
        label: `${tag}: ${f.a.toFixed(3)} + ${f.b.toFixed(3)}·x^${f.gamma.toFixed(2)} (rmse ${f.rmse.toFixed(4)})`,
        points: pts.map((r) => [r[key], r.lum_linear]),
        curve: linspace(0, 1, 200).map((x) => [x * 255, f.a + f.b * Math.pow(x, f.gamma)]),
      };
    });
    const chromaSeries = tags.map((tag, i) => {
      const pts = rows.filter((r) => r.shot === tag).sort((a, b) => a[key] - b[key]);
      return {
        color: PALETTE[i % PALETTE.length], label: tag,
        points: pts.map((r) => [r[key], r.chroma]), connect: true,
      };
    });
    box.append(resultBlock(`${sweep} sweep — luminance response`,
      plotCanvas(lumSeries, `spec ${sweep} value`, "rendered linear luminance")));
    box.append(resultBlock("chroma response (max−min sRGB)",
      plotCanvas(chromaSeries, `spec ${sweep} value`, "chroma")));

    const table = el("table", { class: "fit-table" },
      el("tr", {}, ...["shot", "a", "b", "gamma", "rmse"].map((h) => el("th", {}, h))));
    for (const tag of tags) {
      const f = fits.get(`${sweep}/${tag}`);
      table.append(el("tr", {},
        el("td", {}, tag),
        el("td", {}, f.a.toFixed(4)), el("td", {}, f.b.toFixed(4)),
        el("td", { class: "g" }, f.gamma.toFixed(3)), el("td", {}, f.rmse.toFixed(5))));
    }
    box.append(resultBlock("fit parameters — lum = a + b·xᵞ", table));
  } else {
    // RG matrix: luminance heatmap per shot
    for (const tag of tags) {
      box.append(resultBlock(`RG matrix, ${tag} — linear luminance (R→ cols, G↓ rows)`,
        heatmapCanvas(rows.filter((r) => r.shot === tag))));
    }
  }

  // overlay diagnostics
  for (const s of shots) {
    box.append(resultBlock(`overlay — ${s.tag} (crosses must sit inside swatches)`,
      overlayCanvas(s)));
  }
}

function resultBlock(title, node) {
  return el("div", { class: "result-block" }, el("h3", {}, title), node);
}

// ---- plotting -------------------------------------------------------------
function plotCanvas(series, xLabel, yLabel) {
  const W = 960, H = 420, dpr = 2;
  const canvas = el("canvas", { class: "plot-canvas" });
  canvas.width = W * dpr; canvas.height = H * dpr;
  canvas.style.aspectRatio = `${W}/${H}`;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const m = { l: 64, r: 16, t: 14, b: 44 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;

  let ymin = Infinity, ymax = -Infinity;
  for (const s of series) {
    for (const arr of [s.points, s.curve || []]) {
      for (const [, y] of arr) { ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); }
    }
  }
  if (!isFinite(ymin)) { ymin = 0; ymax = 1; }
  const pad = (ymax - ymin || 1) * 0.06;
  ymin -= pad; ymax += pad;
  const X = (x) => m.l + (x / 255) * pw;
  const Y = (y) => m.t + (1 - (y - ymin) / (ymax - ymin)) * ph;

  ctx.fillStyle = "#121216";
  ctx.fillRect(0, 0, W, H);
  // gridlines + ticks
  ctx.strokeStyle = "rgba(255,255,255,0.07)";
  ctx.fillStyle = "#9a9aa6";
  ctx.font = "11px Consolas, monospace";
  ctx.textAlign = "center";
  for (const xv of [0, 51, 102, 153, 204, 255]) {
    ctx.beginPath(); ctx.moveTo(X(xv), m.t); ctx.lineTo(X(xv), m.t + ph); ctx.stroke();
    ctx.fillText(String(xv), X(xv), H - m.b + 16);
  }
  ctx.textAlign = "right";
  for (let i = 0; i <= 5; i++) {
    const yv = ymin + ((ymax - ymin) * i) / 5;
    ctx.beginPath(); ctx.moveTo(m.l, Y(yv)); ctx.lineTo(m.l + pw, Y(yv)); ctx.stroke();
    ctx.fillText(yv.toFixed(3), m.l - 8, Y(yv) + 4);
  }
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.strokeRect(m.l, m.t, pw, ph);
  // axis labels
  ctx.fillStyle = "#c9c9d1";
  ctx.font = "600 12px 'Segoe UI', sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(xLabel, m.l + pw / 2, H - 8);
  ctx.save();
  ctx.translate(14, m.t + ph / 2); ctx.rotate(-Math.PI / 2);
  ctx.fillText(yLabel, 0, 0);
  ctx.restore();

  // series
  for (const s of series) {
    ctx.fillStyle = s.color;
    for (const [x, y] of s.points) {
      ctx.beginPath(); ctx.arc(X(x), Y(y), 2.2, 0, Math.PI * 2); ctx.fill();
    }
    const line = s.curve || (s.connect ? s.points : null);
    if (line) {
      ctx.strokeStyle = s.color; ctx.lineWidth = 1.6;
      ctx.beginPath();
      line.forEach(([x, y], i) => ctx[i ? "lineTo" : "moveTo"](X(x), Y(y)));
      ctx.stroke();
    }
  }
  // legend
  ctx.font = "12px Consolas, monospace";
  ctx.textAlign = "left";
  series.forEach((s, i) => {
    const ly = m.t + 16 + i * 17;
    ctx.fillStyle = s.color;
    ctx.fillRect(m.l + 12, ly - 8, 18, 3);
    ctx.fillStyle = "#ececf0";
    ctx.fillText(s.label, m.l + 38, ly - 2);
  });
  return canvas;
}

// ---- RG heatmap -------------------------------------------------------------
const VIRIDIS = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
function viridis(t) {
  t = Math.min(1, Math.max(0, t)) * (VIRIDIS.length - 1);
  const i = Math.min(VIRIDIS.length - 2, Math.floor(t)), f = t - i;
  return VIRIDIS[i].map((v, c) => Math.round(v + (VIRIDIS[i + 1][c] - v) * f));
}

function heatmapCanvas(rows) {
  const { rows: nr, cols: nc } = manifest.grid;
  const vals = rows.map((r) => r.lum_linear);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const cell = 26, lm = 46, tm = 8, bm = 34;
  const W = lm + nc * cell + 90, H = tm + nr * cell + bm;
  const canvas = el("canvas", { class: "heat-canvas" });
  canvas.width = W * 2; canvas.height = H * 2;
  canvas.style.maxWidth = `${W}px`;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  ctx.fillStyle = "#121216"; ctx.fillRect(0, 0, W, H);
  for (const r of rows) {
    const [cr, cg, cb] = viridis(hi > lo ? (r.lum_linear - lo) / (hi - lo) : 0.5);
    ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
    ctx.fillRect(lm + r.col * cell, tm + r.row * cell, cell - 1, cell - 1);
  }
  ctx.fillStyle = "#9a9aa6"; ctx.font = "10px Consolas, monospace"; ctx.textAlign = "center";
  for (let c = 0; c < nc; c++) ctx.fillText((c * 17).toString(), lm + c * cell + cell / 2, tm + nr * cell + 12);
  ctx.textAlign = "right";
  for (let r = 0; r < nr; r++) ctx.fillText((r * 17).toString(), lm - 5, tm + r * cell + cell / 2 + 3);
  ctx.textAlign = "center"; ctx.fillStyle = "#c9c9d1"; ctx.font = "600 11px 'Segoe UI', sans-serif";
  ctx.fillText("R (metallic) →", lm + (nc * cell) / 2, tm + nr * cell + 26);
  ctx.save(); ctx.translate(12, tm + (nr * cell) / 2); ctx.rotate(-Math.PI / 2);
  ctx.fillText("G (roughness) ↓", 0, 0); ctx.restore();
  // color scale
  const sx = lm + nc * cell + 18;
  for (let i = 0; i <= 100; i++) {
    const [cr, cg, cb] = viridis(1 - i / 100);
    ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
    ctx.fillRect(sx, tm + (i * (nr * cell - 1)) / 100, 14, nr * cell / 100 + 1);
  }
  ctx.fillStyle = "#9a9aa6"; ctx.font = "10px Consolas, monospace"; ctx.textAlign = "left";
  ctx.fillText(hi.toFixed(4), sx + 18, tm + 8);
  ctx.fillText(lo.toFixed(4), sx + 18, tm + nr * cell - 2);
  return canvas;
}

// ---- overlay diagnostic -----------------------------------------------------
function overlayCanvas(shot) {
  const img = shot.img;
  const scale = Math.min(1, 1100 / img.naturalWidth);
  const canvas = el("canvas", { class: "overlay-canvas" });
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const centers = projectedCellCenters(shot.corners, manifest);
  ctx.strokeStyle = "red"; ctx.lineWidth = 1;
  for (const [x, y] of centers) {
    const sx = x * scale, sy = y * scale;
    ctx.beginPath();
    ctx.moveTo(sx - 4, sy); ctx.lineTo(sx + 4, sy);
    ctx.moveTo(sx, sy - 4); ctx.lineTo(sx, sy + 4);
    ctx.stroke();
  }
  ctx.strokeStyle = "#7CFC00"; ctx.lineWidth = 1.2;
  ctx.beginPath();
  shot.corners.forEach(([x, y], i) => ctx[i ? "lineTo" : "moveTo"](x * scale, y * scale));
  ctx.closePath();
  ctx.stroke();
  return canvas;
}
