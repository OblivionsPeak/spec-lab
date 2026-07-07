#!/usr/bin/env python3
"""End-to-end synthetic test of the spec-lab pipeline.

No sim needed: generates the calibration set, renders fake "screenshots" of
the grid through a KNOWN transfer function (with an affine camera warp),
runs the real analyzer on them, and asserts the pipeline recovers both the
per-cell rendered values and the transfer function's exponents.

Run:  python test_pipeline.py
"""

import json
import math
import os
import shutil
import sys
import tempfile

import numpy as np
from PIL import Image, ImageDraw

import generate_calibration as gen
import analyze


# ---------------------------------------------------------------------------
# fake, known transfer function: for each single-channel sweep it reduces to
# lum = a + b * x^gamma, so the analyzer's fit should recover gamma.
# ---------------------------------------------------------------------------
TRUE_GAMMA = {"R": 1.7, "G": 0.8, "B": 1.2}


def _linear_to_srgb255(lin):
    lin = min(1.0, max(0.0, lin))
    if lin <= 0.0031308:
        s = lin * 12.92
    else:
        s = 1.055 * lin ** (1 / 2.4) - 0.055
    return int(round(s * 255.0))


def fake_transfer(spec, sun=1.0):
    """spec (R, G, B) 0..255 -> rendered gray 0..255 (sRGB-encoded).

    The power law is defined in LINEAR luminance — the same space the
    analyzer fits in — so the fitted gamma must recover TRUE_GAMMA.
    """
    m, r, b = (v / 255.0 for v in spec)
    lin = 0.06 + sun * (0.05 + 0.30 * m ** TRUE_GAMMA["R"]
                        - 0.15 * r ** TRUE_GAMMA["G"]
                        + 0.07 * b ** TRUE_GAMMA["B"])
    v = _linear_to_srgb255(lin)
    return (v, v, v)


def render_synthetic_screenshot(manifest, sweep, sun, out_path,
                                canvas=(1600, 1200), scale=0.55,
                                rot_deg=2.0, offset=(120, 60)):
    """Fill each grid cell with fake_transfer(spec), keep borders/fiducials,
    then warp texture -> screenshot with a known affine. Returns true grid
    corners (TL TR BR BL) in screenshot pixels."""
    # start from the real diffuse (furniture, fiducials, labels) and recolor cells
    tex = gen.make_diffuse().convert("RGB")
    draw = ImageDraw.Draw(tex)
    for cell in manifest["sweeps"][sweep]["cells"]:
        x0, y0, x1, y1 = gen.cell_rect(cell["row"], cell["col"])
        pad = 2  # keep grid lines
        draw.rectangle([x0 + pad, y0 + pad, x1 - 1 - pad, y1 - 1 - pad],
                       fill=fake_transfer(cell["spec"], sun))

    th = math.radians(rot_deg)
    c, s = math.cos(th), math.sin(th)
    # src -> dst affine: dst = scale * R @ src + offset
    def fwd(pt):
        x, y = pt
        return (scale * (c * x - s * y) + offset[0],
                scale * (s * x + c * y) + offset[1])
    # PIL wants dst -> src coefficients
    det = scale * scale
    a11, a12 = scale * c / det, scale * s / det      # inverse of scale*R
    a21, a22 = -scale * s / det, scale * c / det
    ox, oy = offset
    coeffs = (a11, a12, -(a11 * ox + a12 * oy),
              a21, a22, -(a21 * ox + a22 * oy))
    shot = Image.new("RGB", canvas, (24, 28, 34))
    warped = tex.transform(canvas, Image.AFFINE, coeffs, resample=Image.BILINEAR,
                           fillcolor=(24, 28, 34))
    # composite: transform fills whole canvas already (fillcolor outside texture)
    shot = warped
    shot.save(out_path)
    corners = [fwd(p) for p in manifest["grid"]["corners_tl_tr_br_bl"]]
    return corners


def approx(a, b, tol):
    return abs(a - b) <= tol


def main():
    tmp = tempfile.mkdtemp(prefix="spec-lab-test-")
    failures = []
    try:
        out_dir = os.path.join(tmp, "output")
        res_dir = os.path.join(tmp, "results")
        print(f"[1/5] generating calibration set -> {out_dir}")
        manifest = gen.generate(out_dir)

        # --- per-sweep: render 2 sun angles, analyze with known corners ------
        for sweep in ("R", "G", "B"):
            shots = []
            for tag, sun in (("sunA", 1.0), ("sunB", 0.55)):
                path = os.path.join(tmp, f"shot_{sweep}_{tag}.png")
                corners = render_synthetic_screenshot(manifest, sweep, sun, path)
                shots.append((tag, path, corners))
            rows, fits, csv_path, png_path = analyze.analyze_sweep(
                manifest, sweep, shots, res_dir, overlays=False)

            # 1) per-cell recovery: sampled sRGB must match fake_transfer
            worst = 0.0
            for r in rows:
                sun = 1.0 if r["shot"] == "sunA" else 0.55
                expect = fake_transfer((r["specR"], r["specG"], r["specB"]), sun)[0]
                err = abs(r["srgbR"] - expect)
                worst = max(worst, err)
            print(f"[2/5] sweep {sweep}: worst per-cell sample error = {worst:.2f}/255")
            if worst > 2.0:
                failures.append(f"sweep {sweep}: per-cell error {worst:.2f} > 2.0")

            # 2) curve fit recovers the true exponent
            for (sw, tag), (a, b, g, rmse) in fits.items():
                ok = approx(g, TRUE_GAMMA[sweep], 0.15)
                print(f"      fit {sw}/{tag}: gamma {g:.3f} (true {TRUE_GAMMA[sweep]}) "
                      f"rmse {rmse:.5f} {'OK' if ok else 'FAIL'}")
                if not ok:
                    failures.append(f"fit {sw}/{tag}: gamma {g:.3f} != {TRUE_GAMMA[sweep]}")
            for p in (csv_path, png_path):
                if not os.path.isfile(p) or os.path.getsize(p) == 0:
                    failures.append(f"missing output {p}")

        # --- RG matrix path (heatmap plot) ------------------------------------
        print("[3/5] RG matrix sweep")
        path = os.path.join(tmp, "shot_RG.png")
        corners = render_synthetic_screenshot(manifest, "RG", 1.0, path)
        rows, _, csv_path, png_path = analyze.analyze_sweep(
            manifest, "RG", [("noon", path, corners)], res_dir, overlays=False)
        worst = max(abs(r["srgbR"] - fake_transfer((r["specR"], r["specG"], r["specB"]))[0])
                    for r in rows)
        print(f"      worst per-cell error = {worst:.2f}/255")
        if worst > 2.0:
            failures.append(f"RG matrix: per-cell error {worst:.2f} > 2.0")

        # --- fiducial auto-detection ------------------------------------------
        print("[4/5] fiducial auto-detection")
        path = os.path.join(tmp, "shot_auto.png")
        true_corners = render_synthetic_screenshot(
            manifest, "R", 1.0, path, scale=0.5, rot_deg=0.0, offset=(90, 70))
        det = analyze.corners_auto(path, manifest)
        errs = [math.hypot(dx - tx, dy - ty)
                for (dx, dy), (tx, ty) in zip(det, true_corners)]
        print(f"      corner errors (px): {[round(e, 2) for e in errs]}")
        if max(errs) > 4.0:
            failures.append(f"auto-detect corner error {max(errs):.2f}px > 4.0")

        # --- CLI entry point ---------------------------------------------------
        print("[5/5] CLI smoke test (explicit corners)")
        cstr = " ".join(f"{x:.2f},{y:.2f}" for x, y in true_corners)
        rc = analyze.main(["--manifest", os.path.join(out_dir, "manifest.json"),
                           "--sweep", "R",
                           "--shot", f"cli={path}",
                           "--corners", "cli", cstr,
                           "--results", res_dir])
        if rc != 0:
            failures.append("CLI returned nonzero")
        overlay = os.path.join(res_dir, "R_cli_overlay.png")
        if not os.path.isfile(overlay):
            failures.append("CLI did not write overlay diagnostic")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    if failures:
        print("\nFAILED:")
        for f in failures:
            print("  -", f)
        return 1
    print("\nALL CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
