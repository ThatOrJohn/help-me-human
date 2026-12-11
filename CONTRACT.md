# Help Me Human: front-end contract

Read `card.md` for the game. This file is the interface between the database and every surface. **Don't change the database or `src/lib/*`; if the contract is missing something, say so in your report.**

## Look: remote-assistance console
Dark ops console, not a cartoon. All tokens live in `src/styles/tokens.css` (import it first in every page's CSS). Use the CSS variables; never hard-code new colors. Inter for UI text, JetBrains Mono (`.mono`) for readouts, IDs, timers, coordinates. Status must differ in **shape as well as color**:

| status | color var | map glyph |
|---|---|---|
| driving | `--driving` cyan | small rounded capsule pointing along `heading` |
| stuck | `--stuck` amber | capsule + pulsing ring + `!` badge |
| jammed | `--jammed` red | capsule, dimmed, with a short red bar across its nose |
| recovering | `--recovering` green | capsule + one expanding ring burst (2s) |

Jam heat per intersection uses `--jam-1`…`--jam-5` as a soft radial glow; 3+ means blocked.

## Modern web rules (every page)
- **Untrusted text.** Callsigns, scenario text, outcomes and every value from the DB or events are text, never markup: use `textContent`/`createElement`, or escape `& < > " '` before any HTML/SVG string. Canvas `fillText` is fine.
- **Semantic HTML.** Landmarks, real `<button>`/`<form>`/`<dialog>`/popover, labels, `lang`, viewport meta (`viewport-fit=cover`), `theme-color`, live regions for tickers and outcomes, `role="img"` + label on canvas/SVG pictures.
- **Layout.** Grid with `minmax(0,1fr)`, `min-width:0`, `clamp()`, container queries for components, logical properties, `dvh`/`svh` (never `100vh`), safe-area insets, `overflow-x:clip`, 44px targets, `:focus-visible`.
- **Color.** `tokens.css` variables only; tints with `color-mix(in oklch, …)`.
- **Motion.** Transform/opacity only, View Transitions for screen swaps (feature-detected), everything off under `prefers-reduced-motion`.
- **JS.** ES modules, no globals, `AbortController` for listeners/polls, pause work on `visibilitychange`, named `ResizeObserver`s, feature-detect Wake Lock / vibrate.

## Map geometry
16 columns × 11 rows of intersections. `node id = row * 16 + col`.
- col 0 Lamar Blvd → col 15 I-35 Frontage (west → east)
- row 0 Cesar Chavez St (Lady Bird Lake is just south of it) → row 10 11th St (Capitol just north)
- **North is up**: screen y = `(ROWS - 1 - row)`. `nodeXY(id)` in `src/lib/world.js` returns grid `{x: col, y: row}` with y increasing northward; flip it when drawing.
- Street names and `major` flags come from `world.static.streets` (`axis 'x'` = north-south street at that col, `'y'` = east-west street at that row).
- Landmarks to draw (schematic): Lady Bird Lake band below row 0; Capitol dome + grounds above row 10 centered on Congress Ave (col 8); Congress Ave bridge crossing the lake at col 8.
- Future: 3D buildings from public footprint data. Keep grid→screen mapping in one function so it can later become grid→lat/lon.

## Live data: `src/lib/world.js`
```js
import { connectWorld } from '../lib/world.js';
const world = await connectWorld({ onTick(snap) {}, onEvent(ev) {}, onStatus(s) {} });
world.carPositions(performance.now()) // [{id, name, x, y, heading, status, node}] interpolated, call every frame
world.snapshot                         // latest snapshot
world.static                           // {cols, rows, streets:[{axis,idx,name,major}], cars:[[id,name]]}
```
### Snapshot (every ~1s)
```
{ t: tick, ms, paused, shift, shift_at,
  c:  [[carId, fromNode, toNode, nextNode|-1, progress, speed, statusCode], ...],   // use carPositions() instead
  j:  [[nodeId, jam 1..5], ...],
  q:  { open, assigned },          // ticket queue
  lb: [[callsign, score, fixes, avatar], ...] top 8,
  on: players online (last 60s) }
```
### Events (pushed live; snapshot RPC also returns the last 20 as `events`)
`{ id, at, kind, car, node, ticket, who /*callsign|null*/, av /*avatar 0..15|null*/, data }`

| kind | data |
|---|---|
| `stuck` | `{title, slug, car, where}` a car just got stuck |
| `outcome` | `{effect: fix\|worse\|cascade, choice, outcome, title, car, points, secs, where}`; `who` = player |
| `timeout` | (player sat on a ticket too long; it went back on the queue) |
| `join` | a new player joined; `who` = callsign |
| `god_cascade` | `{where}` |
| `shift_change` | `{shift}` daily reset |

## Player RPCs (`rpc()` from `src/lib/supabase.js`)
Sign in anonymously first: `await supabase.auth.signInAnonymously()` (only if `supabase.auth.getSession()` has no session; the session persists in localStorage).

- `join_shift()` → `{callsign, avatar, score, fixes, fails}`. **No typing:** a new player gets a generated pet name like `burning-taco` and an avatar 0..15; a returning player (same anonymous session) gets their existing identity back. Call it on every boot.
- `reroll_identity()` → same shape, new random name + avatar, score kept.

## Avatars: `src/lib/avatars.js`
```js
import { avatarSVG, AVATARS } from '../lib/avatars.js';
avatarSVG(index, { size: 40, title: 'sleepy-armadillo' }) // -> SVGSVGElement (built with createElementNS; safe to append)
AVATARS // [{ key: 'bat', name: 'Bat' }, ...] 16 entries, index = avatar number
```
Out-of-range/null index renders a neutral placeholder. Each avatar is a round badge (its own background hue) with a flat animal face, legible at 20px.
- `claim_ticket()` → ticket or `null` (queue empty; retry every ~2s). Returns the same ticket while it is yours and unexpired.
  ```
  { id, car, car_id, node, where /*"Congress Ave & 6th St"*/, slug, title, problem,
    art: { props: [key], time: 'day'|'dusk'|'night' },
    choices: [{label, ruled_out}], attempts, expires_at, assigned_at,
    expires_in /* seconds left, server clock: use this for the countdown */ }
  ```
  `ruled_out` choices were already tried by someone else and failed; show them struck through and disabled. `attempts` > 0 means earlier helpers failed.
- `answer_ticket({p_ticket, p_choice /*0..2*/})` → `{effect, label, outcome, points, score, title, car}`. Errors (Postgres message in `err.message`): not yours anymore / expired / invalid choice.

## God controls (projector only, `?god=<key>` in URL)
`god({p_key, p_action, p_arg})`, actions: `stuck` (arg car id or null = random), `cascade` (arg node id or null), `clear`, `pause` (toggle), `rate` (arg = stuck rate ×1000; default 6), `shift`.

## Camera view
`src/player/camera.js` exports `renderCamera(container, ticket)` and owns the perception-feed art (see that lane's brief). The player screen just calls it. The feed shows the car's forward camera with its (wrong) classifier boxes, plus bystanders filming and laughing; the crowd grows with `ticket.attempts` (2 + 3 per failed attempt, max 14), seeded by `ticket.id` so a re-render looks the same.

## Files
| lane | owns |
|---|---|
| projector | `projector.html`, `src/projector/**` |
| player | `index.html`, `src/player/**` except `camera.js` |
| camera | `src/player/camera.js`, `src/player/camera.css`, `dev/camera.html` |
| avatars | `src/lib/avatars.js`, `dev/avatars.html` |
| shared (lead only) | `src/lib/**`, `src/styles/tokens.css`, `supabase/**`, `vite.config.js`, `package.json` |

Check: `npx vite build` must pass. `npm run dev` serves `/` (player) and `/projector.html`.
