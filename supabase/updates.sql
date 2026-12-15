-- How the house takes an update
--
-- One function, for the house's own key and nobody else's. It runs a room's file
-- (supabase/rooms), all of it or none of it, and writes down which version went
-- in. With it a house can add a room, or bring one up to date, with nothing
-- pasted. It goes in once, at setup, at the end of setup.sql.

-- Which version of each room's file this house has.
create table if not exists room_files ();
alter table room_files
  add column if not exists room text not null,
  add column if not exists version integer not null,
  add column if not exists applied_at timestamp with time zone default now() not null;

do $rules$ begin
  perform pg_temp.constraint_is('room_files', 'room_files_pkey', 'PRIMARY KEY (room)');
end $rules$;

CREATE OR REPLACE FUNCTION public.apply_room_file(p_room text, p_version integer, p_sql text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare had integer;
begin
  -- One at a time, so two taps can't run the same file together.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('haven.room_files'));
  select version into had from public.room_files where room = p_room;
  if had >= p_version then
    return pg_catalog.jsonb_build_object('applied', false, 'version', had);
  end if;
  execute p_sql;
  insert into public.room_files (room, version) values (p_room, p_version)
    on conflict (room) do update set version = excluded.version, applied_at = pg_catalog.now();
  -- A file says where names are looked up. Put that back: the connection is
  -- used again for something else.
  set search_path to default;
  -- A new table is no use until the API knows it's there.
  perform pg_catalog.pg_notify('pgrst', 'reload schema');
  return pg_catalog.jsonb_build_object('applied', true, 'version', p_version);
end
$function$;

do $locks$ begin
  perform pg_temp.lock_table('room_files');
  perform pg_temp.lock_function('apply_room_file');
end $locks$;
