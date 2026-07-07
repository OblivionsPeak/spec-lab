#!/usr/bin/env python3
"""Analyze in-sim screenshots of the spec-lab calibration grid.

For each screenshot: locate the grid (clicked corners, --corners, or fiducial
auto-detection), sample every swatch's rendered RGB, join against
manifest.json, and fit/plot response curves. Outputs CSV + PNG into results/.

Examples:
  # interactive corner clicking (click TL, TR, BR, BL of the grid outline):
  python analyze.py --manifest output/manifest.json --sweep R \
      --shot am10=shots/R_am10_sun.png --shot pm17=shots/R_pm17_sun.png

  # explicit corners (TLx,TLy TRx,TRy BRx,BRy BLx,BLy):
  python analyze.py --manifest output/manifest.json --sweep G \
      --shot noon=shots/G_noon.png \
      --corners noon "412,188 1502,201 1489,1290 401,1275"

  # fiducial auto-detection (best effort; verify the overlay it saves):
  python analyze.py --manifest output/manifest.json --sweep B \
      --shot am08=shots/B_am08.png --auto

Uses system Python + Pillow + numpy + matplotlib.
"""

import argparse
import csv
import json
import os
import sys

import numpy as np
from PIL import Image

import matplotlib
matplotlib.use("Agg")  # headless for plot output; interactive picking switches backends
import matplotlib.pyplot as plt


# --------------------------------------------------------------------------
# geometry
# --------------------------------------------------------------------------

def homography_from_points(src, dst):
    """3x3 homography mapping each src (x, y) to dst (x, y). 4 correspondences (DLT)."""
    A = []
    for (x, y), (u, v) in zip(src, dst):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y, -u])
        A.append([0, 0, 0, x, y, 1, -v * x, -v * y, -v])
    A = np.asarray(A, dtype=np.float64)
    _, _, vt = np.linalg.svd(A)
    H = vt[-1].reshape(3, 3)
    return H / H[2, 2]


def apply_h(H, pts):
    """Apply homography to an (N, 2) array of points."""
    pts = np.asarray(pts, dtype=np.float64)
    ones = np.ones((len(pts), 1))
    p = np.hstack([pts, ones]) @ H.T
    return p[:, :2] / p[:, 2:3]


def bilinear_sample(img, xy):
    """Bilinear-sample float image (H, W, C) at (N, 2) xy pixel coords."""
    h, w = img.shape[:2]
    x = np.clip(xy[:, 0], 0, w - 1.001)
    y = np.clip(xy[:, 1], 0, h - 1.001)
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = (x - x0)[:, None], (y - y0)[:, None]
    p00 = img[y0, x0]
    p01 = img[y0, x0 + 1]
    p10 = img[y0 + 1, x0]
    p11 = img[y0 + 1, x0 + 1]
    return (p00 * (1 - fx) * (1 - fy) + p01 * fx * (1 - fy)
            + p10 * (1 - fx) * fy + p11 * fx * fy)


# --------------------------------------------------------------------------
# corner acquisition
# --------------------------------------------------------------------------

def corners_interactive(image_path):
    """Let the user click TL, TR, BR, BL grid corners. Needs a GUI backend."""
    matplotlib.use("TkAgg", force=True)
    import matplotlib.pyplot as iplt
    img = Image.open(image_path).convert("RGB")
    fig, ax = iplt.subplots(figsize=(14, 9))
    ax.imshow(img)
    ax.set_title(f"{os.path.basename(image_path)} — click grid corners: TL, TR, BR, BL")
    pts = iplt.ginput(4, timeout=0)
    iplt.close(fig)
    if len(pts) != 4:
        raise SystemExit("Aborted: need exactly 4 corner clicks.")
    return [(float(x), float(y)) for x, y in pts]


def _fiducial_template(size):
    """Recreate the generator's nested-square fiducial at a given pixel size."""
    t = np.full((size, size), 0.0, dtype=np.float64)
    def sq(frac, val):
        s = max(1, int(round(size * frac)))
        o = (size - s) // 2
        t[o:o + s, o:o + s] = val
    sq(1.0, 0.0)
    sq(4.0 / 7.0, 1.0)
    sq(2.0 / 7.0, 0.0)
    return t


def _ncc_valid(gray, tmpl):
    """Normalized cross-correlation (valid mode) via FFT + integral images."""
    th, tw = tmpl.shape
    ih, iw = gray.shape
    if th > ih or tw > iw:
        return None
    t = tmpl - tmpl.mean()
    tnorm = np.sqrt((t * t).sum())
    if tnorm < 1e-9:
        return None
    fs = (ih + th - 1, iw + tw - 1)
    corr = np.fft.irfft2(np.fft.rfft2(gray, fs) * np.fft.rfft2(t[::-1, ::-1], fs), fs)
    corr = corr[th - 1:ih, tw - 1:iw]  # valid region, top-left aligned
    # local sums via integral image
    ii = np.pad(gray, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    ii2 = np.pad(gray * gray, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    def winsum(I):
        return (I[th:, tw:] - I[:-th, tw:] - I[th:, :-tw] + I[:-th, :-tw])
    n = th * tw
    var = winsum(ii2) - winsum(ii) ** 2 / n
    denom = np.sqrt(np.maximum(var, 1e-9)) * tnorm
    return corr / denom


def corners_auto(image_path, manifest):
    """Best-effort fiducial auto-detection. Returns grid corners TL TR BR BL.

    Multi-scale NCC against the nested-square fiducial; picks the best peak in
    each image quadrant, then maps the known texture-space grid corners through
    the homography fit to the four fiducial centers. Works for roughly
    fronto-parallel shots; verify the *_overlay.png it enables downstream.
    """
    img = np.asarray(Image.open(image_path).convert("L"), dtype=np.float64) / 255.0
    grid = manifest["grid"]
    fid_src = grid["fiducial_centers_tl_tr_br_bl"]
    fid_size = grid["fiducial_size"]
    ih, iw = img.shape

    best = {}  # quadrant -> (score, (x, y))
    for scale in np.arange(0.15, 1.30, 0.05):
        size = int(round(fid_size * scale))
        if size < 10:
            continue
        ncc = _ncc_valid(img, _fiducial_template(size))
        if ncc is None:
            continue
        half = size / 2.0
        for q, (ys, xs) in enumerate([(slice(0, (ih - size) // 2), slice(0, (iw - size) // 2)),
                                      (slice(0, (ih - size) // 2), slice((iw - size) // 2, None)),
                                      (slice((ih - size) // 2, None), slice((iw - size) // 2, None)),
                                      (slice((ih - size) // 2, None), slice(0, (iw - size) // 2))]):
            sub = ncc[ys, xs]
            if sub.size == 0:
                continue
            idx = np.unravel_index(np.argmax(sub), sub.shape)
            score = sub[idx]
            y = idx[0] + (ys.start or 0) + half
            x = idx[1] + (xs.start or 0) + half
            if q not in best or score > best[q][0]:
                best[q] = (score, (x, y))
    if len(best) != 4 or min(s for s, _ in best.values()) < 0.55:
        raise RuntimeError(
            f"Fiducial auto-detection not confident ({ {q: round(s, 2) for q, (s, _) in best.items()} }); "
            "re-run with --corners or interactive clicking.")
    # quadrant order 0..3 == TL TR BR BL by construction
    fid_dst = [best[q][1] for q in range(4)]
    H = homography_from_points(fid_src, fid_dst)
    return [tuple(p) for p in apply_h(H, grid["corners_tl_tr_br_bl"])]


# --------------------------------------------------------------------------
# sampling + colorimetry
# --------------------------------------------------------------------------

def srgb_to_linear(c):
    c = np.asarray(c, dtype=np.float64) / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_luminance(rgb255):
    lin = srgb_to_linear(rgb255)
    return lin[..., 0] * 0.2126 + lin[..., 1] * 0.7152 + lin[..., 2] * 0.0722


def sample_grid(image_path, corners, manifest, inner=0.30, sub=7):
    """Sample each cell's rendered sRGB (median over the projected cell center).

    corners: TL TR BR BL of the grid outline in screenshot pixels.
    inner:   fraction of the cell (centered) that gets sampled.
    Returns dict (row, col) -> np.array([R, G, B]) in 0..255 sRGB.
    """
    grid = manifest["grid"]
    rows, cols = grid["rows"], grid["cols"]
    unit = [(0, 0), (1, 0), (1, 1), (0, 1)]  # grid-space unit square TL TR BR BL
    H = homography_from_points(unit, corners)
    img = np.asarray(Image.open(image_path).convert("RGB"), dtype=np.float64)

    out = {}
    offs = np.linspace(-inner / 2, inner / 2, sub)
    du, dv = np.meshgrid(offs, offs)
    duv = np.stack([du.ravel(), dv.ravel()], axis=1)
    for r in range(rows):
        for c in range(cols):
            center = np.array([(c + 0.5) / cols, (r + 0.5) / rows])
            pts = center + duv * np.array([1.0 / cols, 1.0 / rows])  # spread within the cell
            xy = apply_h(H, pts)
            samples = bilinear_sample(img, xy)
            out[(r, c)] = np.median(samples, axis=0)
    return out


def save_overlay(image_path, corners, manifest, out_path):
    """Diagnostic: draw the projected sample points over the screenshot."""
    grid = manifest["grid"]
    rows, cols = grid["rows"], grid["cols"]
    H = homography_from_points([(0, 0), (1, 0), (1, 1), (0, 1)], corners)
    centers = np.array([[(c + 0.5) / cols, (r + 0.5) / rows]
                        for r in range(rows) for c in range(cols)])
    xy = apply_h(H, centers)
    img = Image.open(image_path).convert("RGB")
    fig, ax = plt.subplots(figsize=(12, 12 * img.height / img.width))
    ax.imshow(img)
    ax.scatter(xy[:, 0], xy[:, 1], s=6, c="red", marker="+")
    cs = np.array(corners + [corners[0]])
    ax.plot(cs[:, 0], cs[:, 1], "-", c="lime", lw=1)
    ax.set_axis_off()
    fig.savefig(out_path, dpi=110, bbox_inches="tight")
    plt.close(fig)


# --------------------------------------------------------------------------
# curve fitting
# --------------------------------------------------------------------------

def fit_gamma_curve(x, y):
    """Least-squares fit of y = a + b * x^gamma (x in 0..1). Returns (a, b, gamma, rmse)."""
    x = np.asarray(x, dtype=np.float64)
    y = np.asarray(y, dtype=np.float64)
    best = None
    grid = np.linspace(0.2, 5.0, 121)
    for _ in range(3):  # coarse-to-fine
        for g in grid:
            X = np.column_stack([np.ones_like(x), np.power(x, g)])
            coef, *_ = np.linalg.lstsq(X, y, rcond=None)
            resid = y - X @ coef
            rmse = float(np.sqrt(np.mean(resid ** 2)))
            if best is None or rmse < best[3]:
                best = (float(coef[0]), float(coef[1]), float(g), rmse)
        g0 = best[2]
        span = (grid[1] - grid[0]) * 2
        grid = np.linspace(max(0.05, g0 - span), g0 + span, 41)
    return best


# --------------------------------------------------------------------------
# per-sweep analysis
# --------------------------------------------------------------------------

SWEPT_AXIS = {"R": 0, "G": 1, "B": 2}


def analyze_sweep(manifest, sweep, shots, results_dir, exclude=(), overlays=True):
    """shots: list of (tag, image_path, corners). Writes CSV + plots; returns rows + fits."""
    os.makedirs(results_dir, exist_ok=True)
    cells = manifest["sweeps"][sweep]["cells"]
    exclude = set(exclude)
    rows_out = []
    fits = {}

    for tag, path, corners in shots:
        samples = sample_grid(path, corners, manifest)
        if overlays:
            save_overlay(path, corners, manifest,
                         os.path.join(results_dir, f"{sweep}_{tag}_overlay.png"))
        for cell in cells:
            key = (cell["row"], cell["col"])
            if cell["index"] in exclude:
                continue
            rgb = samples[key]
            lum = float(linear_luminance(rgb))
            chroma = float(rgb.max() - rgb.min())
            rows_out.append({"sweep": sweep, "shot": tag,
                             "row": cell["row"], "col": cell["col"], "index": cell["index"],
                             "specR": cell["spec"][0], "specG": cell["spec"][1],
                             "specB": cell["spec"][2],
                             "srgbR": round(float(rgb[0]), 2), "srgbG": round(float(rgb[1]), 2),
                             "srgbB": round(float(rgb[2]), 2),
                             "lum_linear": round(lum, 5), "chroma": round(chroma, 2)})

    csv_path = os.path.join(results_dir, f"{sweep}_data.csv")
    with open(csv_path, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows_out[0].keys()))
        w.writeheader()
        w.writerows(rows_out)

    # ---- plots -------------------------------------------------------------
    if sweep in SWEPT_AXIS:
        axis = SWEPT_AXIS[sweep]
        fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13, 5.5))
        for tag, _, _ in shots:
            pts = [r for r in rows_out if r["shot"] == tag]
            x = np.array([r[("specR", "specG", "specB")[axis]] for r in pts]) / 255.0
            lum = np.array([r["lum_linear"] for r in pts])
            ch = np.array([r["chroma"] for r in pts])
            a, b, g, rmse = fit_gamma_curve(x, lum)
            fits[(sweep, tag)] = (a, b, g, rmse)
            order = np.argsort(x)
            ax1.plot(x[order] * 255, lum[order], ".", ms=4, alpha=0.6)
            xs = np.linspace(0, 1, 200)
            ax1.plot(xs * 255, a + b * xs ** g, "-", lw=1.5,
                     label=f"{tag}: {a:.3f} + {b:.3f}·x^{g:.2f} (rmse {rmse:.4f})")
            ax2.plot(x[order] * 255, ch[order], ".-", ms=4, lw=0.8, label=tag)
        ax1.set_xlabel(f"spec {sweep} value")
        ax1.set_ylabel("rendered linear luminance")
        ax1.set_title(f"{sweep} sweep — luminance response")
        ax1.legend(fontsize=8)
        ax2.set_xlabel(f"spec {sweep} value")
        ax2.set_ylabel("chroma (max−min sRGB)")
        ax2.set_title("chroma response")
        ax2.legend(fontsize=8)
    else:  # RG matrix: luminance heatmap per shot
        n = len(shots)
        fig, axes = plt.subplots(1, n, figsize=(6 * n, 5.5), squeeze=False)
        rows_n, cols_n = manifest["grid"]["rows"], manifest["grid"]["cols"]
        for ax, (tag, _, _) in zip(axes[0], shots):
            m = np.full((rows_n, cols_n), np.nan)
            for r in rows_out:
                if r["shot"] == tag:
                    m[r["row"], r["col"]] = r["lum_linear"]
            im = ax.imshow(m, origin="upper", cmap="viridis")
            ax.set_xlabel("R (metallic) →")
            ax.set_ylabel("G (roughness) ↓")
            ax.set_title(f"RG matrix, {tag}")
            fig.colorbar(im, ax=ax, shrink=0.8)
    fig.tight_layout()
    png_path = os.path.join(results_dir, f"{sweep}_curves.png")
    fig.savefig(png_path, dpi=130)
    plt.close(fig)
    return rows_out, fits, csv_path, png_path


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def parse_corner_string(s):
    pts = s.replace(",", " ").split()
    if len(pts) != 8:
        raise argparse.ArgumentTypeError("corners need 8 numbers: TLx TLy TRx TRy BRx BRy BLx BLy")
    vals = [float(v) for v in pts]
    return [(vals[i], vals[i + 1]) for i in range(0, 8, 2)]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--sweep", required=True, choices=["R", "G", "B", "RG"])
    ap.add_argument("--shot", action="append", required=True, metavar="TAG=PATH",
                    help="screenshot, repeatable; TAG names the sun angle (e.g. am10=shots/x.png)")
    ap.add_argument("--corners", action="append", nargs=2, metavar=("TAG", "PTS"), default=[],
                    help='explicit grid corners for a shot: --corners am10 "x,y x,y x,y x,y" (TL TR BR BL)')
    ap.add_argument("--auto", action="store_true", help="auto-detect corners via fiducials")
    ap.add_argument("--exclude", default="", help="comma-separated cell indices to skip (off-panel cells)")
    ap.add_argument("--results", default="results")
    args = ap.parse_args(argv)

    with open(args.manifest, encoding="utf-8") as fh:
        manifest = json.load(fh)

    corner_map = {tag: parse_corner_string(pts) for tag, pts in args.corners}
    shots = []
    for spec in args.shot:
        tag, _, path = spec.partition("=")
        if not path:
            ap.error(f"--shot must be TAG=PATH, got {spec!r}")
        if tag in corner_map:
            corners = corner_map[tag]
        elif args.auto:
            print(f"[{tag}] auto-detecting fiducials in {path} ...")
            corners = corners_auto(path, manifest)
            print(f"[{tag}] grid corners: {[(round(x, 1), round(y, 1)) for x, y in corners]}")
        else:
            corners = corners_interactive(path)
        shots.append((tag, path, corners))

    exclude = [int(v) for v in args.exclude.split(",") if v.strip()]
    _, fits, csv_path, png_path = analyze_sweep(manifest, args.sweep, shots, args.results, exclude)
    print(f"Wrote {csv_path}\nWrote {png_path}")
    for (sweep, tag), (a, b, g, rmse) in fits.items():
        print(f"  fit [{sweep}/{tag}]: lum = {a:.4f} + {b:.4f} * x^{g:.3f}   (rmse {rmse:.5f})")
    print("Check the *_overlay.png files: sample crosses must sit inside swatches.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
