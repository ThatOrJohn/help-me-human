import { encode } from 'uqr';

const NS = 'http://www.w3.org/2000/svg';

/** Dark modules on a light square with a 4-module quiet zone. Built with createElementNS only. */
export function renderQR(url, label) {
  const { data } = encode(url, { ecc: 'M', border: 0 });
  const n = data.length, q = 4, size = n + q * 2;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('shape-rendering', 'crispEdges');
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', String(size)); bg.setAttribute('height', String(size)); bg.setAttribute('fill', '#ffffff');
  svg.append(bg);
  const path = document.createElementNS(NS, 'path');
  // one rect per dark module (as path subpaths keeps the DOM small)
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (data[y][x]) d += `M${x + q} ${y + q}h1v1h-1z`;
  path.setAttribute('d', d); path.setAttribute('fill', '#0B0F14');
  svg.append(path);
  return svg;
}
