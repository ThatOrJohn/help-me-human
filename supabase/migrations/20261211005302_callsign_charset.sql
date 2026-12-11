-- Defense in depth: callsigns are shown on the projector to everyone.
-- Clients must still render them as text; this just keeps markup characters out.
alter table public.players
  add constraint players_callsign_charset
  check (callsign !~ '[[:cntrl:]<>&"''`\\]' and callsign = btrim(callsign));

-- Remove the end-to-end test player from the leaderboard.
delete from auth.users where id in (select id from public.players where callsign = 'TestBot');
