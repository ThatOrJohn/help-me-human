-- Ops dashboard: read-only views of the work Postgres is doing.
-- Counters are cumulative; the dashboard polls every ~2s and diffs them into rates.
-- Public (anon) on purpose for the demo: aggregates only, no player ids, no secrets.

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

-- Ticket journeys for the Sankey: every ticket opened in the window, followed attempt by attempt.
-- Nodes: 'Stuck', 'T<n> <result>' (n = 1..4, result = fix|worse|cascade|timeout), 'Waiting', 'Abandoned'.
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
    select ticket_id, n, res,
           lag('T' || least(n - 1, 4) || ' ' || res) over (partition by ticket_id order by n) as prev_node,
           'T' || least(n, 4) || ' ' || res as node
      from seq where n <= 4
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

revoke execute on function public.ops_stats() from public;
revoke execute on function public.ops_flow(int) from public;
grant execute on function public.ops_stats() to anon, authenticated;
grant execute on function public.ops_flow(int) to anon, authenticated;
