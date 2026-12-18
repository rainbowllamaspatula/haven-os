-- The Kitchen
--
-- The pantry, the recipes, the plan, the list and what was eaten.
--
-- room: kitchen
-- version: 2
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

create table if not exists kitchen_items ();
alter table kitchen_items
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists name text not null,
  add column if not exists tracking text not null,
  add column if not exists quantity numeric,
  add column if not exists state text,
  add column if not exists reorder_at numeric,
  add column if not exists is_staple boolean default false not null,
  add column if not exists is_basic boolean default false not null,
  add column if not exists auto_list boolean default true not null,
  add column if not exists unit_label text,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null,
  add column if not exists stock_set boolean default false not null,
  add column if not exists archived_at timestamp with time zone;

create table if not exists kitchen_list ();
alter table kitchen_list
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists item_id uuid,
  add column if not exists label text not null,
  add column if not exists reason text not null,
  add column if not exists detail text default ''::text not null,
  add column if not exists ha_uid text,
  add column if not exists on_ha boolean default false not null,
  add column if not exists done boolean default false not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null;

create table if not exists kitchen_log ();
alter table kitchen_log
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists eaten_on date not null,
  add column if not exists slot text not null,
  add column if not exists recipe_id uuid,
  add column if not exists other_note text,
  add column if not exists plan_id uuid,
  add column if not exists source text default 'app'::text not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists items jsonb default '[]'::jsonb not null,
  add column if not exists plan_before jsonb;

create table if not exists kitchen_plan ();
alter table kitchen_plan
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists "date" date,
  add column if not exists slot text,
  add column if not exists recipe_id uuid not null,
  add column if not exists status text default 'planned'::text not null,
  add column if not exists deferred_at timestamp with time zone,
  add column if not exists deferred_from date,
  add column if not exists hold_until timestamp with time zone,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null;

create table if not exists kitchen_plan_extras ();
alter table kitchen_plan_extras
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists plan_id uuid not null,
  add column if not exists item_id uuid not null,
  add column if not exists qty numeric,
  add column if not exists packs numeric,
  add column if not exists product_id uuid,
  add column if not exists created_at timestamp with time zone default now() not null;

create table if not exists kitchen_products ();
alter table kitchen_products
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists item_id uuid not null,
  add column if not exists name text not null,
  add column if not exists servings_per_pack numeric default 1 not null,
  add column if not exists receipt_aliases text[] default '{}'::text[] not null,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null;

create table if not exists kitchen_receipts ();
alter table kitchen_receipts
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists fingerprint text not null,
  add column if not exists nth integer default 1 not null,
  add column if not exists ref text,
  add column if not exists source text default 'app'::text not null,
  add column if not exists lines jsonb default '[]'::jsonb not null,
  add column if not exists applied jsonb default '[]'::jsonb not null,
  add column if not exists added_at timestamp with time zone default now() not null,
  add column if not exists receipt_key text,
  add column if not exists applied_items jsonb default '[]'::jsonb not null;

create table if not exists kitchen_recipe_ingredients ();
alter table kitchen_recipe_ingredients
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists recipe_id uuid not null,
  add column if not exists item_id uuid not null,
  add column if not exists amount numeric,
  add column if not exists is_sprinkle boolean default false not null;

create table if not exists kitchen_recipes ();
alter table kitchen_recipes
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists name text not null,
  add column if not exists effort text,
  add column if not exists slots text[] default '{}'::text[] not null,
  add column if not exists work_lunch boolean default false not null,
  add column if not exists steps text,
  add column if not exists notes text default ''::text not null,
  add column if not exists archived boolean default false not null,
  add column if not exists kept_at timestamp with time zone,
  add column if not exists created_at timestamp with time zone default now() not null,
  add column if not exists updated_at timestamp with time zone default now() not null,
  add column if not exists spoons smallint default 2 not null,
  add column if not exists minutes smallint default 15 not null;

create table if not exists kitchen_stock_events ();
alter table kitchen_stock_events
  add column if not exists id uuid default gen_random_uuid() not null,
  add column if not exists item_id uuid not null,
  add column if not exists delta numeric,
  add column if not exists new_state text,
  add column if not exists reason text not null,
  add column if not exists ref text,
  add column if not exists source text default 'app'::text not null,
  add column if not exists at timestamp with time zone default now() not null;

-- ── What has to be true of a row ───────────────────────────────────────────

do $rules$ begin
  perform pg_temp.constraint_is('kitchen_items', 'kitchen_items_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('kitchen_list', 'kitchen_list_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('kitchen_log', 'kitchen_log_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('kitchen_plan', 'kitchen_plan_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('kitchen_plan_extras', 'kitchen_plan_extras_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('kitchen_products', 'kitchen_products_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('kitchen_receipts', 'kitchen_receipts_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('kitchen_recipe_ingredients', 'kitchen_recipe_ingredients_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('kitchen_recipes', 'kitchen_recipes_pkey', 'PRIMARY KEY (id)');
  perform pg_temp.constraint_is('kitchen_stock_events', 'kitchen_stock_events_pkey', 'PRIMARY KEY (id)');

  perform pg_temp.constraint_is('kitchen_receipts', 'kitchen_receipts_fingerprint_nth_key', 'UNIQUE (fingerprint, nth)');
  perform pg_temp.constraint_is('kitchen_recipe_ingredients', 'kitchen_recipe_ingredients_recipe_id_item_id_key', 'UNIQUE (recipe_id, item_id)');

  perform pg_temp.constraint_is('kitchen_items', 'kitchen_items_name_check', 'CHECK ((length(btrim(name)) > 0))');
  perform pg_temp.constraint_is('kitchen_items', 'kitchen_items_quantity_check', 'CHECK (((quantity IS NULL) OR (quantity >= (0)::numeric)))');
  perform pg_temp.constraint_is('kitchen_items', 'kitchen_items_reorder_at_check', 'CHECK (((reorder_at IS NULL) OR (reorder_at >= (0)::numeric)))');
  perform pg_temp.constraint_is('kitchen_items', 'kitchen_items_shape', 'CHECK ((((tracking = ''state''::text) AND (state IS NOT NULL) AND (quantity IS NULL)) OR ((tracking <> ''state''::text) AND (quantity IS NOT NULL) AND (state IS NULL))))');
  perform pg_temp.constraint_is('kitchen_items', 'kitchen_items_state_check', 'CHECK ((state = ANY (ARRAY[''in''::text, ''low''::text, ''out''::text])))');
  perform pg_temp.constraint_is('kitchen_items', 'kitchen_items_tracking_check', 'CHECK ((tracking = ANY (ARRAY[''servings''::text, ''count''::text, ''state''::text])))');
  perform pg_temp.constraint_is('kitchen_list', 'kitchen_list_label_check', 'CHECK ((length(btrim(label)) > 0))');
  perform pg_temp.constraint_is('kitchen_list', 'kitchen_list_reason_check', 'CHECK ((reason = ANY (ARRAY[''plan''::text, ''staple''::text, ''hand''::text])))');
  perform pg_temp.constraint_is('kitchen_log', 'kitchen_log_slot_check', 'CHECK ((slot = ANY (ARRAY[''breakfast''::text, ''lunch''::text, ''dinner''::text, ''snack''::text])))');
  perform pg_temp.constraint_is('kitchen_log', 'kitchen_log_source_check', 'CHECK ((source = ANY (ARRAY[''app''::text, ''chatjay''::text, ''vosjay''::text])))');
  perform pg_temp.constraint_is('kitchen_log', 'kitchen_log_what', 'CHECK (((recipe_id IS NOT NULL) OR (length(btrim(COALESCE(other_note, ''''::text))) > 0) OR (jsonb_array_length(items) > 0)))');
  perform pg_temp.constraint_is('kitchen_plan', 'kitchen_plan_dated', 'CHECK (((status <> ALL (ARRAY[''planned''::text, ''eaten''::text])) OR ((date IS NOT NULL) AND (slot IS NOT NULL))))');
  perform pg_temp.constraint_is('kitchen_plan', 'kitchen_plan_deferred_holds', 'CHECK (((status <> ''deferred''::text) OR (hold_until IS NOT NULL)))');
  perform pg_temp.constraint_is('kitchen_plan', 'kitchen_plan_slot_check', 'CHECK ((slot = ANY (ARRAY[''lunch''::text, ''dinner''::text])))');
  perform pg_temp.constraint_is('kitchen_plan', 'kitchen_plan_status_check', 'CHECK ((status = ANY (ARRAY[''planned''::text, ''eaten''::text, ''skipped''::text, ''deferred''::text, ''lapsed''::text])))');
  perform pg_temp.constraint_is('kitchen_plan_extras', 'kitchen_plan_extras_packs_check', 'CHECK (((packs IS NULL) OR (packs > (0)::numeric)))');
  perform pg_temp.constraint_is('kitchen_plan_extras', 'kitchen_plan_extras_qty_check', 'CHECK (((qty IS NULL) OR (qty > (0)::numeric)))');
  perform pg_temp.constraint_is('kitchen_products', 'kitchen_products_name_check', 'CHECK ((length(btrim(name)) > 0))');
  perform pg_temp.constraint_is('kitchen_products', 'kitchen_products_servings_per_pack_check', 'CHECK ((servings_per_pack > (0)::numeric))');
  perform pg_temp.constraint_is('kitchen_recipe_ingredients', 'kitchen_recipe_ingredients_amount_check', 'CHECK (((amount IS NULL) OR (amount > (0)::numeric)))');
  perform pg_temp.constraint_is('kitchen_recipes', 'kitchen_recipes_effort_check', 'CHECK ((effort = ANY (ARRAY[''none''::text, ''ten''::text, ''proper''::text])))');
  perform pg_temp.constraint_is('kitchen_recipes', 'kitchen_recipes_minutes_check', 'CHECK ((minutes = ANY (ARRAY[5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240])))');
  perform pg_temp.constraint_is('kitchen_recipes', 'kitchen_recipes_name_check', 'CHECK ((length(btrim(name)) > 0))');
  perform pg_temp.constraint_is('kitchen_recipes', 'kitchen_recipes_slots_check', 'CHECK ((slots <@ ARRAY[''breakfast''::text, ''lunch''::text, ''dinner''::text]))');
  perform pg_temp.constraint_is('kitchen_recipes', 'kitchen_recipes_spoons_check', 'CHECK (((spoons >= 1) AND (spoons <= 5)))');
  perform pg_temp.constraint_is('kitchen_stock_events', 'kitchen_stock_events_new_state_check', 'CHECK ((new_state = ANY (ARRAY[''in''::text, ''low''::text, ''out''::text])))');
  perform pg_temp.constraint_is('kitchen_stock_events', 'kitchen_stock_events_reason_check', 'CHECK ((reason = ANY (ARRAY[''receipt''::text, ''meal''::text, ''manual''::text, ''photo''::text, ''pepsi_button''::text, ''correction''::text, ''undo''::text])))');
  perform pg_temp.constraint_is('kitchen_stock_events', 'kitchen_stock_events_source_check', 'CHECK ((source = ANY (ARRAY[''app''::text, ''chatjay''::text, ''vosjay''::text])))');

  perform pg_temp.constraint_is('kitchen_list', 'kitchen_list_item_id_fkey', 'FOREIGN KEY (item_id) REFERENCES kitchen_items(id) ON DELETE SET NULL');
  perform pg_temp.constraint_is('kitchen_log', 'kitchen_log_plan_id_fkey', 'FOREIGN KEY (plan_id) REFERENCES kitchen_plan(id) ON DELETE SET NULL');
  perform pg_temp.constraint_is('kitchen_log', 'kitchen_log_recipe_id_fkey', 'FOREIGN KEY (recipe_id) REFERENCES kitchen_recipes(id) ON DELETE SET NULL');
  perform pg_temp.constraint_is('kitchen_plan', 'kitchen_plan_recipe_id_fkey', 'FOREIGN KEY (recipe_id) REFERENCES kitchen_recipes(id) ON DELETE CASCADE');
  perform pg_temp.constraint_is('kitchen_plan_extras', 'kitchen_plan_extras_item_id_fkey', 'FOREIGN KEY (item_id) REFERENCES kitchen_items(id) ON DELETE RESTRICT');
  perform pg_temp.constraint_is('kitchen_plan_extras', 'kitchen_plan_extras_plan_id_fkey', 'FOREIGN KEY (plan_id) REFERENCES kitchen_plan(id) ON DELETE CASCADE');
  perform pg_temp.constraint_is('kitchen_plan_extras', 'kitchen_plan_extras_product_id_fkey', 'FOREIGN KEY (product_id) REFERENCES kitchen_products(id) ON DELETE SET NULL');
  perform pg_temp.constraint_is('kitchen_products', 'kitchen_products_item_id_fkey', 'FOREIGN KEY (item_id) REFERENCES kitchen_items(id) ON DELETE CASCADE');
  perform pg_temp.constraint_is('kitchen_recipe_ingredients', 'kitchen_recipe_ingredients_item_id_fkey', 'FOREIGN KEY (item_id) REFERENCES kitchen_items(id) ON DELETE RESTRICT');
  perform pg_temp.constraint_is('kitchen_recipe_ingredients', 'kitchen_recipe_ingredients_recipe_id_fkey', 'FOREIGN KEY (recipe_id) REFERENCES kitchen_recipes(id) ON DELETE CASCADE');
  perform pg_temp.constraint_is('kitchen_stock_events', 'kitchen_stock_events_item_id_fkey', 'FOREIGN KEY (item_id) REFERENCES kitchen_items(id) ON DELETE CASCADE');
end $rules$;

-- ── Indexes ────────────────────────────────────────────────────────────────

do $indexes$ begin
  perform pg_temp.index_is('kitchen_items_name_key', 'CREATE UNIQUE INDEX kitchen_items_name_key ON public.kitchen_items USING btree (lower(name))');
  perform pg_temp.index_is('kitchen_list_one_auto_per_item', 'CREATE UNIQUE INDEX kitchen_list_one_auto_per_item ON public.kitchen_list USING btree (item_id) WHERE (reason <> ''hand''::text)');
  perform pg_temp.index_is('kitchen_log_eaten_idx', 'CREATE INDEX kitchen_log_eaten_idx ON public.kitchen_log USING btree (eaten_on DESC)');
  perform pg_temp.index_is('kitchen_log_recipe_idx', 'CREATE INDEX kitchen_log_recipe_idx ON public.kitchen_log USING btree (recipe_id, eaten_on DESC)');
  perform pg_temp.index_is('kitchen_plan_one_per_slot', 'CREATE UNIQUE INDEX kitchen_plan_one_per_slot ON public.kitchen_plan USING btree (date, slot) WHERE (status = ''planned''::text)');
  perform pg_temp.index_is('kitchen_plan_status_idx', 'CREATE INDEX kitchen_plan_status_idx ON public.kitchen_plan USING btree (status, date)');
  perform pg_temp.index_is('kitchen_plan_extras_plan_idx', 'CREATE INDEX kitchen_plan_extras_plan_idx ON public.kitchen_plan_extras USING btree (plan_id)');
  perform pg_temp.index_is('kitchen_products_aliases_gin', 'CREATE INDEX kitchen_products_aliases_gin ON public.kitchen_products USING gin (receipt_aliases)');
  perform pg_temp.index_is('kitchen_products_item_name_key', 'CREATE UNIQUE INDEX kitchen_products_item_name_key ON public.kitchen_products USING btree (item_id, lower(name))');
  perform pg_temp.index_is('kitchen_receipts_added_idx', 'CREATE INDEX kitchen_receipts_added_idx ON public.kitchen_receipts USING btree (fingerprint, added_at DESC)');
  perform pg_temp.index_is('kitchen_receipts_key_idx', 'CREATE INDEX kitchen_receipts_key_idx ON public.kitchen_receipts USING btree (receipt_key) WHERE (receipt_key IS NOT NULL)');
  perform pg_temp.index_is('kitchen_recipe_ingredients_item_idx', 'CREATE INDEX kitchen_recipe_ingredients_item_idx ON public.kitchen_recipe_ingredients USING btree (item_id)');
  perform pg_temp.index_is('kitchen_recipes_name_key', 'CREATE UNIQUE INDEX kitchen_recipes_name_key ON public.kitchen_recipes USING btree (lower(name))');
  perform pg_temp.index_is('kitchen_stock_events_item_idx', 'CREATE INDEX kitchen_stock_events_item_idx ON public.kitchen_stock_events USING btree (item_id, at DESC)');
end $indexes$;

-- ── Functions ──────────────────────────────────────────────────────────────

do $old$ begin
  perform pg_temp.forget('kitchen_stock_apply');
  perform pg_temp.forget('kitchen_extras_set');
  perform pg_temp.forget('kitchen_log_meal');
  perform pg_temp.forget('kitchen_log_undo');
  perform pg_temp.forget('kitchen_recipe_save');
  perform pg_temp.forget('kitchen_receipt_apply');
end $old$;

CREATE OR REPLACE FUNCTION public.kitchen_stock_apply(p_item uuid, p_delta numeric, p_set numeric, p_state text, p_reason text, p_ref text, p_source text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  it kitchen_items;
  before_qty numeric;
  after_qty numeric;
begin
  select * into it from kitchen_items where id = p_item for update;
  if not found then
    return null;
  end if;

  if it.tracking = 'state' then
    if p_state is null then
      raise exception '% is tracked as in / low / out — pass a state', it.name;
    end if;
    update kitchen_items set state = p_state, stock_set = true, updated_at = now() where id = p_item returning * into it;
    insert into kitchen_stock_events (item_id, delta, new_state, reason, ref, source)
    values (p_item, null, p_state, p_reason, p_ref, coalesce(p_source, 'app'));
    return to_jsonb(it);
  end if;

  before_qty := coalesce(it.quantity, 0);
  if p_set is not null then
    after_qty := greatest(p_set, 0);
  elsif p_delta is not null then
    after_qty := greatest(before_qty + p_delta, 0);
  else
    raise exception '% is tracked as a number — pass a quantity or a change', it.name;
  end if;

  update kitchen_items set quantity = after_qty, stock_set = true, updated_at = now() where id = p_item returning * into it;
  insert into kitchen_stock_events (item_id, delta, new_state, reason, ref, source)
  values (p_item, after_qty - before_qty, null, p_reason, p_ref, coalesce(p_source, 'app'));
  return to_jsonb(it);
end
$function$;

CREATE OR REPLACE FUNCTION public.kitchen_extras_set(p_plan_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  made jsonb;
begin
  delete from kitchen_plan_extras where plan_id = p_plan_id;
  with ins as (
    insert into kitchen_plan_extras (plan_id, item_id, qty, packs, product_id)
    select p_plan_id, x.item_id, x.qty, x.packs, x.product_id
    from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(item_id uuid, qty numeric, packs numeric, product_id uuid)
    returning *
  )
  select coalesce(jsonb_agg(to_jsonb(ins)), '[]'::jsonb) into made from ins;
  return made;
end
$function$;

CREATE OR REPLACE FUNCTION public.kitchen_log_meal(p_log jsonb, p_plan_id uuid, p_plan_patch jsonb, p_stock jsonb, p_source text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  entry kitchen_log;
  s jsonb;
  held jsonb;
  was numeric;
  stock jsonb := '[]'::jsonb;
begin
  if p_plan_id is not null then
    update kitchen_plan
    set status = 'eaten', date = (p_plan_patch->>'date')::date, slot = p_plan_patch->>'slot', updated_at = now()
    where id = p_plan_id and status <> 'eaten';
    if not found then
      raise exception 'That planned meal is already logged as eaten.';
    end if;
  end if;

  insert into kitchen_log (eaten_on, slot, recipe_id, other_note, plan_id, source, items, plan_before)
  values (
    (p_log->>'eaten_on')::date,
    p_log->>'slot',
    (p_log->>'recipe_id')::uuid,
    p_log->>'other_note',
    p_plan_id,
    coalesce(p_source, 'app'),
    coalesce(p_log->'items', '[]'::jsonb),
    nullif(p_log->'plan_before', 'null'::jsonb)
  )
  returning * into entry;

  for s in select * from jsonb_array_elements(coalesce(p_stock, '[]'::jsonb)) loop
    select quantity into was from kitchen_items where id = (s->>'item_id')::uuid;
    held := kitchen_stock_apply((s->>'item_id')::uuid, (s->>'delta')::numeric, null, null, 'meal', entry.id::text, p_source);
    if held is null then
      raise exception 'That pantry item was deleted before the change landed, so nothing was written.';
    end if;
    stock := stock || jsonb_build_array(jsonb_build_object('item_id', s->>'item_id', 'was', was, 'item', held));
  end loop;

  return jsonb_build_object('log', to_jsonb(entry), 'stock', stock);
end
$function$;

CREATE OR REPLACE FUNCTION public.kitchen_log_undo(p_log_id uuid, p_plan_id uuid, p_plan_restore jsonb, p_source text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  entry kitchen_log;
  t record;
  held jsonb;
  was numeric;
  stock jsonb := '[]'::jsonb;
  restored kitchen_plan;
  plan_json jsonb := null;
begin
  select * into entry from kitchen_log where id = p_log_id for update;
  if not found then
    raise exception 'That log entry isn''t there. It may already have been undone.';
  end if;

  for t in
    select item_id, sum(delta) as took
    from kitchen_stock_events
    where ref = p_log_id::text and reason = 'meal' and delta is not null
    group by item_id
    having sum(delta) <> 0
    order by min(at), item_id
  loop
    select quantity into was from kitchen_items where id = t.item_id;
    held := kitchen_stock_apply(t.item_id, -t.took, null, null, 'undo', 'undo ' || p_log_id::text, p_source);
    -- An item deleted since the meal has nothing to put back; that doesn't stop the undo.
    if held is not null then
      stock := stock || jsonb_build_array(jsonb_build_object('item_id', t.item_id, 'was', was, 'item', held));
    end if;
  end loop;

  if p_plan_id is not null and p_plan_restore is not null then
    update kitchen_plan
    set status = p_plan_restore->>'status',
        date = (p_plan_restore->>'date')::date,
        slot = p_plan_restore->>'slot',
        deferred_at = (p_plan_restore->>'deferred_at')::timestamptz,
        deferred_from = (p_plan_restore->>'deferred_from')::date,
        hold_until = (p_plan_restore->>'hold_until')::timestamptz,
        updated_at = now()
    where id = p_plan_id
    returning * into restored;
    if found then
      plan_json := to_jsonb(restored);
    end if;
  end if;

  delete from kitchen_log where id = p_log_id;
  return jsonb_build_object('stock', stock, 'plan', plan_json);
end
$function$;

CREATE OR REPLACE FUNCTION public.kitchen_recipe_save(p_id uuid, p_fields jsonb, p_ingredients jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  rid uuid := p_id;
  f jsonb := coalesce(p_fields, '{}'::jsonb);
begin
  if rid is null then
    insert into kitchen_recipes (name, spoons, minutes, slots, work_lunch, steps, notes, archived, kept_at)
    values (
      f->>'name',
      coalesce((f->>'spoons')::smallint, 2),
      coalesce((f->>'minutes')::smallint, 15),
      coalesce((select array_agg(v) from jsonb_array_elements_text(f->'slots') as v), '{}'::text[]),
      coalesce((f->>'work_lunch')::boolean, false),
      f->>'steps',
      coalesce(f->>'notes', ''),
      coalesce((f->>'archived')::boolean, false),
      (f->>'kept_at')::timestamptz
    )
    returning id into rid;
  else
    update kitchen_recipes set
      name = case when f ? 'name' then f->>'name' else name end,
      spoons = case when f ? 'spoons' then (f->>'spoons')::smallint else spoons end,
      minutes = case when f ? 'minutes' then (f->>'minutes')::smallint else minutes end,
      slots = case when f ? 'slots' then coalesce((select array_agg(v) from jsonb_array_elements_text(f->'slots') as v), '{}'::text[]) else slots end,
      work_lunch = case when f ? 'work_lunch' then (f->>'work_lunch')::boolean else work_lunch end,
      steps = case when f ? 'steps' then f->>'steps' else steps end,
      notes = case when f ? 'notes' then coalesce(f->>'notes', '') else notes end,
      archived = case when f ? 'archived' then (f->>'archived')::boolean else archived end,
      kept_at = case when f ? 'kept_at' then (f->>'kept_at')::timestamptz else kept_at end,
      updated_at = now()
    where id = rid;
    if not found then
      raise exception 'No such recipe.';
    end if;
  end if;

  if p_ingredients is not null then
    delete from kitchen_recipe_ingredients where recipe_id = rid;
    insert into kitchen_recipe_ingredients (recipe_id, item_id, amount, is_sprinkle)
    select rid, x.item_id, x.amount, coalesce(x.is_sprinkle, false)
    from jsonb_to_recordset(p_ingredients) as x(item_id uuid, amount numeric, is_sprinkle boolean);
  end if;

  return rid;
end
$function$;

CREATE OR REPLACE FUNCTION public.kitchen_receipt_apply(p_fingerprint text, p_ref text, p_source text, p_lines jsonb, p_changes jsonb, p_again boolean, p_receipt_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  held_row kitchen_receipts;
  known_as text := nullif(btrim(p_receipt_key), '');
  before_ids uuid[] := '{}';
  first_at timestamptz := null;
  first_lines jsonb := '[]'::jsonb;
  changes jsonb := coalesce(p_changes, '[]'::jsonb);
  had jsonb := '[]'::jsonb;
  unread jsonb := '{}'::jsonb;
  seen_now jsonb := '{}'::jsonb;
  newly jsonb := '[]'::jsonb;
  newly_items jsonb := '[]'::jsonb;
  results jsonb := '[]'::jsonb;
  c jsonb;
  k text;
  item text;
  n_before integer;
  n_first integer;
  n_now integer;
  n_unread integer;
  held jsonb;
begin
  -- Receipts take turns here, so two copies arriving together can't both be the first.
  perform pg_advisory_xact_lock(hashtext('kitchen_receipt'));

  if not coalesce(p_again, false) then
    select * into held_row from kitchen_receipts
    where fingerprint = p_fingerprint and added_at > now() - interval '24 hours'
    order by added_at desc limit 1;
    known_as := coalesce(known_as, held_row.receipt_key);

    select coalesce(array_agg(r.id), '{}'), min(r.added_at) into before_ids, first_at
    from kitchen_receipts r
    where r.id = held_row.id or r.receipt_key = known_as;

    select r.lines into first_lines from kitchen_receipts r
    where r.id = any(before_ids) order by r.added_at, r.nth limit 1;

    -- Every line added from this receipt so far, and the item it went to.
    select coalesce(jsonb_agg(jsonb_build_object('key', e.key, 'item', r.applied_items->>(e.ord - 1)::integer)), '[]'::jsonb) into had
    from kitchen_receipts r, jsonb_array_elements_text(r.applied) with ordinality as e(key, ord)
    where r.id = any(before_ids);

    -- Of those, the ones this reading doesn't have in the same words: how many, for each item.
    select coalesce(jsonb_object_agg(left_over.item, left_over.n), '{}'::jsonb) into unread
    from (
      select h.item, count(*) as n
      from (
        select e->>'key' as key, e->>'item' as item, row_number() over (partition by e->>'key') as nth
        from jsonb_array_elements(had) as e
      ) h
      where h.item is not null
        and h.nth > (select count(*) from jsonb_array_elements(changes) as s where s->>'key' = h.key)
      group by h.item
    ) left_over;
  end if;

  if held_row.id is null then
    insert into kitchen_receipts (fingerprint, nth, ref, source, lines, receipt_key)
    values (
      p_fingerprint,
      (select coalesce(max(nth), 0) + 1 from kitchen_receipts where fingerprint = p_fingerprint),
      p_ref, coalesce(p_source, 'app'), coalesce(p_lines, '[]'::jsonb), known_as
    )
    returning * into held_row;
  end if;

  for c in select * from jsonb_array_elements(changes) loop
    k := c->>'key';
    item := c->>'item_id';
    -- How many of this line were added before, how many were on the first reading, and which one of them this is.
    select count(*) into n_before from jsonb_array_elements(had) as e where e->>'key' = k;
    select count(*) into n_first from jsonb_array_elements(first_lines) as e where e->>'key' = k;
    n_now := coalesce((seen_now->>k)::integer, 0) + 1;
    seen_now := jsonb_set(seen_now, array[k], to_jsonb(n_now));
    if n_now <= n_before then
      results := results || jsonb_build_array(jsonb_build_object('skipped', true));
      continue;
    end if;
    n_unread := coalesce((unread->>item)::integer, 0);
    if n_now > n_first and n_unread > 0 then
      unread := jsonb_set(unread, array[item], to_jsonb(n_unread - 1));
      results := results || jsonb_build_array(jsonb_build_object('skipped', true, 'reworded', true));
      continue;
    end if;
    held := kitchen_stock_apply((c->>'item_id')::uuid, (c->>'delta')::numeric, null, c->>'state', 'receipt', p_ref, p_source);
    if held is null then
      raise exception 'A pantry item on this receipt was deleted before it could be added, so nothing was added.';
    end if;
    newly := newly || jsonb_build_array(k);
    newly_items := newly_items || jsonb_build_array(item);
    results := results || jsonb_build_array(jsonb_build_object('item', held));
  end loop;

  update kitchen_receipts
  set applied = applied || newly, applied_items = applied_items || newly_items, receipt_key = coalesce(receipt_key, known_as)
  where id = held_row.id;
  return jsonb_build_object('again_of', first_at, 'results', results);
end
$function$;

-- ── Locks ──────────────────────────────────────────────────────────────────

do $locks$ begin
  perform pg_temp.lock_table('kitchen_items');
  perform pg_temp.lock_table('kitchen_list');
  perform pg_temp.lock_table('kitchen_log');
  perform pg_temp.lock_table('kitchen_plan');
  perform pg_temp.lock_table('kitchen_plan_extras');
  perform pg_temp.lock_table('kitchen_products');
  perform pg_temp.lock_table('kitchen_receipts');
  perform pg_temp.lock_table('kitchen_recipe_ingredients');
  perform pg_temp.lock_table('kitchen_recipes');
  perform pg_temp.lock_table('kitchen_stock_events');
  perform pg_temp.lock_function('kitchen_stock_apply');
  perform pg_temp.lock_function('kitchen_extras_set');
  perform pg_temp.lock_function('kitchen_log_meal');
  perform pg_temp.lock_function('kitchen_log_undo');
  perform pg_temp.lock_function('kitchen_recipe_save');
  perform pg_temp.lock_function('kitchen_receipt_apply');
end $locks$;

-- ── To start with ──────────────────────────────────────────────────────────

do $room$ begin
  perform pg_temp.room_is('kitchen', 'The Kitchen', 'ti-tools-kitchen-2');
end $room$;

-- Where its numbers start. All of them can be changed in the Fuse Box.
insert into preferences (key, value) values
  ('kitchen.settings', '{
    "ha_list": "Shopping list",
    "pepsi_item": "",
    "repeat_days": 2,
    "ages_days": 42,
    "favourite_days": 60,
    "lunch_until": "14:30",
    "breakfast_until": "11:00",
    "carry_over_days": 14,
    "breakfast_items": ["Bread", "Eggs", "Yoghurt"]
  }'::jsonb)
on conflict (key) do nothing;
