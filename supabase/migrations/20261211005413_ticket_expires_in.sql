-- Seconds left on a ticket, computed by the server, so a re-claimed ticket's countdown is honest
-- and client clock skew doesn't matter.
create or replace function sim.ticket_view(p_ticket bigint)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', t.id, 'car', c.name, 'car_id', c.id, 'node', t.node_id,
    'where', sim.cross_streets(t.node_id),
    'slug', s.slug, 'title', s.title, 'problem', s.problem, 'art', s.art,
    'choices', (select jsonb_agg(jsonb_build_object('label', e->>'label', 'ruled_out', (ord - 1)::smallint = any (t.ruled_out)) order by ord)
                  from jsonb_array_elements(s.choices) with ordinality as x(e, ord)),
    'attempts', t.attempts, 'expires_at', t.expires_at,
    'expires_in', round(greatest(0, extract(epoch from t.expires_at - now()))::numeric, 2), 'assigned_at', t.assigned_at)
  from public.tickets t
  join public.cars c on c.id = t.car_id
  join public.scenarios s on s.id = t.scenario_id
  where t.id = p_ticket
$$;
