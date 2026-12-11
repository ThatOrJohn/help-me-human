# Help Me Human

Robotaxis drive real downtown Austin streets (Lamar to I-35, Lady Bird Lake to the Capitol) and keep getting stuck in absurd ways: a bat swarm the lidar thinks is a wall, a cone on the hood, a brisket the seat sensor thinks is a passenger. Players take tickets off a shared queue on their phones, look through the car's camera, and pick one of three fixes. A good call gets the car moving. A bad one spreads gridlock across the 3D city on the big screen while everyone watches.

**Live:** https://help-me-human.john-walley.workers.dev

## Pages
| Path | What |
|---|---|
| [`/`](https://help-me-human.john-walley.workers.dev/) | **Projector.** The 3D downtown map with live cars, jams and cascades, plus the leaderboard, event ticker and a QR code to join. Add `?god=<key>` for playtest controls, and `?time=day\|dusk\|night` to override the time of day. |
| [`/play`](https://help-me-human.john-walley.workers.dev/play) | **Player** (phone or desktop). You get a pet name and an animal avatar, claim a stuck car, read its camera feed, and pick a fix. |
| [`/ops`](https://help-me-human.john-walley.workers.dev/ops) | **Ops dashboard.** The Postgres work behind the game: tick timings, row churn, WAL, Realtime broadcasts, top statements, and an animated Sankey of how tickets flow through attempts. |

The old `/projector` link redirects to `/`. With `npm run dev`, use `/play.html` and `/ops.html`; the extensionless paths only work once deployed.

## How Supabase runs the game
The city is simulated inside Postgres. The browser pages only draw it and send player decisions.

- **Postgres as the game server.** `sim.tick()` is a PL/pgSQL function. Each second it moves 30 cars along real street routes, rolls for incidents, opens tickets, and grows, spreads and decays jams at every intersection. A tick takes about 10–20 ms.
- **pg_cron.** It runs the tick every second (`'1 seconds'`), changes the shift and resets the city daily at 4 am Central, and trims its own run log. Incidents are capped at 6 stuck cars plus 4 per player online, so a small group can keep up. With nobody online, the city runs in attract mode: extra stuck cars recover on their own, so visitors always find a living city.
- **Realtime Broadcast from the database.** Every tick calls `realtime.send()` to push a compact snapshot (car positions, jams, queue, leaderboard) on the public `world` topic. An `AFTER INSERT` trigger on `events` broadcasts every incident and outcome as it happens. The tick only broadcasts while someone is watching, and clients fall back to polling if broadcasts stall.
- **Anonymous sign-ins.** Players never type anything or create an account. `signInAnonymously()` gives each device a real auth user, and `join_shift()` hands out a generated identity like `funky-moonpie` with one of 16 avatars. Reroll keeps your score.
- **RPCs (Postgres functions via the Data API) as the only way in.** RLS is enabled on every table and clients have no table grants at all. They call functions instead: `claim_ticket`, `answer_ticket`, `join_shift`, `reroll_identity`, `world_snapshot`, `ops_stats`, `ops_flow`. Each one checks `auth.uid()` where it matters.
- **A work queue in SQL.** `claim_ticket()` takes the oldest open ticket with `FOR UPDATE SKIP LOCKED`. Each ticket goes to one player at a time, with a 25 s deadline before it goes back on the queue. Players who already failed a ticket get it last.
- **Postgres statistics for ops.** The ops dashboard reads `pg_stat_statements`, `pg_stat_user_tables`, `pg_stat_database`, `pg_stat_wal`, `pg_stat_activity`, `cron.job_run_details` and `realtime.messages` through a read-only function, then computes rates in the browser.
- **Live tuning.** Simulation knobs (incident rate, jam growth, spread, decay, U-turn patience, the stuck-car cap) are columns on the `world` row, so you can change them with one `UPDATE` and no deploy.
- **Supabase CLI migrations.** The schema, seed data, cron jobs and functions are all in `supabase/migrations/` and applied with `supabase db push --remote`.

## Run it
```sh
npm install
cp .env.example .env.local   # Supabase URL + publishable key
npm run dev                  # http://localhost:5173  (/, /play.html, /ops.html)
npm run deploy               # vite build + wrangler deploy (Cloudflare Worker with static assets)
```

`.env.production` holds the Supabase URL and the publishable key. Both are public by design (they ship in the browser bundle), so Cloudflare builds from GitHub need no extra settings.

Tune the sim live:
```sql
update public.world set stuck_rate = 0.004, decay_rate = 0.12, reroute_after = 6;
```

Regenerate the city geometry: `node scripts/fetch-downtown.mjs` writes `src/data/downtown.json`.

## Repo map
- `supabase/migrations/`: schema, simulation tick, RPCs, seed (streets, fleet, 25 scenarios), cron jobs
- `src/lib/`: Supabase client, live world feed with interpolation, avatars, sound effects
- `src/projector/`, `src/player/`, `src/ops/`: the three pages
- `src/data/downtown.json`: real downtown geometry for the 3D map
- `card.md`: game design card and playtest log. `CONTRACT.md`: the interface between the database and the pages.

## Data credits
- Building footprints and heights: City of Austin, *Building Footprints 2023* (PlanimetricsSurvey MapServer).
- Street positions, Lady Bird Lake and the Capitol footprint: © OpenStreetMap contributors, available under the Open Database License.
