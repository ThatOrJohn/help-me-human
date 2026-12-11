// Austin local time + approximate sun position (lat 30.27, lon -97.74).
const LAT = 30.27, LON = -97.74, D2R = Math.PI / 180;
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

/** Sun altitude in degrees right now in Austin. */
export function sunAltitude(date = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, Number(x.value)]));
  const h = p.hour + p.minute / 60 + p.second / 3600;
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const off = Math.round((localAsUtc - Math.floor(date.getTime() / 1000) * 1000) / 3.6e6); // -5 or -6
  const n = Math.round((Date.UTC(p.year, p.month - 1, p.day) - Date.UTC(p.year, 0, 0)) / 864e5);
  const B = (360 / 365) * (n - 81) * D2R;
  const eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B); // minutes
  const solar = h + (LON - 15 * off) / 15 + eot / 60;
  const decl = 23.44 * Math.sin(B) * D2R;
  const H = 15 * (solar - 12) * D2R;
  const sinAlt = Math.sin(LAT * D2R) * Math.sin(decl) + Math.cos(LAT * D2R) * Math.cos(decl) * Math.cos(H);
  return Math.asin(sinAlt) / D2R;
}

/** mode: 'day' | 'dusk' | 'night' | null (clock). */
export function skyState(mode) {
  const alt = mode === 'day' ? 50 : mode === 'dusk' ? 0 : mode === 'night' ? -30 : sunAltitude();
  return {
    alt,
    lum: ss(-6, 12, alt),                       // 0 night .. 1 day
    night: 1 - ss(-10, 8, alt),                 // lights-on factor
    warm: Math.exp(-(((alt - 1) / 7) ** 2)),    // dusk orange
    sunElev: Math.min(65, Math.max(10, alt)),
  };
}
