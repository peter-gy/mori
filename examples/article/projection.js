/** Four-dimensional linear transforms and orthographic tesseract rendering. @module */
/** Coordinate axes in matrix order. */
export const axes = ["x", "y", "z", "w"];
/** Edge colors by coordinate axis. */
export const colors = ["#265f9c", "#ba541d", "#087773", "#7b4ca0"];
const vertices = Array.from({ length: 16 }, (_, index) =>
  axes.map((_, bit) => (index & (1 << bit) ? 1 : -1)),
);
/** The 4 × 4 identity transform. */
export const identity = () =>
  axes.map((_, row) => axes.map((_, col) => Number(row === col)));

/** Rotate transformed points in the chosen plane, preserving any existing shear. */
export function turn(matrix, first, second, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return matrix.map((row, i) => {
    if (i === first) {
      return row.map((v, j) => c * v - s * matrix[second][j]);
    }
    if (i === second) {
      return row.map((v, j) => c * v + s * matrix[first][j]);
    }
    return row;
  });
}

function project(matrix, camera) {
  const yaw = (camera * Math.PI) / 180;
  const points = vertices.map((vertex) => {
    const [x, y, z, w] = matrix.map((row) =>
      row.reduce((sum, v, i) => sum + v * vertex[i], 0),
    );
    const depth = z * Math.cos(yaw) - x * Math.sin(yaw);
    return [x * Math.cos(yaw) + z * Math.sin(yaw), -(y * 0.94 + depth * 0.34), w];
  });
  const scale =
    125 / Math.max(1.75, ...points.flatMap(([x, y]) => [Math.abs(x), Math.abs(y)]));
  return points.map(([x, y, w]) => [200 + x * scale, 145 + y * scale, w]);
}

/** Draws the transformed hypercube through a camera with azimuth in degrees. */
export function draw(context, matrix, camera) {
  const points = project(matrix, camera);
  context.clearRect(0, 0, 400, 290);
  context.lineWidth = 2;
  for (const [id, [x, y, w]] of points.entries()) {
    for (const [axis, color] of colors.entries()) {
      const end = id ^ (1 << axis);
      if (end <= id) {
        continue;
      }
      const [ex, ey, ew] = points[end];
      context.strokeStyle = color;
      context.globalAlpha = Math.max(0.38, Math.min(0.96, 0.67 + (w + ew) * 0.08));
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(ex, ey);
      context.stroke();
    }
  }
  context.globalAlpha = 1;
}
