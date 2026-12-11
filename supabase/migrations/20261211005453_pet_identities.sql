-- Auto-assigned pet identities: "burning-taco" + one of 16 animal avatars (0..15, drawn client-side).

alter table public.players drop constraint players_callsign_check;
alter table public.players add constraint players_callsign_check check (char_length(callsign) between 2 and 24);
alter table public.players add column avatar smallint not null default 0 check (avatar between 0 and 15);

create or replace function sim.random_identity(out callsign text, out avatar smallint)
language plpgsql volatile set search_path = '' as $$
declare
  adj text[] := array['burning','sleepy','spicy','crispy','salty','lucky','wobbly','sneaky','dusty','breezy',
                      'rowdy','mellow','cosmic','toasty','zippy','funky','jolly','smoky','chunky','humid',
                      'sunny','fuzzy','zesty','grumpy','bouncy','shiny','tiny','mighty','sassy','loopy'];
  noun text[] := array['taco','queso','brisket','kolache','pickle','grackle','armadillo','pecan','cactus','boot',
                       'bat','possum','migas','elote','jalapeno','tortilla','longhorn','cicada','scooter','pedicab',
                       'guitar','peach','biscuit','tamale','okra','bluebonnet','moonpie','salsa','fiddle','firefly'];
  i int := 0;
begin
  loop
    i := i + 1;
    callsign := adj[1 + floor(random() * array_length(adj, 1))::int] || '-' || noun[1 + floor(random() * array_length(noun, 1))::int];
    if i > 8 then callsign := left(callsign, 20) || '-' || (10 + floor(random() * 90))::int; end if;
    exit when not exists (select 1 from public.players p where p.callsign = random_identity.callsign);
  end loop;
  avatar := floor(random() * 16)::smallint;
end $$;

-- Existing players keep their name; new ones (or p_callsign null) get a generated identity.
drop function public.join_shift(text);
create or replace function public.join_shift(p_callsign text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_cs  text := nullif(btrim(coalesce(p_callsign, '')), '');
  v_id  record;
  v_p   public.players;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into v_p from public.players where id = v_uid;
  if found then
    update public.players set last_seen = now(), callsign = coalesce(v_cs, callsign)
     where id = v_uid returning * into v_p;
  else
    select * into v_id from sim.random_identity();
    insert into public.players (id, callsign, avatar)
    values (v_uid, coalesce(v_cs, v_id.callsign), v_id.avatar)
    returning * into v_p;
    insert into public.events (kind, player_id) values ('join', v_uid);
  end if;
  return jsonb_build_object('callsign', v_p.callsign, 'avatar', v_p.avatar,
                            'score', v_p.score, 'fixes', v_p.fixes, 'fails', v_p.fails);
end $$;

-- New random name + avatar; score is kept.
create or replace function public.reroll_identity()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_id  record;
  v_p   public.players;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into v_id from sim.random_identity();
  update public.players set callsign = v_id.callsign, avatar = v_id.avatar, last_seen = now()
   where id = v_uid returning * into v_p;
  if not found then raise exception 'join a shift first' using errcode = 'P0002'; end if;
  return jsonb_build_object('callsign', v_p.callsign, 'avatar', v_p.avatar,
                            'score', v_p.score, 'fixes', v_p.fixes, 'fails', v_p.fails);
end $$;

update public.players set avatar = floor(random() * 16)::smallint;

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
    'lb', (select coalesce(jsonb_agg(jsonb_build_array(p.callsign, p.score, p.fixes, p.avatar) order by p.score desc), '[]')
             from (select callsign, score, fixes, avatar from public.players
                    where score <> 0 or last_seen > now() - interval '5 minutes'
                    order by score desc limit 8) p),
    'on', (select count(*) from public.players where last_seen > now() - interval '60 seconds')
  )
  from public.world w
$$;

create or replace function sim.on_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(
    payload => jsonb_build_object(
      'id', new.id, 'at', new.at, 'kind', new.kind, 'car', new.car_id, 'node', new.node_id,
      'ticket', new.ticket_id,
      'who', (select callsign from public.players where id = new.player_id),
      'av',  (select avatar from public.players where id = new.player_id),
      'data', new.data),
    event => 'event', topic => 'world', private => false);
  return null;
end $$;

create or replace function public.world_snapshot()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.world set last_viewer_at = now()
   where last_viewer_at is null or last_viewer_at < now() - interval '5 seconds';
  return sim.snapshot() || jsonb_build_object('events',
    (select coalesce(jsonb_agg(e order by e.id), '[]') from (
       select ev.id, ev.at, ev.kind, ev.car_id as car, ev.node_id as node, ev.ticket_id as ticket,
              (select callsign from public.players where id = ev.player_id) as who,
              (select avatar from public.players where id = ev.player_id) as av, ev.data
         from public.events ev
        where ev.kind in ('stuck','outcome','join','shift_change')
        order by ev.id desc limit 20) e));
end $$;

revoke execute on function sim.random_identity() from public, anon, authenticated;
revoke execute on function public.join_shift(text) from public, anon;
revoke execute on function public.reroll_identity() from public, anon;
grant execute on function public.join_shift(text) to authenticated;
grant execute on function public.reroll_identity() to authenticated;
