-- ============================================================
-- Haven OS — one-paste database setup.
--
-- Paste this in the Supabase web SQL editor (Dashboard → SQL
-- Editor → paste → Run). It is safe to run again, and on a house
-- that's already lived in: it adds what's missing, brings older
-- tables up to date, and leaves everything anyone has put in.
--
-- It makes every table, index and function the app uses, and
-- starts with exactly three things: the room catalogue, and the
-- memory type/category reference lists. No content ships here —
-- canon, memories, themes, keys and names are all born in the
-- app's own setup wizard and Fuse Box panels.
--
-- The role values 'elle'/'jay' and the image-door values
-- 'elle'/'vosjay'/'chatjay' are STABLE INTERNAL SLUGS meaning
-- user/companion/connector. Every screen shows the names you
-- choose; these strings never surface.
--
-- Made from supabase/rooms by `npm run setup-file` in
-- supabase/test. Change those, not this.
-- ============================================================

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

-- ════════ The house itself ════════

-- ── What it stands on ──────────────────────────────────────────────────────

-- For the memories: finding one by its meaning.
create extension if not exists vector with schema extensions;

-- Anything made here later is locked from the start, whoever forgets to say so.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
alter default privileges in schema public grant all on tables to service_role;

-- ── Tables ─────────────────────────────────────────────────────────────────

create table if not exists rooms ();
alter table rooms
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists name text not null,
  add column if not exists state jsonb default '{}'::jsonb not null,
  add column if not exists last_entered_at timestamp with time zone,
  add column if not exists display_name text,
  add column if not exists icon text,
  add column if not exists sort_order integer,
  add column if not exists status text default 'soon'::text not null;

create table if not exists conversations ();
alter table conversations
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists room_id uuid not null,
  add column if not exists started_at timestamp with time zone default now() not null,
  add column if not exists last_active_at timestamp with time zone default now() not null,
  add column if not exists state text default 'active'::text not null;

create table if not exists messages ();
alter table messages
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists conversation_id uuid not null,
  add column if not exists role text not null,
  add column if not exists content text default ''::text not null,
  add column if not exists content_modality text default 'text'::text not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists metadata jsonb default '{}'::jsonb not null;

create table if not exists tier_fires ();
alter table tier_fires
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists tier integer not null,
  add column if not exists trigger text not null,
  add column if not exists fired_at timestamp with time zone default now() not null,
  add column if not exists message_id uuid,
  add column if not exists suppressed boolean default false not null,
  add column if not exists suppression_reason text;

create table if not exists awareness_signals ();
alter table awareness_signals
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists signal_type text not null,
  add column if not exists payload jsonb default '{}'::jsonb not null,
  add column if not exists received_at timestamp with time zone default now() not null,
  add column if not exists processed boolean default false not null;

create table if not exists preferences ();
alter table preferences
  add column if not exists key text not null,
  add column if not exists value jsonb not null,
  add column if not exists updated_at timestamp with time zone default now() not null;

create table if not exists prompt_versions ();
alter table prompt_versions
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists content text not null,
  add column if not exists is_active boolean default false not null,
  add column if not exists note text,
  add column if not exists created_at timestamp with time zone default now() not null;

create table if not exists decor_theme_versions ();
alter table decor_theme_versions
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists name text not null,
  add column if not exists tokens jsonb not null,
  add column if not exists note text,
  add column if not exists is_active boolean default false not null,
  add column if not exists created_at timestamp with time zone default now() not null;

create table if not exists types ();
alter table types
  add column if not exists name text not null,
  add column if not exists description text not null;

create table if not exists categories ();
alter table categories
  add column if not exists name text not null,
  add column if not exists description text;

create table if not exists memories ();
alter table memories
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists "type" text not null,
  add column if not exists category text not null,
  add column if not exists title text not null,
  add column if not exists content text not null,
  add column if not exists core boolean default false not null,
  add column if not exists active boolean default true not null,
  add column if not exists entry_date date,
  add column if not exists tags text[] default '{}'::text[] not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null,
  add column if not exists embedding vector(1536);

create table if not exists calendar_mirror ();
alter table calendar_mirror
  add column if not exists id bigint generated always as identity not null,
  add column if not exists source text not null,
  add column if not exists source_id text not null,
  add column if not exists kind text not null,
  add column if not exists title text not null,
  add column if not exists course text,
  add column if not exists category text,
  add column if not exists status text,
  add column if not exists starts_at timestamp with time zone,
  add column if not exists ends_at timestamp with time zone,
  add column if not exists is_datetime boolean default false,
  add column if not exists due_at timestamp with time zone,
  add column if not exists recurs_annual boolean default false,
  add column if not exists url text,
  add column if not exists synced_at timestamp with time zone default now() not null;
-- The first houses could be told a number; now only the table gives them.
alter table calendar_mirror alter column id set generated always;

create table if not exists sync_health ();
alter table sync_health
  add column if not exists worker text not null,
  add column if not exists ran_at timestamp with time zone default now() not null,
  add column if not exists ok boolean not null,
  add column if not exists error text,
  add column if not exists items integer,
  add column if not exists last_ok_at timestamp with time zone;

create table if not exists sync_runs ();
alter table sync_runs
  add column if not exists id bigint generated always as identity not null,
  add column if not exists worker text not null,
  add column if not exists ran_at timestamp with time zone not null,
  add column if not exists ok boolean not null,
  add column if not exists error text,
  add column if not exists items integer;

create table if not exists request_ids ();
alter table request_ids
  add column if not exists id text not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists status integer,
  add column if not exists body text;

-- ── What has to be true of a row ───────────────────────────────────────────

do $rules$ begin
  perform pg_temp.constraint_is('awareness_signals', 'awareness_signals_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('calendar_mirror', 'calendar_mirror_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('categories', 'categories_pkey', 'PRIMARY KEY (name)');
  perform pg_temp.constraint_is('conversations', 'conversations_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('decor_theme_versions', 'decor_theme_versions_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('memories', 'memories_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('messages', 'messages_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('preferences', 'preferences_pkey', 'PRIMARY KEY (key)');
  perform pg_temp.constraint_is('prompt_versions', 'prompt_versions_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('request_ids', 'request_ids_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('rooms', 'rooms_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('sync_health', 'sync_health_pkey', 'PRIMARY KEY (worker)');
  perform pg_temp.constraint_is('sync_runs', 'sync_runs_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('tier_fires', 'tier_fires_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('types', 'types_pkey', 'PRIMARY KEY (name)');

  perform pg_temp.constraint_is('calendar_mirror', 'calendar_mirror_source_source_id_key', 'UNIQUE (source, source_id)');
  perform pg_temp.constraint_is('rooms', 'rooms_name_key', 'UNIQUE (name)');

  perform pg_temp.constraint_is('awareness_signals', 'awareness_signals_signal_type_check', 'CHECK ((signal_type = ANY (ARRAY[''calendar_event''::text, ''spotify_play''::text, ''notion_change''::text, ''location_change''::text, ''ha_state''::text, ''mood_status''::text])))');
  perform pg_temp.constraint_is('conversations', 'conversations_state_check', 'CHECK ((state = ANY (ARRAY[''active''::text, ''archived''::text, ''ended''::text])))');
  perform pg_temp.constraint_is('decor_theme_versions', 'decor_theme_versions_name_check', 'CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 40)))');
  perform pg_temp.constraint_is('memories', 'memories_entry_date_matches_type', 'CHECK (((type = ANY (ARRAY[''daily''::text, ''weekly''::text])) = (entry_date IS NOT NULL)))');
  perform pg_temp.constraint_is('messages', 'messages_content_modality_check', 'CHECK ((content_modality = ANY (ARRAY[''text''::text, ''voice''::text, ''image''::text, ''system_event''::text])))');
  perform pg_temp.constraint_is('messages', 'messages_role_check', 'CHECK ((role = ANY (ARRAY[''elle''::text, ''jay''::text, ''system''::text])))');
  perform pg_temp.constraint_is('tier_fires', 'tier_fires_tier_check', 'CHECK (((tier >= 1) AND (tier <= 4)))');

  perform pg_temp.constraint_is('conversations', 'conversations_room_id_fkey', 'FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE RESTRICT');
  perform pg_temp.constraint_is('memories', 'memories_category_fkey', 'FOREIGN KEY (category) REFERENCES categories(name) ON UPDATE CASCADE');
  perform pg_temp.constraint_is('memories', 'memories_type_fkey', 'FOREIGN KEY (type) REFERENCES types(name) ON UPDATE CASCADE');
  perform pg_temp.constraint_is('messages', 'messages_conversation_id_fkey', 'FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE');
  perform pg_temp.constraint_is('tier_fires', 'tier_fires_message_id_fkey', 'FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE SET NULL');
end $rules$;

-- ── Indexes ────────────────────────────────────────────────────────────────

do $indexes$ begin
  perform pg_temp.index_is('awareness_signals_processed_received_at_idx', 'CREATE INDEX awareness_signals_processed_received_at_idx ON public.awareness_signals USING btree (processed, received_at)');
  perform pg_temp.index_is('calendar_mirror_due_at_idx', 'CREATE INDEX calendar_mirror_due_at_idx ON public.calendar_mirror USING btree (due_at)');
  perform pg_temp.index_is('calendar_mirror_starts_at_idx', 'CREATE INDEX calendar_mirror_starts_at_idx ON public.calendar_mirror USING btree (starts_at)');
  perform pg_temp.index_is('conversations_last_active_at_idx', 'CREATE INDEX conversations_last_active_at_idx ON public.conversations USING btree (last_active_at DESC)');
  perform pg_temp.index_is('conversations_room_id_idx', 'CREATE INDEX conversations_room_id_idx ON public.conversations USING btree (room_id)');
  perform pg_temp.index_is('one_active_conversation_per_room', 'CREATE UNIQUE INDEX one_active_conversation_per_room ON public.conversations USING btree (room_id) WHERE (state = ''active''::text)');
  perform pg_temp.index_is('decor_theme_versions_one_active', 'CREATE UNIQUE INDEX decor_theme_versions_one_active ON public.decor_theme_versions USING btree (is_active) WHERE is_active');
  perform pg_temp.index_is('messages_conversation_id_created_at_idx', 'CREATE INDEX messages_conversation_id_created_at_idx ON public.messages USING btree (conversation_id, created_at)');
  perform pg_temp.index_is('prompt_versions_one_active', 'CREATE UNIQUE INDEX prompt_versions_one_active ON public.prompt_versions USING btree (is_active) WHERE is_active');
  perform pg_temp.index_is('request_ids_created_at_idx', 'CREATE INDEX request_ids_created_at_idx ON public.request_ids USING btree (created_at)');
  perform pg_temp.index_is('sync_runs_worker_ran', 'CREATE INDEX sync_runs_worker_ran ON public.sync_runs USING btree (worker, ran_at DESC)');
  perform pg_temp.index_is('tier_fires_fired_at_idx', 'CREATE INDEX tier_fires_fired_at_idx ON public.tier_fires USING btree (fired_at DESC)');
end $indexes$;

-- ── Functions ──────────────────────────────────────────────────────────────

do $old$ begin
  perform pg_temp.forget('activate_prompt_version');
  perform pg_temp.forget('save_prompt_version');
  perform pg_temp.forget('activate_decor_version');
  perform pg_temp.forget('deactivate_decor');
  perform pg_temp.forget('save_decor_version');
  perform pg_temp.forget('match_memories');
  perform pg_temp.forget('match_memory_for_dedup');
  perform pg_temp.forget('read_calendar');
  perform pg_temp.forget('house_timezone');
end $old$;

CREATE OR REPLACE FUNCTION public.activate_prompt_version(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
begin
  if not exists (select 1 from prompt_versions where id = p_id) then
    raise exception 'no prompt version with id %', p_id;
  end if;
  update prompt_versions set is_active = false where is_active;
  update prompt_versions set is_active = true where id = p_id;
end
$function$;

CREATE OR REPLACE FUNCTION public.save_prompt_version(p_content text, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
AS $function$
declare vid uuid;
begin
  if p_content is null or length(trim(p_content)) = 0 then
    raise exception 'prompt content must not be empty';
  end if;
  insert into prompt_versions (content, note) values (p_content, p_note) returning id into vid;
  update prompt_versions set is_active = false where is_active;
  update prompt_versions set is_active = true where id = vid;
  return vid;
end
$function$;

CREATE OR REPLACE FUNCTION public.activate_decor_version(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
begin
  if not exists (select 1 from decor_theme_versions where id = p_id) then
    raise exception 'no decor version with id %', p_id;
  end if;
  update decor_theme_versions set is_active = false where is_active;
  update decor_theme_versions set is_active = true where id = p_id;
end
$function$;

CREATE OR REPLACE FUNCTION public.deactivate_decor()
 RETURNS void
 LANGUAGE plpgsql
AS $function$
begin
  update decor_theme_versions set is_active = false where is_active;
end
$function$;

CREATE OR REPLACE FUNCTION public.save_decor_version(p_name text, p_tokens jsonb, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
AS $function$
declare
  vid uuid;
  was_active boolean;
begin
  if p_name is null or length(trim(p_name)) = 0 then
    raise exception 'theme name must not be empty';
  end if;
  if p_tokens is null or jsonb_typeof(p_tokens) <> 'object' then
    raise exception 'theme tokens must be a json object';
  end if;
  select exists (
    select 1 from decor_theme_versions where name = trim(p_name) and is_active
  ) into was_active;
  insert into decor_theme_versions (name, tokens, note)
  values (trim(p_name), p_tokens, p_note)
  returning id into vid;
  if was_active then
    update decor_theme_versions set is_active = false where is_active;
    update decor_theme_versions set is_active = true where id = vid;
  end if;
  return vid;
end
$function$;

CREATE OR REPLACE FUNCTION public.match_memories(query_embedding vector, match_count integer, match_threshold double precision, include_scene boolean DEFAULT false)
 RETURNS SETOF memories
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  select *
  from memories
  where active = true
    and core = false                           -- spine is handled separately
    and type <> 'resolved'                      -- resolved is direct-relevance only, not ambient
    and (type <> 'roleplay' or include_scene)   -- roleplay only when scene mode is flagged
    and (embedding <=> query_embedding) < (1 - match_threshold)  -- <=> is cosine distance
  order by embedding <=> query_embedding asc
  limit least(match_count, 50);
$function$;

CREATE OR REPLACE FUNCTION public.match_memory_for_dedup(query_embedding vector, target_category text)
 RETURNS TABLE(id uuid, type text, core boolean, active boolean, title text, content text, tags text[], similarity double precision, updated_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  select
    m.id, m.type, m.core, m.active, m.title, m.content, m.tags,
    1 - (m.embedding <=> query_embedding) as similarity,  -- <=> is cosine distance
    m.updated_at
  from memories m
  where m.active = true
    and m.category = target_category
    and m.embedding is not null
  order by m.embedding <=> query_embedding asc
  limit 1;
$function$;

-- Where the house is. Everything that works out a day asks this.
create or replace function public.house_timezone()
 returns text
 language sql
 stable
 set search_path to 'public'
as $function$
  -- The Fuse Box's Identity panel sets it. A house that hasn't said yet is on UTC, as it is in the app.
  select coalesce((select nullif(btrim(value ->> 'timezone'), '') from preferences where key = 'identity.profile'), 'UTC');
$function$;

CREATE OR REPLACE FUNCTION public.read_calendar(start_date date, end_date date)
 RETURNS SETOF calendar_mirror
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select m.*
  from calendar_mirror m, (select house_timezone() as tz) house
  where (
      m.starts_at is not null
      and (m.starts_at at time zone house.tz)::date <= end_date
      and greatest(
            (m.starts_at at time zone house.tz)::date,
            case
              when m.ends_at is null then null
              when coalesce(m.is_datetime, false)
                then ((m.ends_at - interval '1 microsecond') at time zone house.tz)::date
              else (m.ends_at at time zone house.tz)::date
            end
          ) >= start_date
    )
    or ((m.due_at at time zone house.tz)::date between start_date and end_date)
  order by coalesce(m.starts_at, m.due_at);
$function$;

-- A table made without its lock gets one. Only some projects let us set this; the
-- rest rely on lock_table, above.
do $guard$ begin
  execute $make$
CREATE OR REPLACE FUNCTION public.rls_auto_enable()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$function$
  $make$;
  revoke all on function rls_auto_enable() from public, anon, authenticated;
  if not exists (select from pg_event_trigger where evtname = 'ensure_rls') then
    create event trigger ensure_rls on ddl_command_end when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO') execute function rls_auto_enable();
  end if;
exception when insufficient_privilege then
  raise notice 'This project keeps event triggers to itself, so new tables are locked by hand.';
end $guard$;

-- ── Locks ──────────────────────────────────────────────────────────────────

do $locks$ begin
  perform pg_temp.lock_table('rooms');
  perform pg_temp.lock_table('conversations');
  perform pg_temp.lock_table('messages');
  perform pg_temp.lock_table('tier_fires');
  perform pg_temp.lock_table('awareness_signals');
  perform pg_temp.lock_table('preferences');
  perform pg_temp.lock_table('prompt_versions');
  perform pg_temp.lock_table('decor_theme_versions');
  perform pg_temp.lock_table('types');
  perform pg_temp.lock_table('categories');
  perform pg_temp.lock_table('memories');
  perform pg_temp.lock_table('calendar_mirror');
  perform pg_temp.lock_table('sync_health');
  perform pg_temp.lock_table('sync_runs');
  perform pg_temp.lock_table('request_ids');
  perform pg_temp.lock_function('activate_prompt_version');
  perform pg_temp.lock_function('save_prompt_version');
  perform pg_temp.lock_function('activate_decor_version');
  perform pg_temp.lock_function('deactivate_decor');
  perform pg_temp.lock_function('save_decor_version');
  perform pg_temp.lock_function('match_memories');
  perform pg_temp.lock_function('match_memory_for_dedup');
  perform pg_temp.lock_function('house_timezone');
  perform pg_temp.lock_function('read_calendar');
end $locks$;

-- ── To start with ──────────────────────────────────────────────────────────

do $room$ begin
  perform pg_temp.room_is('front_room', 'Front Room', 'ti-message-circle', 1);
end $room$;

-- What a memory can be. The words the companion files them under; no memories.
insert into types (name, description) values
  ('anchor',   'definitional facts about the companion or the two of you'),
  ('canon',    'definitional facts about the user'),
  ('daily',    'a daily snapshot / journal entry, one per day the companion writes one'),
  ('weekly',   'a weekly rollup, generated from the week''s daily entries'),
  ('resolved', 'memories that were active for a period but whose subject has concluded'),
  ('roleplay', 'scene context, dynamic specifics')
on conflict (name) do nothing;

insert into categories (name) values
  ('dynamic'), ('general'), ('health'), ('identity'), ('leisure'), ('lore'),
  ('patterns'), ('people'), ('places'), ('preferences'), ('projects'),
  ('rituals'), ('routines'), ('stressors'), ('systems'), ('work')
on conflict (name) do nothing;

-- ════════ The Workshop ════════

-- ── To start with ──────────────────────────────────────────────────────────

do $room$ begin
  perform pg_temp.room_is('workshop', 'Workshop', 'ti-tools', 2);
end $room$;

-- ════════ The Hearth ════════

-- ── To start with ──────────────────────────────────────────────────────────

do $room$ begin
  perform pg_temp.room_is('hearth', 'The Hearth', 'ti-home');
end $room$;

-- ════════ The Gallery ════════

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
