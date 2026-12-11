-- Reroll always changes the avatar so the button never looks broken.
create or replace function public.reroll_identity()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_id  record;
  v_p   public.players;
begin
  if v_uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into v_id from sim.random_identity();
  -- always a visibly different avatar
  v_id.avatar := (coalesce((select avatar from public.players where id = v_uid), 0) + 1 + floor(random() * 15)::int) % 16;
  update public.players set callsign = v_id.callsign, avatar = v_id.avatar, last_seen = now()
   where id = v_uid returning * into v_p;
  if not found then raise exception 'join a shift first' using errcode = 'P0002'; end if;
  return jsonb_build_object('callsign', v_p.callsign, 'avatar', v_p.avatar,
                            'score', v_p.score, 'fixes', v_p.fixes, 'fails', v_p.fails);
end $$;
