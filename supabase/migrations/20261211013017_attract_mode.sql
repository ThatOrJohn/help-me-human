-- Attract mode: with nobody online, cap stuck cars (default 6) and let extras recover on
-- their own, so visitors who drop in find a living city instead of a frozen one.
alter table public.world add column attract_max_stuck smallint not null default 6;
alter table public.world add column attract_recover_rate real not null default 0.2;

create or replace function sim.tick()
returns void language plpgsql set search_path = '' as $$
declare
  w        public.world;
  t0       timestamptz := clock_timestamp();
  r        record;
  v_online int;
  v_stuck  int;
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
      if r.status = 'jammed' and r.status_at < now() - make_interval(secs => w.reroute_after) then
        -- waited too long: U-turn back to where it came from, then a fresh random route
        update public.cars
           set route = array[r.route[r.leg + 2]] || sim.make_route(r.route[r.leg + 1]),
               leg = 0, progress = greatest(0, 1 - r.progress), status = 'driving', status_at = now()
         where id = r.id;
      elsif r.next_jam >= w.jam_block then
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
    select count(*) into v_stuck from public.cars where status = 'stuck';

    if v_online = 0 and v_stuck >= w.attract_max_stuck then
      -- Attract mode: nobody is helping, so keep the city alive for visitors.
      -- No new incidents, and over the cap a random stuck car recovers on its own.
      if v_stuck > w.attract_max_stuck and random() < w.attract_recover_rate then
        select c.id, t.id as tid, t.node_id into r
          from public.cars c
          join public.tickets t on t.car_id = c.id and t.status in ('open','assigned')
         where c.status = 'stuck'
         order by random() limit 1;
        if found then
          update public.tickets set status = 'abandoned', assigned_to = null, expires_at = null where id = r.tid;
          update public.cars set status = 'recovering', status_at = now() where id = r.id;
          perform sim.bump_jam(r.node_id, -2);
        end if;
      end if;
    else
      for r in select id from public.cars where status = 'driving' and random() < v_rate loop
        perform sim.open_ticket(r.id);
      end loop;
    end if;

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
