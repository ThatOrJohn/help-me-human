# Help Me Human

Robotaxis drive real downtown Austin streets (Lamar to I-35, Lady Bird Lake to the Capitol) and get stuck in absurd ways. Players take tickets off a queue on their phones and pick one of three fixes. Good calls get the car moving; bad ones spread gridlock that the whole room watches on the projector.

Built on Supabase for the Supabase Hackathon:
- **Postgres runs the city.** `pg_cron` calls `sim.tick()` every second. It moves the cars, rolls for incidents, opens tickets and spreads jams.
- **Realtime broadcast from the database.** Each tick sends a compact snapshot, and every event is pushed as it happens, on the public `world` topic.
- **Anonymous auth.** Players type a callsign and start playing; nobody signs up.
- **Clients can only call functions.** RLS is on for every table and clients have no table grants.

## Surfaces
| URL | What |
|---|---|
| `/` | Player (phone or desktop): claim a ticket, read the car's camera feed, pick a fix |
| `/projector.html` | Big screen: live map, jams, leaderboard, event ticker. Add `?god=<key>` for playtest controls |
| (v2) | Ops dashboard |

## Run
```sh
npm install
cp .env.example .env.local   # Supabase URL + publishable key
npm run dev                  # phones on the same Wi-Fi can use the Network URL
```

Database changes live in `supabase/migrations/` and are applied with `supabase db push --remote`.

Tune the sim live (no deploy needed):
```sql
update public.world set stuck_rate = 0.004, decay_rate = 0.12;
```

Design notes are in `card.md`; the front-end interface is in `CONTRACT.md`.
