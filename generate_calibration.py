#!/usr/bin/env python3
"""Generate the spec-lab calibration livery set.

Outputs (into --out, default ./output):
  diffuse_grid.tga    2048x2048 32-bit diffuse: 16x16 uniform mid-gray swatches,
                      high-contrast cell borders, corner fiducials, hex labels.
  spec_sweep_R.tga    R steps 0..255 (one value per cell), G=128, B=255.
  spec_sweep_G.tga    G steps 0..255, R=0, B=255.
  spec_sweep_B.tga    B steps 0..255, R=0, G=128.
  spec_matrix_RG.tga  R = column * 17, G = row * 17, B=255 (interaction sweep).
  manifest.json       grid geometry + per-cell spec RGB for every sweep.

Channel semantics (see NOTES.md for sources): R = metallic, G = roughness
(0 = smooth), B = clearcoat, A = specular mask (kept at 255 everywhere).

Uses system Python + Pillow + numpy only.
"""

import argparse
import json
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

# ---- geometry constants (also written into the manifest) --------------------
IMG = 2048          # texture size (iRacing paint dimension)
MARGIN = 64         # px margin around the grid (labels + fiducials live here)
GRID = 16           # 16x16 = 256 swatches
CELL = (IMG - 2 * MARGIN) // GRID   # 120 px
BORDER = 4          # px black grid line half-width... full line width per edge

SWATCH_GRAY = 160   # diffuse swatch fill (light enough that metallic darkening reads)
MARGIN_GRAY = 40    # margin background
BORDER_SPEC = (0, 128, 255)   # spec value under grid lines / margin: plain gloss reference

FIDUCIAL = 56       # outer size of nested-square fiducial
FID_INSET = 4       # px from image corner

BASELINE = {"R": {"fixed": {"G": 128, "B": 255}},
            "G": {"fixed": {"R": 0, "B": 255}},
            "B": {"fixed": {"R": 0, "G": 128}}}


def cell_rect(row, col):
    """Pixel rect (x0, y0, x1, y1) of a cell, exclusive of nothing (full cell)."""
    x0 = MARGIN + col * CELL
    y0 = MARGIN + row * CELL
    return x0, y0, x0 + CELL, y0 + CELL


def grid_corners():
    """Outer corners of the grid area, TL TR BR BL, in texture pixels."""
    lo, hi = MARGIN, MARGIN + GRID * CELL
    return [(lo, lo), (hi, lo), (hi, hi), (lo, hi)]


def fiducial_centers():
    """Centers of the four corner fiducials, TL TR BR BL."""
    c = FID_INSET + FIDUCIAL / 2.0
    f = IMG - FID_INSET - FIDUCIAL / 2.0
    return [(c, c), (f, c), (f, f), (c, f)]


def _draw_fiducial(draw, cx, cy):
    """Nested black/white/black squares — high-contrast, scale-detectable."""
    for size, val in ((FIDUCIAL, 0), (FIDUCIAL * 4 // 7, 255), (FIDUCIAL * 2 // 7, 0)):
        h = size / 2.0
        draw.rectangle([cx - h, cy - h, cx + h - 1, cy + h - 1], fill=(val, val, val, 255))


def _font(size):
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # very old Pillow
        return ImageFont.load_default()


def _draw_grid_furniture(img, label=True):
    """Borders, fiducials, and labels shared by diffuse map rendering."""
    draw = ImageDraw.Draw(img)
    lo, hi = MARGIN, MARGIN + GRID * CELL
    # grid lines (black) + double outer border (black outside, white inside)
    for i in range(GRID + 1):
        p = MARGIN + i * CELL
        draw.rectangle([p - BORDER // 2, lo, p + BORDER // 2 - 1, hi - 1], fill=(0, 0, 0, 255))
        draw.rectangle([lo, p - BORDER // 2, hi - 1, p + BORDER // 2 - 1], fill=(0, 0, 0, 255))
    draw.rectangle([lo - 6, lo - 6, hi + 5, hi + 5], outline=(0, 0, 0, 255), width=4)
    draw.rectangle([lo - 2, lo - 2, hi + 1, hi + 1], outline=(255, 255, 255, 255), width=2)
    for cx, cy in fiducial_centers():
        _draw_fiducial(draw, cx, cy)
    if label:
        f_big = _font(34)
        f_small = _font(20)
        for i in range(GRID):
            hx = f"{i:X}"
            mid = MARGIN + i * CELL + CELL // 2
            draw.text((mid, MARGIN // 2), hx, fill=(255, 255, 255, 255), font=f_big, anchor="mm")          # top cols
            draw.text((mid, IMG - MARGIN // 2), hx, fill=(255, 255, 255, 255), font=f_big, anchor="mm")    # bottom cols
            draw.text((MARGIN // 2, mid), hx, fill=(255, 255, 255, 255), font=f_big, anchor="mm")          # left rows
            draw.text((IMG - MARGIN // 2, mid), hx, fill=(255, 255, 255, 255), font=f_big, anchor="mm")    # right rows
        # per-cell index (hex, top-left inside cell — sampling only uses the cell center)
        for row in range(GRID):
            for col in range(GRID):
                x0, y0, _, _ = cell_rect(row, col)
                draw.text((x0 + 8, y0 + 6), f"{row * GRID + col:02X}",
                          fill=(90, 90, 90, 255), font=f_small)


def make_diffuse():
    img = Image.new("RGBA", (IMG, IMG), (MARGIN_GRAY, MARGIN_GRAY, MARGIN_GRAY, 255))
    draw = ImageDraw.Draw(img)
    g = SWATCH_GRAY
    for row in range(GRID):
        for col in range(GRID):
            x0, y0, x1, y1 = cell_rect(row, col)
            draw.rectangle([x0, y0, x1 - 1, y1 - 1], fill=(g, g, g, 255))
    _draw_grid_furniture(img)
    return img


def sweep_spec_value(sweep, row, col):
    """Spec (R, G, B) for a cell in a given sweep."""
    idx = row * GRID + col
    if sweep in ("R", "G", "B"):
        fixed = BASELINE[sweep]["fixed"]
        vals = {sweep: idx}
        vals.update(fixed)
        return (vals["R"], vals["G"], vals["B"])
    if sweep == "RG":
        return (col * 17, row * 17, 255)
    raise ValueError(sweep)


def make_spec(sweep):
    arr = np.zeros((IMG, IMG, 4), dtype=np.uint8)
    arr[:, :, 0], arr[:, :, 1], arr[:, :, 2] = BORDER_SPEC
    arr[:, :, 3] = 255
    for row in range(GRID):
        for col in range(GRID):
            r, g, b = sweep_spec_value(sweep, row, col)
            x0, y0, x1, y1 = cell_rect(row, col)
            arr[y0:y1, x0:x1, 0] = r
            arr[y0:y1, x0:x1, 1] = g
            arr[y0:y1, x0:x1, 2] = b
    return Image.fromarray(arr, "RGBA")


def build_manifest(files):
    sweeps = {}
    for sweep, fname in files.items():
        cells = []
        for row in range(GRID):
            for col in range(GRID):
                r, g, b = sweep_spec_value(sweep, row, col)
                cells.append({"row": row, "col": col, "index": row * GRID + col,
                              "spec": [r, g, b]})
        sweeps[sweep] = {"file": fname, "cells": cells}
    return {
        "format": "spec-lab/1",
        "channel_semantics": {"R": "metallic (0=dielectric, 255=metal)",
                              "G": "roughness (0=smooth, 255=rough)",
                              "B": "clearcoat (per iRacing docs; empirically TBD)",
                              "A": "specular mask (255 everywhere in this set)"},
        "grid": {"image_size": IMG, "margin": MARGIN, "rows": GRID, "cols": GRID,
                 "cell": CELL, "border": BORDER,
                 "corners_tl_tr_br_bl": grid_corners(),
                 "fiducial_centers_tl_tr_br_bl": fiducial_centers(),
                 "fiducial_size": FIDUCIAL},
        "diffuse": {"file": "diffuse_grid.tga", "swatch_gray": SWATCH_GRAY,
                    "margin_gray": MARGIN_GRAY},
        "border_spec": list(BORDER_SPEC),
        "sweeps": sweeps,
    }


def generate(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    make_diffuse().save(os.path.join(out_dir, "diffuse_grid.tga"))
    files = {"R": "spec_sweep_R.tga", "G": "spec_sweep_G.tga",
             "B": "spec_sweep_B.tga", "RG": "spec_matrix_RG.tga"}
    for sweep, fname in files.items():
        make_spec(sweep).save(os.path.join(out_dir, fname))
    manifest = build_manifest(files)
    with open(os.path.join(out_dir, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2)
    return manifest


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", default="output", help="output directory (default: ./output)")
    args = ap.parse_args()
    generate(args.out)
    print(f"Wrote diffuse_grid.tga, 4 spec sweeps, and manifest.json to {args.out}/")
    print("Install as car_<custid>.tga + car_spec_<custid>.tga — see SHOOTING_PROTOCOL.md")


if __name__ == "__main__":
    main()
