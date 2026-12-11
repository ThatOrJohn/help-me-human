// THE single grid -> world mapping. Grid coords: x = col, y = row (fractional ok, row 0 = Cesar Chavez).
// World coords: meters, x = east along the grid, y = north along the grid (see CONTRACT "City data").
// Three.js scene coords are (x, height, -y), see toScene().

function lerpAxis(arr, g) {
  const n = arr.length - 1;
  if (g <= 0) return arr[0] + g * (arr[1] - arr[0]);
  if (g >= n) return arr[n] + (g - n) * (arr[n] - arr[n - 1]);
  const i = Math.floor(g);
  return arr[i] + (arr[i + 1] - arr[i]) * (g - i);
}

export function makeLayout(city) {
  const { cols, rows } = city;
  const COLS = cols.length, ROWS = rows.length;
  const gridToWorld = (gx, gy) => ({ x: lerpAxis(cols, gx), y: lerpAxis(rows, gy) });
  const nodeToWorld = (id) => gridToWorld(id % COLS, Math.floor(id / COLS));
  const nearestNode = (x, y) => {
    let best = 0, bd = Infinity;
    for (let id = 0; id < COLS * ROWS; id++) {
      const p = nodeToWorld(id), d = Math.hypot(p.x - x, p.y - y);
      if (d < bd) { bd = d; best = id; }
    }
    return { id: best, dist: bd };
  };
  return { cols, rows, COLS, ROWS, gridToWorld, nodeToWorld, nearestNode };
}

/** world meters (x east, y north) + height -> [x, h, z] for Three.js */
export const toScene = (x, y, h = 0) => [x, h, -y];
