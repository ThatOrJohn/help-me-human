# Help Me Human: design card

**Pitch:** An always-on fleet of robotaxis keeps getting stuck in absurd ways across real downtown Austin. Players are the remote helpers who get them moving. Wrong calls make things visibly, spectacularly worse.

| | |
|---|---|
| **Motivation root** | Power + Action/Destruction. Your tap moves a real car on the shared map; your bad call spreads gridlock everyone sees |
| **Toy** | Pick 1 of 3 choices → the car acts it out on the map within ~1s |
| **Best failure** | Gridlock cascade: a bad call jams the block, and the jam spreads to neighboring blocks until the downtown grid goes red |
| **Surfaces** | Player (phone/desktop: camera view, problem, 3 choices) · Projector/spectator (grid, cars, status, players, scores) · Ops (Sumo-style dashboard over the same DB) |
| **World** | Always-on. Cascades build while nobody helps; a daily "shift change" resets the city and the leaderboard |
| **Map** | Real downtown grid from OpenStreetMap (Congress, 6th, Rainey, Cesar Chavez, Lamar ↔ I-35), precomputed routes (guess on bounds) |
| **Sim** | Postgres tick via pg_cron (~1s): advance cars, roll stuck events, open tickets, spread jams. Clients interpolate between ticks |
| **Dispatch** | One ticket per player, claimed with `FOR UPDATE SKIP LOCKED`; timeout → reassign (timeout 20s, guess) |
| **Identity** | Supabase anonymous sign-in + auto pet name (burning-taco) + animal avatar, rerollable |
| **Scenarios** | ~25 hand-authored Austin scenarios, each with a camera-view illustration, 3 choices, 1 correct, and a scripted outcome per choice |
| **Stack** | Supabase (Postgres, Realtime, anon auth, pg_cron) + static Vite front end on a Cloudflare Worker (static assets) |
| **Art** | Dark remote-assistance console: slate map, status-colored cars, perception-feed camera view |
| **Not v1** | Ops dashboard, accounts, AI-generated scenarios, sound, progression |

## Gates
| Gate | Status | Evidence |
|---|---|---|
| 1 Toy | Pass (early) | John couldn't always tell the right answer, so he clicked around to see what each choice did on the projector. The consequences are the pull, not getting it right. |
| 2 Failure | Untested | |
| 3+ | Untested | |

## Log
- 2026-12-10: Card drafted from the interview.
- 2026-12-10 v1: Built and deployed (Cloudflare Worker + Supabase). Pet-name identities with animal avatars replaced typed callsigns. Camera view became the car's perception feed (wrong classifier boxes) with onlookers who multiply on each failed attempt. Ops dashboard still v2. Unattended city froze completely (0 of 30 driving) within the hour; eased jam knobs live (jammed_weight 0.1, spread 0.03, decay 0.1). Gates still Untested: John hasn't played yet.
- 2026-12-10 v1 playtest: John picked choices just to watch the projector react. Gate 1 leans Pass, with the projector as the payoff. Next: 3D downtown from City of Austin footprints, pill cars with night headlights, QR join, ops dashboard with ticket-flow Sankey, root URL = projector. Jammed cars now U-turn after 8s; the unattended fleet stays ~70% driving.
- 2026-12-10 v1.1: Submitted. Attract mode: stuck cars are capped at 6 + 4 per player online; with nobody online, extras self-recover so drop-in visitors see a living city. The projector QR is labelled "Play as a remote agent".
