-- The Gallery
--
-- Every picture's record, and the reference bank. The pictures are in R2.
--
-- room: gallery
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

create table if not exists images ();
alter table images
  add column if not exists id uuid not null,
  add column if not exists source text not null,
  add column if not exists status text default 'pending'::text not null,
  add column if not exists error text,
  add column if not exists prompt_raw text not null,
  add column if not exists prompt_rendered text,
  add column if not exists model text not null,
  add column if not exists aspect_ratio text,
  add column if not exists resolution text,
  add column if not exists output_format text default 'png'::text not null,
  add column if not exists storage_path text,
  add column if not exists thumbnail_path text,
  add column if not exists width integer,
  add column if not exists height integer,
  add column if not exists cost numeric(10,6),
  add column if not exists reference_images jsonb,
  add column if not exists tags text[] default '{}'::text[] not null,
  add column if not exists favourite boolean default false not null,
  add column if not exists conversation_id uuid,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists completed_at timestamp with time zone,
  add column if not exists path text default 'verbatim'::text not null,
  add column if not exists attempted_at timestamp with time zone default now() not null,
  add column if not exists origin text default 'vale_os'::text not null,
  add column if not exists origin_ref text,
  add column if not exists original_created_at timestamp with time zone,
  add column if not exists file_hash text,
  add column if not exists prompt_known boolean default true not null,
  add column if not exists prompt_author text,
  add column if not exists subjects text[] default '{}'::text[] not null,
  add column if not exists title text,
  add column if not exists notes text,
  add column if not exists generation_params jsonb,
  add column if not exists parent_image_id uuid,
  add column if not exists sort_at timestamp with time zone generated always as (COALESCE(original_created_at, created_at)) stored,
  add column if not exists oneoff_reference jsonb,
  add column if not exists sweep_attempts integer default 0 not null;
-- The first houses kept the cost less exactly.
alter table images alter column cost type numeric(10,6);

create table if not exists gallery_references ();
alter table gallery_references
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists slug text not null,
  add column if not exists kind text not null,
  add column if not exists display_name text not null,
  add column if not exists description text not null,
  add column if not exists storage_path text not null,
  add column if not exists active boolean default true not null,
  add column if not exists created_at timestamp with time zone default now() not null;

-- ── What has to be true of a row ───────────────────────────────────────────

do $rules$ begin
  perform pg_temp.constraint_is('gallery_references', 'gallery_references_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('images', 'images_pkey', 'PRIMARY KEY (id)');

  perform pg_temp.constraint_is('gallery_references', 'gallery_references_slug_key', 'UNIQUE (slug)');

  perform pg_temp.constraint_is('gallery_references', 'gallery_references_kind_check', 'CHECK ((kind = ANY (ARRAY[''character''::text, ''location''::text])))');
  perform pg_temp.constraint_is('images', 'images_origin_check', 'CHECK ((origin = ANY (ARRAY[''vale_os''::text, ''sora''::text, ''flux_local''::text, ''getimg_app''::text, ''cadence''::text, ''creation_hq''::text, ''unknown''::text])))');
  perform pg_temp.constraint_is('images', 'images_path_check', 'CHECK ((path = ANY (ARRAY[''verbatim''::text, ''authored''::text, ''imported''::text])))');
  perform pg_temp.constraint_is('images', 'images_source_check', 'CHECK ((source = ANY (ARRAY[''elle''::text, ''vosjay''::text, ''chatjay''::text, ''import''::text])))');
  perform pg_temp.constraint_is('images', 'images_status_check', 'CHECK ((status = ANY (ARRAY[''pending''::text, ''complete''::text, ''error''::text])))');

  perform pg_temp.constraint_is('images', 'images_conversation_id_fkey', 'FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL');
  perform pg_temp.constraint_is('images', 'images_parent_image_id_fkey', 'FOREIGN KEY (parent_image_id) REFERENCES images(id) ON DELETE SET NULL');
end $rules$;

-- ── Indexes ────────────────────────────────────────────────────────────────

do $indexes$ begin
  perform pg_temp.index_is('images_created_at_idx', 'CREATE INDEX images_created_at_idx ON public.images USING btree (created_at DESC)');
  perform pg_temp.index_is('images_favourite_idx', 'CREATE INDEX images_favourite_idx ON public.images USING btree (favourite) WHERE favourite');
  perform pg_temp.index_is('images_file_hash_idx', 'CREATE INDEX images_file_hash_idx ON public.images USING btree (file_hash)');
  perform pg_temp.index_is('images_origin_idx', 'CREATE INDEX images_origin_idx ON public.images USING btree (origin)');
  perform pg_temp.index_is('images_origin_ref_uidx', 'CREATE UNIQUE INDEX images_origin_ref_uidx ON public.images USING btree (origin, origin_ref) WHERE (origin_ref IS NOT NULL)');
  perform pg_temp.index_is('images_sort_at_idx', 'CREATE INDEX images_sort_at_idx ON public.images USING btree (sort_at DESC)');
  perform pg_temp.index_is('images_status_idx', 'CREATE INDEX images_status_idx ON public.images USING btree (status)');
  perform pg_temp.index_is('images_subjects_gin', 'CREATE INDEX images_subjects_gin ON public.images USING gin (subjects)');
end $indexes$;

-- ── Locks ──────────────────────────────────────────────────────────────────

do $locks$ begin
  perform pg_temp.lock_table('images');
  perform pg_temp.lock_table('gallery_references');
end $locks$;

-- ── To start with ──────────────────────────────────────────────────────────

do $room$ begin
  perform pg_temp.room_is('gallery', 'Gallery', 'ti-photo');
end $room$;
