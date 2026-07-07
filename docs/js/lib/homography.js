// homography.js — 4-point plane homography (DLT), port of analyze.py.
// With exactly 4 correspondences the DLT system is exactly determined, so we
// solve the 8x8 linear system (h33 = 1) by Gaussian elimination with partial
// pivoting instead of an SVD — same H up to scale.

/** H (row-major 9-array) mapping each src [x, y] to dst [u, v]. */
export function homographyFromPoints(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solveLinear(A, b);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/** Apply homography to an array of [x, y] points. */
export function applyH(H, pts) {
  const out = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    const w = H[6] * x + H[7] * y + H[8];
    out[i] = [
      (H[0] * x + H[1] * y + H[2]) / w,
      (H[3] * x + H[4] * y + H[5]) / w,
    ];
  }
  return out;
}

/** Solve A x = b (n x n) via Gaussian elimination with partial pivoting. */
export function solveLinear(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    if (Math.abs(M[piv][col]) < 1e-12) throw new Error("degenerate correspondences");
    if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / M[col][col];
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const x = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = s / M[r][r];
  }
  return x;
}
