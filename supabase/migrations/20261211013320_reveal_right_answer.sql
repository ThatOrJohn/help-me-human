-- answer_ticket reveals the right choice after a wrong call, so players learn.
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
    'where', sim.cross_streets(t.node_id), 'attempt', t.attempts + 1));

  return jsonb_build_object(
    'effect', v_effect, 'label', v_ch ->> 'label', 'outcome', v_ch ->> 'outcome',
    'points', v_points, 'score', v_score, 'title', s.title, 'car', c.name,
    -- after a wrong call, teach: the right choice and what it would have done
    'correct', case when v_effect <> 'fix' then
      (select jsonb_build_object('label', e ->> 'label', 'outcome', e ->> 'outcome')
         from jsonb_array_elements(s.choices) e where e ->> 'effect' = 'fix' limit 1)
    end);
end $$;
