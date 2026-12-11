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
| **Identity** | Supabase anonymous sign-in + typed callsign |
| **Scenarios** | ~25 hand-authored Austin scenarios, each with a camera-view illustration, 3 choices, 1 correct, and a scripted outcome per choice |
| **Stack** | Supabase (Postgres, Realtime, anon auth, pg_cron) + static front end (Vite, guess) on Cloudflare Pages |
| **Art** | Austin gig-poster style, five flat inks, top-down city kit (guess) |
| **Not v1** | Ops dashboard, accounts, AI-generated scenarios, sound, progression |

## Gates
| Gate | Status | Evidence |
|---|---|---|
| 1 Toy | Untested | |
| 2 Failure | Untested | |
| 3+ | Untested | |

## Log
- 2026-12-10: Card drafted from the interview. Not built yet.
