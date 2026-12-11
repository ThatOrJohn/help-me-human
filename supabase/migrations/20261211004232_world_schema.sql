-- Help Me Human: world schema, simulation tick, player RPCs.
-- Clients get NO table grants. Everything goes through RPCs (public schema)
-- or Realtime broadcasts sent from the database on the public topic 'world'.

create extension if not exists pg_cron with schema pg_catalog;

create schema if not exists sim;
revoke all on schema sim from public, anon, authenticated;

-- ───────────────────────── tables ─────────────────────────

-- Singleton world state + live-tunable sim knobs (ops can tweak with SQL).
create table public.world (
  id               boolean primary key default true check (id),
  tick             bigint      not null default 0,
  paused           boolean     not null default false,
  shift_no         int         not null default 1,
  shift_started_at timestamptz not null default now(),
  last_tick_at     timestamptz,
  last_tick_ms     real,
  last_viewer_at   timestamptz,
  stuck_rate       real        not null default 0.006,  -- per driving car per tick, at full staffing
  grow_rate        real        not null default 0.05,   -- jam growth per unit of pressure per tick
  jammed_weight    real        not null default 0.3,    -- pressure a waiting car adds
  spread_rate      real        not null default 0.04,   -- chance a jam>=4 node bumps each neighbor
  decay_rate       real        not null default 0.08,   -- chance an unblocked node clears one level
  jam_block        smallint    not null default 3,      -- jam level that stops traffic
  answer_seconds   smallint    not null default 25
);

-- Downtown Austin grid. axis 'x' = north-south street at column idx,
-- axis 'y' = east-west street at row idx (0 = Cesar Chavez, south).
create table public.streets (
  axis  char(1)  not null check (axis in ('x','y')),
  idx   smallint not null,
  name  text     not null,
  major boolean  not null default false,
  primary key (axis, idx)
);

-- One row per intersection. id = row * 16 + col.
create table public.intersections (
  id     smallint primary key,
  col    smallint not null check (col between 0 and 15),
  "row"  smallint not null check ("row" between 0 and 10),
  jam    smallint not null default 0 check (jam between 0 and 5),
  jam_at timestamptz,
  unique (col, "row")
);

create table public.cars (
  id        smallint primary key,
  name      text       not null,
  status    text       not null default 'driving'
            check (status in ('driving','stuck','jammed','recovering')),
  status_at timestamptz not null default now(),
  route     smallint[] not null,        -- intersection ids
  leg       smallint   not null default 0, -- driving route[leg+1] -> route[leg+2] (1-based arrays)
  progress  real       not null default 0, -- 0..1 along the current leg
  speed     real       not null default 0.33, -- legs per second
  trips     int        not null default 0
);

create table public.scenarios (
  id      smallint primary key,
  slug    text  not null unique,
  title   text  not null,
  problem text  not null,
  near    text  not null default 'any',  -- any|river|bridge|sixth|congress|capitol|rainey|lamar
  art     jsonb not null default '{}',
  choices jsonb not null check (jsonb_typeof(choices) = 'array' and jsonb_array_length(choices) = 3)
);

create table public.players (
  id         uuid primary key references auth.users (id) on delete cascade,
  callsign   text not null check (char_length(callsign) between 2 and 16),
  score      int  not null default 0,
  fixes      int  not null default 0,
  fails      int  not null default 0,
  cascades   int  not null default 0,
  last_seen  timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index players_score_idx on public.players (score desc);
create index players_last_seen_idx on public.players (last_seen);

create table public.tickets (
  id          bigint generated always as identity primary key,
  car_id      smallint not null references public.cars (id),
  scenario_id smallint not null references public.scenarios (id),
  node_id     smallint not null references public.intersections (id),
  status      text not null default 'open'
              check (status in ('open','assigned','resolved','abandoned')),
  assigned_to uuid references public.players (id) on delete set null,
  assigned_at timestamptz,
  expires_at  timestamptz,
  attempts    smallint   not null default 0,
  ruled_out   smallint[] not null default '{}',
  failed_by   uuid[]     not null default '{}',
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.players (id) on delete set null
);
create index tickets_open_idx     on public.tickets (created_at) where status = 'open';
create index tickets_assigned_idx on public.tickets (assigned_to) where status = 'assigned';
create index tickets_car_idx      on public.tickets (car_id);
create index tickets_scenario_idx on public.tickets (scenario_id);
create index tickets_node_idx     on public.tickets (node_id);
create index tickets_resolved_by_idx on public.tickets (resolved_by);
create index tickets_created_idx  on public.tickets (created_at);

-- Append-only log. Feeds the projector ticker now and the ops dashboard later.
create table public.events (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  kind      text not null,
  car_id    smallint,
  ticket_id bigint,
  player_id uuid,
  node_id   smallint,
  data      jsonb not null default '{}'
);
create index events_at_idx   on public.events (at desc);
create index events_kind_idx on public.events (kind, at desc);

create table public.shifts (
  no         int primary key,
  started_at timestamptz not null,
  ended_at   timestamptz not null,
  top        jsonb not null default '[]',
  stats      jsonb not null default '{}'
);

create table sim.secrets (
  name  text primary key,
  value text not null
);

-- Lock everything down: RLS on, no client grants. Access is via RPCs only.
alter table public.world         enable row level security;
alter table public.streets       enable row level security;
alter table public.intersections enable row level security;
alter table public.cars          enable row level security;
alter table public.scenarios     enable row level security;
alter table public.players       enable row level security;
alter table public.tickets       enable row level security;
alter table public.events        enable row level security;
alter table public.shifts        enable row level security;
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- ───────────────────────── sim helpers ─────────────────────────

create or replace function sim.make_route(p_start smallint)
returns smallint[] language plpgsql volatile set search_path = '' as $$
declare
  sc int := p_start % 16;  sr int := p_start / 16;
  dc int;  dr int;  c int := sc;  r int := sr;
  route smallint[] := array[p_start];
begin
  loop
    dc := floor(random() * 16)::int;
    dr := floor(random() * 11)::int;
    exit when abs(dc - sc) + abs(dr - sr) >= 6;
  end loop;
  if random() < 0.5 then
    while c <> dc loop c := c + case when dc > c then 1 else -1 end; route := route || (r * 16 + c)::smallint; end loop;
    while r <> dr loop r := r + case when dr > r then 1 else -1 end; route := route || (r * 16 + c)::smallint; end loop;
  else
    while r <> dr loop r := r + case when dr > r then 1 else -1 end; route := route || (r * 16 + c)::smallint; end loop;
    while c <> dc loop c := c + case when dc > c then 1 else -1 end; route := route || (r * 16 + c)::smallint; end loop;
  end if;
  return route;
end $$;

create or replace function sim.node_tags(p_node smallint)
returns text[] language sql immutable set search_path = '' as $$
  select array_remove(array[
    'any',
    case when r = 0 then 'river' end,
    case when r <= 1 and c between 7 and 9 then 'bridge' end,
    case when r = 5 or (r between 4 and 6 and c between 9 and 13) then 'sixth' end,
    case when c = 8 then 'congress' end,
    case when r >= 9 and c between 6 and 10 then 'capitol' end,
    case when c >= 12 and r <= 2 then 'rainey' end,
    case when c <= 1 then 'lamar' end
  ], null)
  from (select p_node % 16 as c, p_node / 16 as r) x
$$;

create or replace function sim.cross_streets(p_node smallint)
returns text language sql stable set search_path = '' as $$
  select (select name from public.streets where axis = 'x' and idx = p_node % 16)
      || ' & ' ||
         (select name from public.streets where axis = 'y' and idx = p_node / 16)
$$;

-- Raise jam at a node (and optionally its 4 neighbors), capped at 5.
create or replace function sim.bump_jam(p_node smallint, p_amount int, p_neighbors int default 0)
returns void language sql set search_path = '' as $$
  update public.intersections n
     set jam = least(5, greatest(0, n.jam + case when n.id = p_node then p_amount else p_neighbors end)),
         jam_at = now()
   where n.id = p_node
      or (p_neighbors <> 0 and abs(n.col - p_node % 16) + abs(n."row" - p_node / 16) = 1)
$$;

-- A car gets stuck: open a ticket with a scenario that fits where it is.
create or replace function sim.open_ticket(p_car smallint)
returns bigint language plpgsql set search_path = '' as $$
declare
  v_car  public.cars;
  v_node smallint;
  v_tags text[];
  v_scn  public.scenarios;
  v_tid  bigint;
begin
  select * into v_car from public.cars where id = p_car for update;
  if not found or v_car.status not in ('driving','jammed') then return null; end if;
  v_node := v_car.route[v_car.leg + 2];
  v_tags := sim.node_tags(v_node);

  -- 60%: a scenario specific to this part of town, if any. Prefer ones not already live.
  if random() < 0.6 then
    select s.* into v_scn from public.scenarios s
     where s.near <> 'any' and s.near = any (v_tags)
     order by exists (select 1 from public.tickets t where t.scenario_id = s.id and t.status in ('open','assigned')), random()
     limit 1;
  end if;
  if v_scn.id is null then
    select s.* into v_scn from public.scenarios s
     where s.near = 'any'
     order by exists (select 1 from public.tickets t where t.scenario_id = s.id and t.status in ('open','assigned')), random()
     limit 1;
  end if;

  update public.cars set status = 'stuck', status_at = now() where id = p_car;
  insert into public.tickets (car_id, scenario_id, node_id)
  values (p_car, v_scn.id, v_node) returning id into v_tid;
  update public.intersections set jam = greatest(jam, 1), jam_at = now() where id = v_node;
  insert into public.events (kind, car_id, ticket_id, node_id, data)
  values ('stuck', p_car, v_tid, v_node,
          jsonb_build_object('title', v_scn.title, 'slug', v_scn.slug, 'car', v_car.name, 'where', sim.cross_streets(v_node)));
  return v_tid;
end $$;

-- Compact world snapshot, broadcast every tick.
--   c:  [car id, from node, to node, next node | -1, progress, speed, status 0 drive/1 stuck/2 jammed/3 recovering]
--   j:  [node id, jam] for jam > 0
--   lb: [callsign, score, fixes] top 8
create or replace function sim.snapshot()
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    't',  w.tick,
    'ms', (extract(epoch from now()) * 1000)::bigint,
    'paused', w.paused,
    'shift', w.shift_no,
    'shift_at', w.shift_started_at,
    'c', (select coalesce(jsonb_agg(jsonb_build_array(
             c.id, c.route[c.leg + 1], c.route[c.leg + 2], coalesce(c.route[c.leg + 3], -1),
             round(c.progress::numeric, 3), round(c.speed::numeric, 3),
             case c.status when 'driving' then 0 when 'stuck' then 1 when 'jammed' then 2 else 3 end)
           order by c.id), '[]') from public.cars c),
    'j', (select coalesce(jsonb_agg(jsonb_build_array(i.id, i.jam) order by i.id), '[]')
            from public.intersections i where i.jam > 0),
    'q', (select jsonb_build_object(
             'open',     count(*) filter (where t.status = 'open'),
             'assigned', count(*) filter (where t.status = 'assigned'))
            from public.tickets t where t.status in ('open','assigned')),
    'lb', (select coalesce(jsonb_agg(jsonb_build_array(p.callsign, p.score, p.fixes) order by p.score desc), '[]')
             from (select callsign, score, fixes from public.players
                    where score <> 0 or last_seen > now() - interval '5 minutes'
                    order by score desc limit 8) p),
    'on', (select count(*) from public.players where last_seen > now() - interval '60 seconds')
  )
  from public.world w
$$;

-- ───────────────────────── the tick ─────────────────────────

create or replace function sim.tick()
returns void language plpgsql set search_path = '' as $$
declare
  w        public.world;
  t0       timestamptz := clock_timestamp();
  r        record;
  v_online int;
  v_rate   real;
  v_p      real;
  v_leg    smallint;
  v_route  smallint[];
  v_trips  int;
  v_status text;
begin
  if not pg_try_advisory_xact_lock(727001) then return; end if;

  update public.world set tick = tick + 1, last_tick_at = now() returning * into w;

  if not w.paused then
    -- 1. Assignments that ran out of time go back on the queue.
    with due as (
      select id, assigned_to from public.tickets
       where status = 'assigned' and expires_at < now()
       for update skip locked
    ), upd as (
      update public.tickets t
         set status = 'open', assigned_to = null, assigned_at = null, expires_at = null
        from due where t.id = due.id
      returning t.id, t.car_id, t.node_id, due.assigned_to
    )
    insert into public.events (kind, car_id, ticket_id, player_id, node_id)
    select 'timeout', car_id, id, assigned_to, node_id from upd;

    -- 2. Freshly fixed cars pull away.
    update public.cars set status = 'driving', status_at = now()
     where status = 'recovering' and status_at < now() - interval '2 seconds';

    -- 3. Move traffic. Cars queue short of a blocked intersection.
    for r in
      select c.*, i.jam as next_jam
        from public.cars c
        join public.intersections i on i.id = c.route[c.leg + 2]
       where c.status in ('driving','jammed')
         for update of c
    loop
      if r.next_jam >= w.jam_block then
        v_p := least(r.progress + r.speed, greatest(r.progress, 0.85));
        v_status := case when v_p >= 0.85 then 'jammed' else 'driving' end;
        update public.cars
           set progress = v_p, status = v_status,
               status_at = case when v_status <> r.status then now() else status_at end
         where id = r.id;
      else
        v_p := r.progress + r.speed;  v_leg := r.leg;  v_route := r.route;  v_trips := r.trips;
        if v_p >= 1 then
          v_p := v_p - 1;
          v_leg := v_leg + 1;
          if v_leg + 2 > array_length(v_route, 1) then
            v_route := sim.make_route(v_route[v_leg + 1]);
            v_leg := 0;
            v_trips := v_trips + 1;
          end if;
        end if;
        update public.cars
           set progress = v_p, leg = v_leg, route = v_route, trips = v_trips, status = 'driving',
               status_at = case when r.status <> 'driving' then now() else status_at end
         where id = r.id;
      end if;
    end loop;

    -- 4. Things go wrong. Fewer helpers online -> fewer incidents (but never zero).
    select count(*) into v_online from public.players where last_seen > now() - interval '60 seconds';
    v_rate := w.stuck_rate * (0.3 + 0.7 * least(1.0, v_online / 8.0));
    for r in select id from public.cars where status = 'driving' and random() < v_rate loop
      perform sim.open_ticket(r.id);
    end loop;

    -- 5. Gridlock dynamics: stuck cars build jams, big jams spread, clear roads decay.
    with pressure as (
      select c.route[c.leg + 2] as node,
             sum(case c.status when 'stuck' then 1.0 else w.jammed_weight end) as p
        from public.cars c
       where c.status in ('stuck','jammed')
       group by 1
    )
    update public.intersections i
       set jam = least(5, i.jam + 1), jam_at = now()
      from pressure
     where pressure.node = i.id and random() < w.grow_rate * pressure.p;

    update public.intersections n
       set jam = least(5, n.jam + 1), jam_at = now()
     where n.jam < 5
       and exists (select 1 from public.intersections s
                    where s.jam >= 4 and abs(s.col - n.col) + abs(s."row" - n."row") = 1)
       and random() < w.spread_rate;

    update public.intersections i
       set jam = i.jam - 1, jam_at = now()
     where i.jam > 0
       and random() < w.decay_rate
       and not exists (select 1 from public.cars c
                        where c.status = 'stuck' and c.route[c.leg + 2] = i.id);
  end if;

  -- 6. Broadcast only while someone is watching (keeps realtime.messages small).
  if w.last_viewer_at > now() - interval '30 seconds' then
    perform realtime.send(payload => sim.snapshot(), event => 'tick', topic => 'world', private => false);
  end if;

  update public.world set last_tick_ms = extract(epoch from clock_timestamp() - t0) * 1000;
end $$;

-- Every event is pushed to the public 'world' topic as it happens.
create or replace function sim.on_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(
    payload => jsonb_build_object(
      'id', new.id, 'at', new.at, 'kind', new.kind, 'car', new.car_id, 'node', new.node_id,
      'ticket', new.ticket_id,
      'who', (select callsign from public.players where id = new.player_id),
      'data', new.data),
    event => 'event', topic => 'world', private => false);
  return null;
end $$;

create trigger events_broadcast after insert on public.events
for each row execute function sim.on_event();

-- Daily reset: archive the leaderboard, clear the city.
create or replace function sim.shift_change()
returns void language plpgsql set search_path = '' as $$
declare w public.world;
begin
  select * into w from public.world for update;
  insert into public.shifts (no, started_at, ended_at, top, stats)
  values (
    w.shift_no, w.shift_started_at, now(),
    (select coalesce(jsonb_agg(jsonb_build_array(callsign, score, fixes) order by score desc), '[]')
       from (select * from public.players where score <> 0 order by score desc limit 10) p),
    (select jsonb_build_object(
        'tickets',  count(*),
        'resolved', count(*) filter (where status = 'resolved'),
        'abandoned', count(*) filter (where status in ('open','assigned')))
       from public.tickets where created_at >= w.shift_started_at)
  )
  on conflict (no) do nothing;

  update public.tickets set status = 'abandoned', assigned_to = null, expires_at = null
   where status in ('open','assigned');
  update public.players set score = 0, fixes = 0, fails = 0, cascades = 0;
  update public.cars
     set status = 'driving', status_at = now(), route = sim.make_route(route[leg + 1]),
         leg = 0, progress = random() * 0.5;
  update public.intersections set jam = 0, jam_at = now() where jam > 0;
  update public.world set shift_no = shift_no + 1, shift_started_at = now();

  delete from public.events where at < now() - interval '14 days';
  insert into public.events (kind, data) values ('shift_change', jsonb_build_object('shift', w.shift_no + 1));
end $$;

-- ───────────────────────── client RPCs ─────────────────────────

create or replace function sim.ticket_view(p_ticket bigint)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', t.id, 'car', c.name, 'car_id', c.id, 'node', t.node_id,
    'where', sim.cross_streets(t.node_id),
    'slug', s.slug, 'title', s.title, 'problem', s.problem, 'art', s.art,
    'choices', (select jsonb_agg(jsonb_build_object('label', e->>'label', 'ruled_out', (ord - 1)::smallint = any (t.ruled_out)) order by ord)
                  from jsonb_array_elements(s.choices) with ordinality as x(e, ord)),
    'attempts', t.attempts, 'expires_at', t.expires_at, 'assigned_at', t.assigned_at)
  from public.tickets t
  join public.cars c on c.id = t.car_id
  join public.scenarios s on s.id = t.scenario_id
  where t.id = p_ticket
$$;

-- Static map + fleet roster. Fetch once.
create or replace function public.world_static()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'cols', 16, 'rows', 11,
    'streets', (select jsonb_agg(jsonb_build_object('axis', axis, 'idx', idx, 'name', name, 'major', major) order by axis, idx) from public.streets),
    'cars',    (select jsonb_agg(jsonb_build_array(id, name) order by id) from public.cars))
$$;

-- Snapshot + recent events. Also marks "someone is watching" so the tick broadcasts.
create or replace function public.world_snapshot()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.world set last_viewer_at = now()
   where last_viewer_at is null or last_viewer_at < now() - interval '5 seconds';
  return sim.snapshot() || jsonb_build_object('events',
    (select coalesce(jsonb_agg(e order by e.id), '[]') from (
       select ev.id, ev.at, ev.kind, ev.car_id as car, ev.node_id as node, ev.ticket_id as ticket,
              (select callsign from public.players where id = ev.player_id) as who, ev.data
         from public.events ev
        where ev.kind in ('stuck','outcome','join','shift_change')
        order by ev.id desc limit 20) e));
end $$;

create or replace function public.join_shift(p_callsign text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_cs  text := btrim(coalesce(p_callsign, ''));
  v_p   public.players;
  v_new boolean;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if char_length(v_cs) not between 2 and 16 then
    raise exception 'callsign must be 2-16 characters' using errcode = '22023';
  end if;
  v_new := not exists (select 1 from public.players where id = v_uid);
  insert into public.players (id, callsign) values (v_uid, v_cs)
  on conflict (id) do update set callsign = excluded.callsign, last_seen = now()
  returning * into v_p;
  if v_new then
    insert into public.events (kind, player_id) values ('join', v_uid);
  end if;
  return jsonb_build_object('callsign', v_p.callsign, 'score', v_p.score, 'fixes', v_p.fixes, 'fails', v_p.fails);
end $$;

-- Hand the caller their current ticket, or the oldest open one (one ticket, one player).
create or replace function public.claim_ticket()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_tid bigint;
  v_secs smallint;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  update public.players set last_seen = now() where id = v_uid;
  if not found then raise exception 'join a shift first' using errcode = 'P0002'; end if;

  select id into v_tid from public.tickets
   where assigned_to = v_uid and status = 'assigned' and expires_at > now()
   limit 1;

  if v_tid is null then
    select id into v_tid from public.tickets
     where status = 'open'
     order by (v_uid = any (failed_by)), created_at
     limit 1
     for update skip locked;
    if v_tid is null then return null; end if;

    select answer_seconds into v_secs from public.world;
    update public.tickets
       set status = 'assigned', assigned_to = v_uid, assigned_at = now(),
           expires_at = now() + make_interval(secs => v_secs)
     where id = v_tid;
  end if;

  return sim.ticket_view(v_tid);
end $$;

create or replace function public.answer_ticket(p_ticket bigint, p_choice int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid    uuid := auth.uid();
  t        public.tickets;
  s        public.scenarios;
  c        public.cars;
  v_ch     jsonb;
  v_effect text;
  v_points int;
  v_secs   real;
  v_score  int;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '28000'; end if;

  select * into t from public.tickets where id = p_ticket for update;
  if not found or t.status <> 'assigned' or t.assigned_to is distinct from v_uid then
    raise exception 'that ticket is not yours anymore' using errcode = 'P0001';
  end if;
  if t.expires_at < now() - interval '2 seconds' then
    raise exception 'too slow: ticket expired' using errcode = 'P0001';
  end if;
  if p_choice not between 0 and 2 or p_choice::smallint = any (t.ruled_out) then
    raise exception 'invalid choice' using errcode = '22023';
  end if;

  select * into s from public.scenarios where id = t.scenario_id;
  select * into c from public.cars where id = t.car_id;
  v_ch := s.choices -> p_choice;
  v_effect := v_ch ->> 'effect';
  v_secs := extract(epoch from now() - t.assigned_at);

  if v_effect = 'fix' then
    v_points := 100 + greatest(0, round((20 - v_secs) * 5))::int + 25 * t.attempts;
    update public.tickets
       set status = 'resolved', resolved_at = now(), resolved_by = v_uid, expires_at = null
     where id = t.id;
    update public.cars set status = 'recovering', status_at = now() where id = t.car_id;
    perform sim.bump_jam(t.node_id, -1);
    update public.players set score = score + v_points, fixes = fixes + 1, last_seen = now()
     where id = v_uid returning score into v_score;
  else
    v_points := case v_effect when 'cascade' then -50 else -20 end;
    update public.tickets
       set status = 'open', assigned_to = null, assigned_at = null, expires_at = null,
           attempts = attempts + 1,
           ruled_out = array_append(ruled_out, p_choice::smallint),
           failed_by = array_append(failed_by, v_uid)
     where id = t.id;
    if v_effect = 'cascade' then
      perform sim.bump_jam(t.node_id, 3, 2);
    else
      perform sim.bump_jam(t.node_id, 1);
    end if;
    update public.players
       set score = score + v_points, fails = fails + 1,
           cascades = cascades + (v_effect = 'cascade')::int, last_seen = now()
     where id = v_uid returning score into v_score;
  end if;

  insert into public.events (kind, car_id, ticket_id, player_id, node_id, data)
  values ('outcome', t.car_id, t.id, v_uid, t.node_id, jsonb_build_object(
    'effect', v_effect, 'choice', v_ch ->> 'label', 'outcome', v_ch ->> 'outcome',
    'title', s.title, 'car', c.name, 'points', v_points, 'secs', round(v_secs::numeric, 1),
    'where', sim.cross_streets(t.node_id)));

  return jsonb_build_object(
    'effect', v_effect, 'label', v_ch ->> 'label', 'outcome', v_ch ->> 'outcome',
    'points', v_points, 'score', v_score, 'title', s.title, 'car', c.name);
end $$;

-- God controls for playtesting. Gated by a generated key in sim.secrets.
create or replace function public.god(p_key text, p_action text, p_arg int default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_car smallint;
  v_node smallint;
begin
  if not exists (select 1 from sim.secrets where name = 'god' and value = p_key) then
    raise exception 'nope' using errcode = '42501';
  end if;

  case p_action
    when 'stuck' then
      select id into v_car from public.cars
       where status in ('driving','jammed') and (p_arg is null or id = p_arg)
       order by random() limit 1;
      return jsonb_build_object('ticket', sim.open_ticket(v_car));
    when 'cascade' then
      v_node := coalesce(p_arg, floor(random() * 176))::smallint;
      perform sim.bump_jam(v_node, 5, 4);
      insert into public.events (kind, node_id, data)
      values ('god_cascade', v_node, jsonb_build_object('where', sim.cross_streets(v_node)));
      return jsonb_build_object('node', v_node);
    when 'clear' then
      update public.tickets set status = 'abandoned', assigned_to = null, expires_at = null
       where status in ('open','assigned');
      update public.cars set status = 'driving', status_at = now() where status <> 'driving';
      update public.intersections set jam = 0 where jam > 0;
      return jsonb_build_object('ok', true);
    when 'pause' then
      update public.world set paused = not paused;
      return jsonb_build_object('paused', (select paused from public.world));
    when 'rate' then
      update public.world set stuck_rate = greatest(0, p_arg) / 1000.0;
      return jsonb_build_object('stuck_rate', (select stuck_rate from public.world));
    when 'shift' then
      perform sim.shift_change();
      return jsonb_build_object('ok', true);
    else
      raise exception 'unknown action %', p_action using errcode = '22023';
  end case;
end $$;

-- ───────────────────────── grants ─────────────────────────

revoke execute on all functions in schema sim from public, anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.world_static()   to anon, authenticated;
grant execute on function public.world_snapshot() to anon, authenticated;
grant execute on function public.god(text, text, int) to anon, authenticated;
grant execute on function public.join_shift(text)  to authenticated;
grant execute on function public.claim_ticket()    to authenticated;
grant execute on function public.answer_ticket(bigint, int) to authenticated;
