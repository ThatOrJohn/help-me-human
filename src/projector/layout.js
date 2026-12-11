// Grid -> screen mapping. Single place to change when the map becomes lat/lon based.
// Grid coords: x = col (west->east), y = row (south->north, row 0 = Cesar Chavez).
export const CAP_Z = 1.5;   // cells of room above the top row for Capitol grounds + labels
export const LAKE_Z = 1.25; // cells of room below row 0 for Lady Bird Lake

export function makeLayout(W, H, cols, rows) {
  const s = Math.min(Math.max(Math.min(W / 1440, H / 810), 0.55), 1.6);
  const padL = 130 * s, padR = 36 * s, padT = 64 * s, padB = 8 * s;
  const cell = Math.min((W - padL - padR) / (cols - 1), (H - padT - padB) / (rows - 1 + CAP_Z + LAKE_Z));
  const gridW = (cols - 1) * cell;
  const x0 = padL + (W - padL - padR - gridW) / 2;
  const totalH = (rows - 1 + CAP_Z + LAKE_Z) * cell;
  const yTop = padT + (H - padT - padB - totalH) / 2 + CAP_Z * cell; // screen y of the northernmost row
  // fractional grid coords -> CSS pixels
  const project = (gx, gy) => ({ x: x0 + gx * cell, y: yTop + (rows - 1 - gy) * cell });
  return { W, H, s, cell, x0, yTop, project, cols, rows };
}
