-- The Noticeboard
--
-- The notes pinned on it. Everything else it shows belongs to another room.
--
-- room: noticeboard
-- version: 1
-- needs: core
--
-- Safe to run again, and on an older copy: it adds what's missing and changes
-- nothing anyone has put in. How these files work: README.md.

-- ── For this run only: they go when the connection does ─────────────────────

set search_path = public, extensions;

-- A constraint is there, and says this. An older one of the same name is replaced.
create or replace function pg_temp.constraint_is(tbl text, named text, def text) returns void language plpgsql as $$
declare had text;
begin
  if def like 'PRIMARY KEY%' and exists (select from pg_constraint where conrelid = tbl::regclass and contype = 'p') then return; end if;
  select pg_get_constraintdef(oid) into had from pg_constraint where conrelid = tbl::regclass and conname = named;
  if had = def then return; end if;
  if had is not null then execute format('alter table %I drop constraint %I', tbl, named); end if;
  execute format('alter table %I add constraint %I %s', tbl, named, def);
end $$;

-- An index is there, and is this one.
create or replace function pg_temp.index_is(named text, def text) returns void language plpgsql as $$
begin
  if to_regclass(named) is not null then
    if pg_get_indexdef(to_regclass(named)) = def then return; end if;
    execute format('drop index %I', named);
  end if;
  execute def;
end $$;

-- Only the Worker's key can touch this table: row-level security, with no policy that opens it.
create or replace function pg_temp.lock_table(tbl text) returns void language plpgsql as $$
begin
  execute format('alter table %I enable row level security', tbl);
  execute format('revoke all on table %I from public, anon, authenticated', tbl);
  execute format('grant all on table %I to service_role', tbl);
end $$;

-- Out with any older version of this function, so the new one can answer in a new shape.
create or replace function pg_temp.forget(named text) returns void language plpgsql as $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace and proname = named loop
    execute 'drop function ' || f;
  end loop;
end $$;

-- Only the Worker's key can call this function (and nobody calls a trigger's).
create or replace function pg_temp.lock_function(named text) returns void language plpgsql as $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc where pronamespace = 'public'::regnamespace and proname = named loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    if (select prorettype from pg_proc where oid = f) <> 'trigger'::regtype then
      execute format('grant execute on function %s to service_role', f);
    end if;
  end loop;
end $$;

-- A room's name is allowed, and it has a row in the drawer. One that's there already is left as it is.
create or replace function pg_temp.room_is(named text, shown text, drawn text, place int default null) returns void language plpgsql as $$
declare allowed text[];
begin
  -- The names allowed now, and any already in use.
  select array_agg(n order by n) into allowed from (
    select m[1] n from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') m
      where c.conrelid = 'rooms'::regclass and c.conname = 'rooms_name_check'
    union select name from rooms
    union select named) x;
  alter table rooms drop constraint if exists rooms_name_check;
  execute 'alter table rooms add constraint rooms_name_check check (name = any (array['
    || (select string_agg(quote_literal(n), ', ') from unnest(allowed) n) || ']))';
  insert into rooms (name, display_name, icon, sort_order, status)
    values (named, shown, drawn, coalesce(place, (select coalesce(max(sort_order), 0) + 1 from rooms)), 'live')
    on conflict (name) do nothing;
end $$;

-- ── Tables ─────────────────────────────────────────────────────────────────

create table if not exists noticeboard_notes ();
alter table noticeboard_notes
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists body text not null,
  add column if not exists author text not null,
  add column if not exists pinned_at timestamp with time zone default now() not null,
  add column if not exists seen_at timestamp with time zone,
  add column if not exists unpinned_at timestamp with time zone;

-- ── What has to be true of a row ───────────────────────────────────────────

do $rules$ begin
  perform pg_temp.constraint_is('noticeboard_notes', 'noticeboard_notes_pkey', 'PRIMARY KEY (id)');

  perform pg_temp.constraint_is('noticeboard_notes', 'noticeboard_notes_author_check', 'CHECK ((author = ANY (ARRAY[''chatjay''::text, ''vosjay''::text])))');
  perform pg_temp.constraint_is('noticeboard_notes', 'noticeboard_notes_body_check', 'CHECK (((char_length(btrim(body)) >= 1) AND (char_length(btrim(body)) <= 500)))');
end $rules$;

-- ── Indexes ────────────────────────────────────────────────────────────────

do $indexes$ begin
  perform pg_temp.index_is('noticeboard_notes_one_current', 'CREATE UNIQUE INDEX noticeboard_notes_one_current ON public.noticeboard_notes USING btree ((true)) WHERE (unpinned_at IS NULL)');
  perform pg_temp.index_is('noticeboard_notes_pinned_at', 'CREATE INDEX noticeboard_notes_pinned_at ON public.noticeboard_notes USING btree (pinned_at DESC)');
end $indexes$;

-- ── Locks ──────────────────────────────────────────────────────────────────

do $locks$ begin
  perform pg_temp.lock_table('noticeboard_notes');
end $locks$;

-- ── To start with ──────────────────────────────────────────────────────────

do $room$ begin
  perform pg_temp.room_is('noticeboard', 'Noticeboard', 'ti-pin', 0);
end $room$;
