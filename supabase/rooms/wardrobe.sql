-- The Dressing Room
--
-- Clothes, outfits, trips and the basics drawer.
--
-- room: wardrobe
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

create table if not exists wardrobe_items ();
alter table wardrobe_items
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null,
  add column if not exists name text not null,
  add column if not exists category text not null,
  add column if not exists colours text[] default '{}'::text[] not null,
  add column if not exists palette jsonb,
  add column if not exists bands text[] default '{}'::text[] not null,
  add column if not exists occasions text[] default '{}'::text[] not null,
  add column if not exists feel text[] default '{}'::text[] not null,
  add column if not exists wear text,
  add column if not exists last_worn date,
  add column if not exists fate text default 'keep'::text not null,
  add column if not exists material text,
  add column if not exists brand text,
  add column if not exists size text,
  add column if not exists notes text,
  add column if not exists photo_key text,
  add column if not exists cutout_key text,
  add column if not exists thumb_key text,
  add column if not exists prefer_original boolean default false not null,
  add column if not exists archived boolean default false not null;

create table if not exists wardrobe_outfits ();
alter table wardrobe_outfits
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null,
  add column if not exists name text not null,
  add column if not exists occasions text[] default '{}'::text[] not null,
  add column if not exists notes text,
  add column if not exists layout jsonb default '[]'::jsonb not null,
  add column if not exists picture_key text,
  add column if not exists last_worn date,
  add column if not exists saved_by text default 'elle'::text not null;

create table if not exists wardrobe_trips ();
alter table wardrobe_trips
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null,
  add column if not exists name text not null,
  add column if not exists kind text default 'trip'::text not null,
  add column if not exists starts_on date,
  add column if not exists ends_on date,
  add column if not exists place text,
  add column if not exists place_lat double precision,
  add column if not exists place_lon double precision,
  add column if not exists calendar_source text,
  add column if not exists calendar_source_id text,
  add column if not exists notes text,
  add column if not exists cover_key text;

create table if not exists wardrobe_basics ();
alter table wardrobe_basics
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null,
  add column if not exists label text not null,
  add column if not exists qty integer default 0 not null,
  add column if not exists notes text,
  add column if not exists "position" integer default 0 not null;

create table if not exists wardrobe_trip_entries ();
alter table wardrobe_trip_entries
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists trip_id uuid not null,
  add column if not exists item_id uuid,
  add column if not exists label text,
  add column if not exists from_outfit_id uuid,
  add column if not exists extra_kind text,
  add column if not exists qty integer default 1 not null,
  add column if not exists packed boolean default false not null,
  add column if not exists "position" integer default 0 not null,
  add column if not exists basic_id uuid;

-- ── What has to be true of a row ───────────────────────────────────────────

do $rules$ begin
  perform pg_temp.constraint_is('wardrobe_basics', 'wardrobe_basics_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('wardrobe_items', 'wardrobe_items_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('wardrobe_outfits', 'wardrobe_outfits_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('wardrobe_trip_entries', 'wardrobe_trip_entries_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('wardrobe_trips', 'wardrobe_trips_pkey', 'PRIMARY KEY (id)');

  perform pg_temp.constraint_is('wardrobe_basics', 'wardrobe_basics_label_check', 'CHECK (((length(btrim(label)) > 0) AND (length(label) <= 60)))');
  perform pg_temp.constraint_is('wardrobe_basics', 'wardrobe_basics_notes_check', 'CHECK (((notes IS NULL) OR (length(notes) <= 200)))');
  perform pg_temp.constraint_is('wardrobe_basics', 'wardrobe_basics_qty_check', 'CHECK (((qty >= 0) AND (qty <= 999)))');
  perform pg_temp.constraint_is('wardrobe_items', 'wardrobe_items_fate_check', 'CHECK ((fate = ANY (ARRAY[''keep''::text, ''maybe''::text, ''donate''::text, ''bin''::text])))');
  perform pg_temp.constraint_is('wardrobe_items', 'wardrobe_items_name_check', 'CHECK (((length(btrim(name)) > 0) AND (length(name) <= 120)))');
  perform pg_temp.constraint_is('wardrobe_items', 'wardrobe_items_photos', 'CHECK (((photo_key IS NOT NULL) OR ((cutout_key IS NULL) AND (thumb_key IS NULL))))');
  perform pg_temp.constraint_is('wardrobe_items', 'wardrobe_items_wear_check', 'CHECK ((wear = ANY (ARRAY[''often''::text, ''sometimes''::text, ''rarely''::text])))');
  perform pg_temp.constraint_is('wardrobe_outfits', 'wardrobe_outfits_layout_check', 'CHECK (((jsonb_typeof(layout) = ''array''::text) AND (jsonb_array_length(layout) > 0)))');
  perform pg_temp.constraint_is('wardrobe_outfits', 'wardrobe_outfits_name_check', 'CHECK (((length(btrim(name)) > 0) AND (length(name) <= 80)))');
  perform pg_temp.constraint_is('wardrobe_outfits', 'wardrobe_outfits_saved_by_check', 'CHECK ((saved_by = ANY (ARRAY[''elle''::text, ''jay''::text])))');
  perform pg_temp.constraint_is('wardrobe_trip_entries', 'wardrobe_trip_entries_check', 'CHECK ((((item_id IS NOT NULL) AND (label IS NULL) AND (extra_kind IS NULL)) OR ((item_id IS NULL) AND (label IS NOT NULL) AND (length(btrim(label)) > 0) AND (length(label) <= 120) AND (extra_kind IS NOT NULL))))');
  perform pg_temp.constraint_is('wardrobe_trip_entries', 'wardrobe_trip_entries_extra_kind_check', 'CHECK ((extra_kind = ANY (ARRAY[''toiletries''::text, ''meds''::text, ''electronics''::text, ''documents''::text, ''clothing''::text, ''other''::text])))');
  perform pg_temp.constraint_is('wardrobe_trip_entries', 'wardrobe_trip_entries_qty_check', 'CHECK (((qty >= 1) AND (qty <= 99)))');
  perform pg_temp.constraint_is('wardrobe_trips', 'wardrobe_trips_check', 'CHECK (((ends_on IS NULL) OR (starts_on IS NULL) OR (ends_on >= starts_on)))');
  perform pg_temp.constraint_is('wardrobe_trips', 'wardrobe_trips_check1', 'CHECK (((place_lat IS NULL) = (place_lon IS NULL)))');
  perform pg_temp.constraint_is('wardrobe_trips', 'wardrobe_trips_kind_check', 'CHECK ((kind = ANY (ARRAY[''trip''::text, ''move''::text])))');
  perform pg_temp.constraint_is('wardrobe_trips', 'wardrobe_trips_name_check', 'CHECK (((length(btrim(name)) > 0) AND (length(name) <= 80)))');

  perform pg_temp.constraint_is('wardrobe_trip_entries', 'wardrobe_trip_entries_basic_id_fkey', 'FOREIGN KEY (basic_id) REFERENCES wardrobe_basics(id) ON DELETE SET NULL');
  perform pg_temp.constraint_is('wardrobe_trip_entries', 'wardrobe_trip_entries_from_outfit_id_fkey', 'FOREIGN KEY (from_outfit_id) REFERENCES wardrobe_outfits(id) ON DELETE SET NULL');
  perform pg_temp.constraint_is('wardrobe_trip_entries', 'wardrobe_trip_entries_item_id_fkey', 'FOREIGN KEY (item_id) REFERENCES wardrobe_items(id) ON DELETE CASCADE');
  perform pg_temp.constraint_is('wardrobe_trip_entries', 'wardrobe_trip_entries_trip_id_fkey', 'FOREIGN KEY (trip_id) REFERENCES wardrobe_trips(id) ON DELETE CASCADE');
end $rules$;

-- ── Indexes ────────────────────────────────────────────────────────────────

do $indexes$ begin
  perform pg_temp.index_is('wardrobe_basics_label', 'CREATE UNIQUE INDEX wardrobe_basics_label ON public.wardrobe_basics USING btree (lower(btrim(label)))');
  perform pg_temp.index_is('wardrobe_items_category_idx', 'CREATE INDEX wardrobe_items_category_idx ON public.wardrobe_items USING btree (category)');
  perform pg_temp.index_is('wardrobe_outfits_layout_idx', 'CREATE INDEX wardrobe_outfits_layout_idx ON public.wardrobe_outfits USING gin (layout jsonb_path_ops)');
  perform pg_temp.index_is('wardrobe_trip_entries_one_basic', 'CREATE UNIQUE INDEX wardrobe_trip_entries_one_basic ON public.wardrobe_trip_entries USING btree (trip_id, basic_id) WHERE (basic_id IS NOT NULL)');
  perform pg_temp.index_is('wardrobe_trip_entries_one_piece', 'CREATE UNIQUE INDEX wardrobe_trip_entries_one_piece ON public.wardrobe_trip_entries USING btree (trip_id, item_id) WHERE (item_id IS NOT NULL)');
  perform pg_temp.index_is('wardrobe_trip_entries_trip_idx', 'CREATE INDEX wardrobe_trip_entries_trip_idx ON public.wardrobe_trip_entries USING btree (trip_id)');
end $indexes$;

-- ── Locks ──────────────────────────────────────────────────────────────────

do $locks$ begin
  perform pg_temp.lock_table('wardrobe_items');
  perform pg_temp.lock_table('wardrobe_outfits');
  perform pg_temp.lock_table('wardrobe_trips');
  perform pg_temp.lock_table('wardrobe_basics');
  perform pg_temp.lock_table('wardrobe_trip_entries');
end $locks$;

-- ── To start with ──────────────────────────────────────────────────────────

do $room$ begin
  perform pg_temp.room_is('wardrobe', 'The Dressing Room', 'ti-hanger');
end $room$;
