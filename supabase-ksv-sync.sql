-- Im SQL Editor des privaten Supabase-Projekts ausführen.
begin;

create schema if not exists ksv_private;
revoke all on schema ksv_private from public, anon, authenticated;

create table if not exists ksv_private.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  can_write boolean not null default true
);
alter table ksv_private.members add column if not exists can_write boolean not null default true;

create table if not exists ksv_private.workspace (
  singleton boolean primary key default true check (singleton),
  workspace_id uuid not null unique default gen_random_uuid(),
  revision bigint not null default 0,
  state jsonb not null default '{"bewerbe":{},"schuetzen":{},"ergebnisse":{},"geloescht":{},"konflikte":{}}'
);
alter table ksv_private.workspace add column if not exists lineage_id uuid;
insert into ksv_private.workspace (workspace_id, lineage_id)
  select seed, seed from gen_random_uuid() as initial(seed)
  where not exists (select 1 from ksv_private.workspace where singleton)
  on conflict (singleton) do nothing;
update ksv_private.workspace set lineage_id = workspace_id where lineage_id is null;
alter table ksv_private.workspace alter column lineage_id set not null;

create table if not exists ksv_private.restore_backups (
  restored_revision bigint primary key,
  saved_at timestamptz not null default now(),
  saved_by uuid not null,
  state jsonb not null
);

create table if not exists ksv_private.history (
  revision bigint primary key,
  change_id uuid not null unique,
  saved_at timestamptz not null default now(),
  saved_by uuid not null,
  state jsonb,
  state_hash bytea
);
alter table ksv_private.history add column if not exists state_hash bytea;
alter table ksv_private.history alter column state drop not null;
update ksv_private.history set state_hash = sha256(convert_to(state::text, 'UTF8')) where state_hash is null;
alter table ksv_private.history alter column state_hash set not null;
create index if not exists ksv_history_saved_state on ksv_private.history (saved_at) where state is not null;

alter table ksv_private.members enable row level security;
alter table ksv_private.workspace enable row level security;
alter table ksv_private.history enable row level security;
alter table ksv_private.restore_backups enable row level security;
revoke all on all tables in schema ksv_private from public, anon, authenticated;

create or replace function public.ksv_team_read(known_revision bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_workspace ksv_private.workspace%rowtype;
  may_write boolean;
begin
  select can_write into may_write from ksv_private.members where user_id = auth.uid();
  if not found then
    raise insufficient_privilege using message = 'Kein Zugang zur KSV-Datenbank';
  end if;
  select * into strict current_workspace from ksv_private.workspace where singleton;
  return jsonb_build_object(
    'version', 1, 'workspace', current_workspace.workspace_id, 'lineage', current_workspace.lineage_id,
    'revision', current_workspace.revision, 'can_write', may_write,
    'state', case when known_revision = current_workspace.revision then null else current_workspace.state end
  );
end;
$$;

create or replace function ksv_private.ksv_validate_state(previous_state jsonb, next_state jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  item record;
  value jsonb;
  event jsonb;
  old_event jsonb;
begin
  for item in
    select c.kind, entry.id, entry.payload
    from unnest(array['bewerbe','schuetzen','ergebnisse','geloescht','konflikte']) as c(kind)
    cross join lateral jsonb_each(next_state -> c.kind) as entry(id, payload)
    where entry.payload is distinct from (previous_state -> c.kind -> entry.id)
  loop
    if jsonb_typeof(item.payload) is distinct from 'object' or
       jsonb_typeof(item.payload -> 'id') is distinct from 'string' or
       item.payload ->> 'id' is distinct from item.id or
       item.id in ('__proto__', 'prototype', 'constructor') or
       item.id !~ '^[A-Za-z0-9_~-]+$' then
      raise invalid_parameter_value using message = 'Ungültige Eintragskennung';
    end if;
    if item.kind = 'bewerbe' then
      if jsonb_typeof(item.payload -> 'name') is distinct from 'string' or
         nullif(btrim(item.payload ->> 'name'), '') is null or
         jsonb_typeof(item.payload -> 'serien') is distinct from 'array' then
        raise invalid_parameter_value using message = 'Ungültiger Bewerb';
      end if;
      if jsonb_array_length(item.payload -> 'serien') = 0 then
        raise invalid_parameter_value using message = 'Bewerb ohne Serienprogramm';
      end if;
      for value in select jsonb_array_elements(item.payload -> 'serien')
      loop
        if jsonb_typeof(value) is distinct from 'object' or
           coalesce(value ->> 'schuss', '5') !~ '^[1-9][0-9]*$' or
           coalesce(value ->> 'maxRing', '10') !~ '^[0-9]+([.][0-9]+)?$' or
           coalesce(value ->> 'minRing', '0') !~ '^-?[0-9]+([.][0-9]+)?$' then
          raise invalid_parameter_value using message = 'Ungültiges Serienprogramm';
        end if;
      end loop;
      if (item.payload ? 'teilnehmer' and jsonb_typeof(item.payload -> 'teilnehmer') is distinct from 'array') or
         (item.payload ? 'plan' and jsonb_typeof(item.payload -> 'plan') is distinct from 'array') then
        raise invalid_parameter_value using message = 'Ungültige Aufstellung oder Teilnehmerliste';
      end if;
      if item.payload ? 'zahlungen' then
        if jsonb_typeof(item.payload -> 'zahlungen') is distinct from 'object' then
          raise invalid_parameter_value using message = 'Ungültige Zahlungsliste';
        end if;
        if exists (
          select 1 from jsonb_each(item.payload -> 'zahlungen') as z(id, data)
          where jsonb_typeof(z.data) is distinct from 'object'
            or coalesce(z.data ->> 'antritt','') !~ '^(plan|ergebnis)-[A-Za-z0-9_~-]+$'
            or coalesce(z.data ->> 'sid','') !~ '^[A-Za-z0-9_~-]+$'
            or z.id is distinct from concat(z.data ->> 'antritt','~',z.data ->> 'sid')
            or jsonb_typeof(z.data -> 'cent') is distinct from 'number'
            or not case when z.data ->> 'cent' ~ '^[0-9]{1,16}$'
                        then (z.data ->> 'cent')::numeric <= 9007199254740991 else false end
            or exists (select 1 from unnest(array['antritt','sid','name','datum','zeit','stand']) as f(name)
                       where jsonb_typeof(z.data -> f.name) is distinct from 'string')
        ) then
          raise invalid_parameter_value using message = 'Ungültige Zahlung für einen Antritt';
        end if;
      end if;
      for value in select jsonb_array_elements(coalesce(item.payload -> 'teilnehmer','[]'::jsonb))
      loop
        if jsonb_typeof(value -> 'sid') is distinct from 'string' or
           not (next_state -> 'schuetzen' ? (value ->> 'sid')) then
          raise invalid_parameter_value using message = 'Ungültige Teilnehmerzuordnung';
        end if;
        if value ? 'bezahltGeprueft' and jsonb_typeof(value -> 'bezahltGeprueft') is distinct from 'boolean' then
          raise invalid_parameter_value using message = 'Ungültiger Prüfstatus für ein altes Bezahlt-Häkchen';
        end if;
      end loop;
      for value in select jsonb_array_elements(coalesce(item.payload -> 'plan','[]'::jsonb))
      loop
        if jsonb_typeof(value -> 'id') is distinct from 'string' or
           jsonb_typeof(value -> 'staende') is distinct from 'array' then
          raise invalid_parameter_value using message = 'Ungültige Startzeit in der Aufstellung';
        end if;
        if exists (select 1 from jsonb_array_elements(value -> 'staende') as seat(data)
                   where jsonb_typeof(seat.data -> 'stand') not in ('string','number')
                      or seat.data ->> 'stand' is null) then
          raise invalid_parameter_value using message = 'Ungültiger Stand in der Aufstellung';
        end if;
      end loop;
      old_event := previous_state -> 'bewerbe' -> item.id;
      if old_event is not null and
         (old_event -> 'serien', old_event -> 'programm', old_event -> 'zehntel')
           is distinct from (item.payload -> 'serien', item.payload -> 'programm', item.payload -> 'zehntel') and
         exists (select 1 from jsonb_each(previous_state -> 'ergebnisse') as old_result(id, data)
                 where old_result.data ->> 'bewerbId' = item.id and next_state -> 'ergebnisse' ? old_result.id) then
        raise invalid_parameter_value using message = 'Serienprogramm hat bereits Ergebnisse';
      end if;
    elsif item.kind = 'schuetzen' then
      if exists (select 1 from unnest(array['vorname','nachname','verein','email','wbkNr','notiz']) as field(name)
                 where item.payload -> field.name is not null and jsonb_typeof(item.payload -> field.name) not in ('string','null')) then
        raise invalid_parameter_value using message = 'Ungültige Personendaten';
      end if;
    elsif item.kind = 'ergebnisse' then
      event := next_state -> 'bewerbe' -> (item.payload ->> 'bewerbId');
      if event is null or
         (nullif(item.payload ->> 'sid','') is not null and not (next_state -> 'schuetzen' ? (item.payload ->> 'sid'))) or
         jsonb_typeof(item.payload -> 'serien') is distinct from 'array' or
         coalesce(item.payload ->> 'kal','') not in ('','GK','KK') then
        raise invalid_parameter_value using message = 'Ergebnis oder Zuordnung ungültig';
      end if;
      if jsonb_typeof(event -> 'serien') is distinct from 'array' then
        raise invalid_parameter_value using message = 'Bewerb ohne gültiges Serienprogramm';
      end if;
      if jsonb_array_length(item.payload -> 'serien') > jsonb_array_length(event -> 'serien') or
         exists (select 1 from jsonb_array_elements_text(item.payload -> 'serien') as serie(punkte)
                 where punkte is not null and punkte <> '' and punkte !~ '^-?[0-9]+([.][0-9]+)?$') then
        raise invalid_parameter_value using message = 'Ungültige Serienwerte';
      end if;
      if coalesce(jsonb_typeof(item.payload -> 'xs'), 'null') not in ('array','null') or
         coalesce(jsonb_typeof(item.payload -> 'schuss'), 'null') not in ('array','null') then
        raise invalid_parameter_value using message = 'Ungültige Innenzehner oder Einzelschüsse';
      end if;
      if item.payload ? 'antrittStatus' and
         coalesce(item.payload ->> 'antrittStatus', '') not in ('wartet','ausgeschlossen') then
        raise invalid_parameter_value using message = 'Ungültiger Status für den Antritt';
      end if;
      if exists (select 1 from jsonb_array_elements_text(nullif(item.payload -> 'xs','null'::jsonb)) as inner_ten(wert)
                 where wert is not null and wert <> '' and wert !~ '^[0-9]+$') or
         exists (select 1 from jsonb_array_elements(nullif(item.payload -> 'schuss','null'::jsonb)) as shot(wert)
                 where jsonb_typeof(wert) not in ('string','null')) then
        raise invalid_parameter_value using message = 'Ungültige Innenzehner oder Einzelschüsse';
      end if;
      if exists (
        select 1
        from jsonb_array_elements_text(item.payload -> 'serien') with ordinality as r(punkte,n)
        cross join lateral (select event -> 'serien' -> (r.n::integer-1) as serie) as definition
        where nullif(r.punkte,'')::numeric not between
          least(0,coalesce((definition.serie ->> 'minRing')::numeric,0)) * coalesce((definition.serie ->> 'schuss')::numeric,5)
          and coalesce((definition.serie ->> 'maxRing')::numeric,10) * coalesce((definition.serie ->> 'schuss')::numeric,5)
      ) then
        raise invalid_parameter_value using message = 'Ergebnis außerhalb des Serienprogramms';
      end if;
    elsif item.kind = 'geloescht' then
      if coalesce(item.payload ->> 'coll','') not in ('bewerbe','schuetzen','ergebnisse') or
         nullif(item.payload ->> 'rid','') is null or item.id <> concat(item.payload ->> 'coll','~',item.payload ->> 'rid') or
         jsonb_typeof(item.payload -> 'zeit') is distinct from 'string' then
        raise invalid_parameter_value using message = 'Ungültige Löschmarkierung';
      end if;
    elsif coalesce(item.payload ->> 'collection','') not in ('bewerbe','schuetzen','ergebnisse') or
          jsonb_typeof(item.payload -> 'record') is distinct from 'string' or
          jsonb_typeof(item.payload -> 'path') is distinct from 'array' or
          jsonb_typeof(item.payload -> 'lokal') is distinct from 'object' or
          jsonb_typeof(item.payload -> 'gemeinsam') is distinct from 'object' then
      raise invalid_parameter_value using message = 'Ungültiger Abgleichkonflikt';
    end if;
  end loop;
  if exists (
    select 1 from jsonb_each(next_state -> 'ergebnisse') as r(id,data)
    where (previous_state -> 'bewerbe' ? (r.data ->> 'bewerbId') and not (next_state -> 'bewerbe' ? (r.data ->> 'bewerbId')))
       or (previous_state -> 'schuetzen' ? (r.data ->> 'sid') and not (next_state -> 'schuetzen' ? (r.data ->> 'sid')))
  ) then
    raise invalid_parameter_value using message = 'Löschung würde Ergebnisse ohne Zuordnung hinterlassen';
  end if;
  if exists (
    with limits as (
      select id, case when trim(data ->> 'maxAntritte') ~ '^[+]?[0-9]{1,24}([.][0-9]{1,12})?([eE][+-]?[0-9]{1,3})?$'
                      then trim(data ->> 'maxAntritte')::numeric else 0 end as antrittlimit
      from jsonb_each(next_state -> 'bewerbe') as b(id,data)
    )
    select 1 from jsonb_each(next_state -> 'ergebnisse') as r(id,data)
    join limits on limits.id = (r.data ->> 'bewerbId')
    where nullif(r.data ->> 'sid','') is not null and not (r.data ? 'antrittStatus')
      and antrittlimit between 1 and 9007199254740991 and trunc(antrittlimit) = antrittlimit
    group by limits.id, antrittlimit, r.data ->> 'sid'
    having count(*) > antrittlimit
  ) then
    raise invalid_parameter_value using message = 'Zu viele gewertete Antritte für eine Person';
  end if;
end;
$$;

-- Alte Momentaufnahmen entfernen. Kennung und Prüfsumme bleiben für Wiederholungen eines bestätigten Speichervorgangs erhalten.
create or replace function ksv_private.ksv_prune_history()
returns void
language sql
set search_path = ''
as $$
  update ksv_private.history set state = null
  where state is not null and saved_at < now() - interval '30 days';
  delete from ksv_private.restore_backups
  where saved_at < now() - interval '30 days';
$$;
revoke all on function ksv_private.ksv_validate_state(jsonb, jsonb) from public, anon, authenticated;
revoke all on function ksv_private.ksv_prune_history() from public, anon, authenticated;
select ksv_private.ksv_prune_history();

create or replace function public.ksv_team_commit(
  expected_revision bigint, target_workspace uuid, change_id uuid, next_state jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_workspace ksv_private.workspace%rowtype;
  next_revision bigint;
  previous_attempt ksv_private.history%rowtype;
  actor uuid := auth.uid();
  may_write boolean;
  next_hash bytea;
begin
  select can_write into may_write from ksv_private.members where user_id = actor;
  if not found then
    raise insufficient_privilege using message = 'Kein Zugang zur KSV-Datenbank';
  end if;
  if not may_write then
    raise sqlstate 'PT403' using message = 'Dieses Konto darf die KSV-Datenbank nur lesen';
  end if;
  if expected_revision is null or expected_revision < 0 or target_workspace is null or change_id is null
    or jsonb_typeof(next_state) is distinct from 'object'
    or exists (
      select 1 from unnest(array['bewerbe','schuetzen','ergebnisse','geloescht','konflikte']) as collection(name)
      where jsonb_typeof(next_state -> collection.name) is distinct from 'object'
    )
  then
    raise invalid_parameter_value using message = 'Ungültiger KSV-Datenstand';
  end if;

  select * into strict current_workspace from ksv_private.workspace where singleton for update;
  if target_workspace <> current_workspace.workspace_id then
    raise sqlstate 'PT409' using message = 'KSV-Datenbestand wurde ausgetauscht';
  end if;

  next_hash := sha256(convert_to(next_state::text, 'UTF8'));
  select * into previous_attempt from ksv_private.history as h where h.change_id = ksv_team_commit.change_id;
  if found then
    if previous_attempt.revision <> expected_revision + 1 or previous_attempt.state_hash <> next_hash then
      raise invalid_parameter_value using message = 'Änderungskennung wurde bereits verwendet';
    end if;
    next_revision := previous_attempt.revision;
  elsif current_workspace.revision = expected_revision then
    perform ksv_private.ksv_validate_state(current_workspace.state, next_state);
    next_revision := expected_revision + 1;
    update ksv_private.workspace set revision = next_revision, state = next_state where singleton;
    insert into ksv_private.history (revision, change_id, saved_by, state, state_hash)
      values (next_revision, ksv_team_commit.change_id, actor, next_state, next_hash);
    perform ksv_private.ksv_prune_history();
  end if;
  return jsonb_build_object(
    'version', 1, 'workspace', current_workspace.workspace_id, 'accepted', next_revision is not null,
    'revision', coalesce(next_revision, current_workspace.revision)
  );
end;
$$;

create or replace function public.ksv_team_restore(
  expected_revision bigint, target_workspace uuid, next_state jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_workspace ksv_private.workspace%rowtype;
  actor uuid := auth.uid();
  replacement_id uuid := gen_random_uuid();
  next_revision bigint;
  saved_at timestamptz;
  kinds constant text[] := array['bewerbe','schuetzen','ergebnisse','geloescht','konflikte'];
begin
  if not exists (select 1 from ksv_private.members where user_id = actor and can_write) then
    raise sqlstate 'PT403' using message = 'Schreibberechtigung für die Wiederherstellung erforderlich';
  end if;
  if expected_revision is null or expected_revision < 0 or target_workspace is null or
     jsonb_typeof(next_state) is distinct from 'object' or
     next_state - array_append(kinds,'planungen') <> '{}'::jsonb or
     (next_state ? 'planungen' and jsonb_typeof(next_state -> 'planungen') is distinct from 'object') or
     exists (select 1 from unnest(kinds) as kind(name)
             where jsonb_typeof(next_state -> kind.name) is distinct from 'object') then
    raise invalid_parameter_value using message = 'Ungültiger KSV-Backup-Datenstand';
  end if;

  select * into strict current_workspace from ksv_private.workspace where singleton for update;
  if current_workspace.workspace_id <> target_workspace or current_workspace.revision <> expected_revision then
    return jsonb_build_object('accepted', false);
  end if;
  -- Die Datei ist ein eigener, vollständiger Datenstand. Referenzen und Serien werden darin geprüft.
  perform ksv_private.ksv_validate_state('{}'::jsonb, next_state);
  next_revision := current_workspace.revision + 1;
  insert into ksv_private.restore_backups (restored_revision, saved_by, state)
    values (next_revision, actor, current_workspace.state) returning restore_backups.saved_at into saved_at;
  update ksv_private.workspace
    set workspace_id = replacement_id, revision = next_revision, state = next_state where singleton;
  perform ksv_private.ksv_prune_history();
  return jsonb_build_object('accepted', true, 'version', 1, 'workspace', replacement_id,
    'lineage', current_workspace.lineage_id, 'revision', next_revision, 'saved_at', saved_at);
end;
$$;

create or replace function public.ksv_team_restore_backup()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved ksv_private.restore_backups%rowtype;
begin
  if not exists (select 1 from ksv_private.members where user_id = auth.uid() and can_write) then
    raise sqlstate 'PT403' using message = 'Schreibberechtigung für den Zugriff auf die Sicherung erforderlich';
  end if;
  select * into saved from ksv_private.restore_backups
    where saved_at >= now() - interval '30 days' order by restored_revision desc limit 1;
  return jsonb_build_object('saved_at', saved.saved_at, 'state', saved.state);
end;
$$;

revoke all on function public.ksv_team_read(bigint) from public, anon, authenticated;
revoke all on function public.ksv_team_commit(bigint, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ksv_team_read(bigint) to authenticated;
grant execute on function public.ksv_team_commit(bigint, uuid, uuid, jsonb) to authenticated;
revoke all on function public.ksv_team_restore(bigint, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.ksv_team_restore_backup() from public, anon, authenticated;
grant execute on function public.ksv_team_restore(bigint, uuid, jsonb) to authenticated;
grant execute on function public.ksv_team_restore_backup() to authenticated;

-- Bei aktiviertem Supabase Cron werden alte Momentaufnahmen auch ohne neue Speicherungen bereinigt.
do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('ksv-versionshistorie-bereinigen', '17 3 * * *', 'select ksv_private.ksv_prune_history()');
  end if;
end;
$$;

commit;
