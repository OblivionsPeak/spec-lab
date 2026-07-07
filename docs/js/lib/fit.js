// fit.js — response-curve fitting, port of analyze.py's fit_gamma_curve.
// Least-squares fit of y = a + b * x^gamma (x in 0..1): grid search over gamma
// with closed-form a, b per gamma (2-parameter linear least squares), refined
// coarse-to-fine exactly like the Python version.

import { linspace } from "./sampling.js";

/** Closed-form least squares of y = a + b*t. Returns [a, b] (minimum-norm on degenerate t). */
function lstsq2(t, y) {
  const n = t.length;
  let st = 0, stt = 0, sy = 0, sty = 0;
  for (let i = 0; i < n; i++) {
    st += t[i]; stt += t[i] * t[i]; sy += y[i]; sty += t[i] * y[i];
  }
  const det = n * stt - st * st;
  if (Math.abs(det) < 1e-12 * Math.max(1, n * stt)) {
    // t is (nearly) constant: split between a and b like lstsq's pseudo-inverse would
    const tm = st / n, ym = sy / n;
    const d = 1 + tm * tm;
    return [ym / d, (ym * tm) / d];
  }
  return [(stt * sy - st * sty) / det, (n * sty - st * sy) / det];
}

/**
 * Fit y = a + b * x^gamma. x, y: arrays; x in 0..1.
 * Returns { a, b, gamma, rmse }.
 */
export function fitGammaCurve(x, y) {
  let best = null;
  let grid = linspace(0.2, 5.0, 121);
  for (let round = 0; round < 3; round++) {
    for (const g of grid) {
      const t = x.map((v) => Math.pow(v, g));
      const [a, b] = lstsq2(t, y);
      let sse = 0;
      for (let i = 0; i < x.length; i++) {
        const r = y[i] - (a + b * t[i]);
        sse += r * r;
      }
      const rmse = Math.sqrt(sse / x.length);
      if (best === null || rmse < best.rmse) best = { a, b, gamma: g, rmse };
    }
    const span = (grid[1] - grid[0]) * 2;
    grid = linspace(Math.max(0.05, best.gamma - span), best.gamma + span, 41);
  }
  return best;
}
