-- Jammed cars give up after reroute_after seconds and U-turn, so a few unhelped stuck cars
-- can't freeze the whole fleet. Also: fix Sankey predecessor nodes; hide DDL from statement stats.
alter table public.world add column reroute_after real not null default 8;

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

create or replace function public.ops_stats()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_tick_job bigint;
begin
  select jobid into v_tick_job from cron.job where jobname = 'hmh-tick';

  return jsonb_build_object(
    'now_ms', (extract(epoch from now()) * 1000)::bigint,

    'world', (select jsonb_build_object(
        'tick', w.tick, 'paused', w.paused, 'shift', w.shift_no, 'last_tick_ms', w.last_tick_ms,
        'stuck_rate', w.stuck_rate, 'grow_rate', w.grow_rate, 'spread_rate', w.spread_rate,
        'decay_rate', w.decay_rate, 'jammed_weight', w.jammed_weight, 'jam_block', w.jam_block)
      from public.world w),

    'fleet', (select jsonb_object_agg(status, n) from (select status, count(*) n from public.cars group by status) x),
    'jam', (select jsonb_build_object('blocked', count(*) filter (where jam >= 3), 'hot', count(*) filter (where jam > 0),
                                      'total', count(*), 'sum', coalesce(sum(jam), 0)) from public.intersections),
    'tickets', (select jsonb_object_agg(status, n) from (select status, count(*) n from public.tickets group by status) x),
    'players', jsonb_build_object(
        'online', (select count(*) from public.players where last_seen > now() - interval '60 seconds'),
        'total',  (select count(*) from public.players)),

    -- cumulative row activity per game table (diff for inserts/updates per second)
    'tables', (select jsonb_agg(jsonb_build_object(
        'name', relname, 'live', n_live_tup, 'ins', n_tup_ins, 'upd', n_tup_upd, 'hot', n_tup_hot_upd,
        'del', n_tup_del, 'seq', seq_scan, 'idx', coalesce(idx_scan, 0),
        'bytes', pg_catalog.pg_total_relation_size(relid)) order by relname)
      from pg_catalog.pg_stat_user_tables where schemaname = 'public'),

    'db', (select jsonb_build_object(
        'commits', xact_commit, 'rollbacks', xact_rollback, 'blks_read', blks_read, 'blks_hit', blks_hit,
        'returned', tup_returned, 'fetched', tup_fetched, 'inserted', tup_inserted,
        'updated', tup_updated, 'deleted', tup_deleted, 'deadlocks', deadlocks,
        'bytes', pg_catalog.pg_database_size(datid))
      from pg_catalog.pg_stat_database where datname = pg_catalog.current_database()),

    'wal', (select jsonb_build_object('records', wal_records, 'bytes', wal_bytes) from pg_catalog.pg_stat_wal),

    'conns', (select coalesce(jsonb_agg(jsonb_build_object('app', app, 'state', state, 'n', n) order by n desc), '[]')
      from (select coalesce(nullif(application_name, ''), backend_type) app, coalesce(state, '-') state, count(*) n
              from pg_catalog.pg_stat_activity where datname = pg_catalog.current_database()
             group by 1, 2) c),

    -- the sim heartbeat: last ~3 minutes of pg_cron tick runs [start ms, duration ms, ok]
    'ticks', (select coalesce(jsonb_agg(jsonb_build_array(
                 (extract(epoch from start_time) * 1000)::bigint,
                 round((extract(epoch from end_time - start_time) * 1000)::numeric, 2),
                 status = 'succeeded') order by start_time), '[]')
      from (select start_time, end_time, status from cron.job_run_details
             where jobid = v_tick_job and end_time is not null and start_time > now() - interval '3 minutes'
             order by start_time desc limit 180) r),
    'cron_failures_10m', (select count(*) from cron.job_run_details
                           where status <> 'succeeded' and start_time > now() - interval '10 minutes'),

    -- Realtime broadcasts written by the database in the last minute
    'broadcasts_1m', (select count(*) from realtime.messages where inserted_at > now() - interval '1 minute'),

    -- busiest statements touching the game (normalized text, no literals)
    'statements', (select coalesce(jsonb_agg(jsonb_build_object(
        'q', left(regexp_replace(query, '\s+', ' ', 'g'), 140), 'calls', calls,
        'total_ms', round(total_exec_time::numeric, 1), 'mean_ms', round(mean_exec_time::numeric, 3), 'rows', rows)
        order by total_exec_time desc), '[]')
      from (select * from extensions.pg_stat_statements s
             where s.dbid = (select oid from pg_catalog.pg_database where datname = pg_catalog.current_database())
               and (s.query ilike '%sim.%' or s.query ilike '%public.%' or s.query ilike '%rpc%'
                    or s.query ilike '%claim_ticket%' or s.query ilike '%answer_ticket%' or s.query ilike '%realtime.send%')
               and s.query not ilike '%secrets%'
               and s.query not ilike '%pg_stat%'
               and s.query not ilike '%create %' and s.query not like '--%'
             order by total_exec_time desc limit 12) s),

    -- events per minute by kind, last 30 minutes: [minute ms, kind, n]
    'events_per_min', (select coalesce(jsonb_agg(jsonb_build_array(
        (extract(epoch from m) * 1000)::bigint, kind, n) order by m, kind), '[]')
      from (select date_trunc('minute', at) m, kind, count(*) n from public.events
             where at > now() - interval '30 minutes' group by 1, 2) e),

    'fix_secs_10m', (select round(avg(extract(epoch from resolved_at - created_at))::numeric, 1)
                       from public.tickets where status = 'resolved' and resolved_at > now() - interval '10 minutes')
  );
end $$;

create or replace function public.ops_flow(p_minutes int default 60)
returns jsonb language sql stable security definer set search_path = '' as $$
  with t as (
    select id, status from public.tickets
     where created_at > now() - make_interval(mins => least(greatest(p_minutes, 1), 1440))
  ), seq as (
    select e.ticket_id,
           row_number() over (partition by e.ticket_id order by e.id) as n,
           case when e.kind = 'timeout' then 'timeout' else e.data ->> 'effect' end as res
      from public.events e
     where e.kind in ('outcome','timeout') and e.ticket_id in (select id from t)
  ), steps as (
    select ticket_id, n, res, node,
           lag(node) over (partition by ticket_id order by n) as prev_node
      from (select ticket_id, n, res, 'T' || n || ' ' || res as node from seq where n <= 4) s
  ), hops as (
    select coalesce(prev_node, 'Stuck') as source, node as target from steps
    union all
    -- tickets that ended somewhere other than a fix
    select coalesce((select s.node from steps s where s.ticket_id = t.id order by s.n desc limit 1), 'Stuck'),
           case t.status when 'abandoned' then 'Abandoned' else 'Waiting' end
      from t where t.status <> 'resolved'
  )
  select jsonb_build_object(
    'minutes', p_minutes,
    'tickets', (select count(*) from t),
    'links', coalesce((select jsonb_agg(jsonb_build_object('source', source, 'target', target, 'value', n) order by source, target)
                         from (select source, target, count(*) n from hops group by 1, 2) l), '[]'))
$$;
