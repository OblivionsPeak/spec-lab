# SHOOTING PROTOCOL — in-sim capture procedure

The goal of the shoot is to photograph every swatch of the calibration grid
under **known, repeatable lighting**, once per spec sweep, at several sun
angles. Follow this exactly so shots taken weeks apart remain comparable.

## 1. Car choice: NASCAR Super Late Model (fallback: NASCAR Truck)

Pick the **Super Late Model**. Justification:

- Its door/side panels are the largest, flattest, most nearly-planar paintable
  surfaces in the sim — essentially vertical sheet metal. Flatness matters
  because every swatch must see (approximately) the same surface normal, or
  the "one sun angle per screenshot" assumption breaks.
- Minimal baked-on sponsor/trim overlays intruding into the side template area.
- The side region occupies a large, contiguous, low-distortion area of the
  2048×2048 template, so the grid can be UV-mapped onto it with minimal warp.

Fallback: **NASCAR Truck Series truck** — the bed side + door is similarly flat
and huge. Avoid GT3/prototype cars: compound curvature everywhere.

**Template prep:** open the car's paint template (iRacing forum "Paint Templates"
post for the car) and note where the door panel sits in UV space. If the
calibration grid doesn't land fully on the flat panel, don't re-map the TGA —
instead plan to crop your analysis to the rows/columns that are on the panel,
or shoot both sides of the car (the grid appears on both). It is fine if some
grid cells fall on curved bodywork; `analyze.py` lets you exclude cells later.
For best results you can also scale/position the grid over the door region in
an editor, but keep cell geometry uniform if you do.

## 2. Files to install

With the sim **closed** (or before loading the session):

```
Documents\iRacing\paint\<car_folder>\car_<custid>.tga        ← output\diffuse_grid.tga (renamed)
Documents\iRacing\paint\<car_folder>\car_spec_<custid>.tga   ← ONE of the spec sweeps (renamed)
```

`<custid>` is your iRacing customer ID; `<car_folder>` e.g. `superlatemodel`.
Disable Trading Paints while shooting (it will overwrite your files).
You will do **four passes** — one per spec file (`spec_sweep_R`, `spec_sweep_G`,
`spec_sweep_B`, `spec_matrix_RG`) — repeating the same shot list each time.
The diffuse never changes. Between passes, swap the spec file and reload the
session (exiting to the sim UI and re-entering the car is the reliable way to
force a texture reload).

## 3. Session setup

- **Session type:** offline **Test Drive** (no other cars, no AI).
- **Track:** a wide, flat, open pit lane or apron with no overhead structures
  shading the car — Daytona International Speedway's apron or Charlotte's pit
  exit both work; any big oval you own is fine. What matters: level asphalt,
  open sky, no walls/catch fence casting shadows on the door panel, and the
  same track for every pass.
- **Weather (set before session start, keep identical for all passes):**
  - Skies: **Clear**
  - Wind: calm (irrelevant to light, but keeps flags/heat shimmer out)
  - Temperature: any fixed value — just reuse it
  - Time progression: **static / off** (do not let the sun move during a pass)
- **Date:** fix it (e.g. July 1) so sun elevation for a given clock time is
  reproducible across sessions.

## 4. Graphics settings (these change paint rendering — pin them)

Record your full `rendererDX11.ini` alongside the shots if possible. Minimum:

| Setting | Value | Why |
|---|---|---|
| HDR display output | **OFF** (SDR) | HDR screenshots capture in a different transfer curve; keep everything sRGB |
| Post-processing / "Sharpening" | OFF | Nonlinear per-pixel edits corrupt swatch values |
| Motion blur | OFF | — |
| Reflections: env map | **High/max, every frame** | Paint response includes environment reflection; low settings quantize it |
| Dynamic cubemaps for car | ON, max quality | Same |
| Shader detail | Max | Lower tiers use simplified paint shaders |
| Car texture quality | Max ("Hi-res cars") | Avoid mip-blurring the grid |
| Anisotropic filtering | 16x | Keep swatch edges clean at oblique angles |
| Anti-aliasing | 4x MSAA (not FXAA/TAA-style post AA if avoidable) | Post-AA smears edges; MSAA leaves flat interiors untouched |
| Gamma / brightness sliders | Defaults (note the values) | Part of the transfer function you're measuring — must not drift |

**Auto-exposure caveat:** the sim's tone mapping adapts to scene brightness.
Frame every shot the same way (same camera distance/FOV, similar sky fraction)
so exposure adaptation is comparable between shots. This is the biggest
uncontrolled variable in the whole experiment — consistency beats perfection.

## 5. Camera

- Park the car, engine off, on your chosen flat spot. **Do not move it again
  during the pass.**
- Enter the replay, open the camera tool (**Ctrl+F12**), pick a free/chase-free
  camera ("Scenic" or a custom camera).
- Position the camera **perpendicular to the door panel**, centered on the
  grid, far enough back that the whole grid is in frame with margin, then
  reduce FOV to ~25–35° (long lens ≈ less perspective distortion).
- The four grid corner markers must all be visible and unclipped.
- Save the camera (camera tool lets you save a custom camera set) so all four
  passes use the identical framing.

## 6. Shot list (per spec file)

Sun position is controlled two ways: **time of day** (elevation) and **car
heading relative to the sun** (azimuth). Since the car must not move mid-pass,
vary elevation via session time and shoot both sides of the car for two
azimuths per setup.

For each spec file, capture at these session times (clear skies, static time):

| Shot tag | Session time | Sun character |
|---|---|---|
| `am08` | 08:00 | low sun, grazing light |
| `am10` | 10:00 | mid elevation |
| `noon` | 12:30 | high sun, minimal directional term |
| `pm15` | 15:00 | mid, opposite azimuth |
| `pm17` | 17:00 | low, warm, strong directional |

At each time: one screenshot of the **sun-facing side** and one of the
**shaded side** of the car (the shaded side isolates ambient/env-map response
from the direct sun term). That's 10 screenshots per spec file, 40 total.

- Screenshot with iRacing's built-in capture (default **Alt+Print Screen**;
  set capture format to **PNG or BMP** in `app.ini` — never JPEG, compression
  artifacts destroy swatch means). Files land in `Documents\iRacing\screenshots\`.
- Name/sort them immediately: `R_am08_sun.png`, `R_am08_shade.png`, … the
  `analyze.py` CLI takes `tag=path` pairs, so any naming works, but future-you
  wants discipline.

To change session time without moving the car: leave the car parked, exit to
the session screen, change the time of day, and return — or run separate
sessions per time and re-park at the same spot (use pit stall markings to
reposition exactly).

## 7. Sanity checks before leaving the sim

- Zoom the camera into a few cells: cell `00` (top-left) vs cell `FF`
  (bottom-right) should look clearly different in every sweep. If the whole
  grid looks uniform, the spec map didn't load — re-check the filename/custid.
- Confirm no shadow (your own pit wall, spotter stand, flag stand) crosses any
  part of the grid in any shot.
- Confirm the grid labels are legible in the screenshot — if mip-blurred to
  mush, move the camera closer / raise texture quality.

## 8. Then

Run `analyze.py` per sweep — see README. Keep the raw screenshots forever;
they are the ground truth and re-analysis is free.
