-- Ergänzung zu supabase-ksv-sync.sql im bestehenden KSV-Projekt.
-- Anschließend im SQL Editor ksv_private.mitgliedspasswort_setzen(text) aufrufen.
begin;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

do $$
begin
  if to_regprocedure('extensions.crypt(text,text)') is null
      or to_regprocedure('extensions.gen_salt(text,integer)') is null then
    raise exception 'pgcrypto muss im Supabase-Schema extensions verfügbar sein.';
  end if;
end;
$$;

create table if not exists ksv_private.mitgliedsbeitraege (
  schuetzen_id text not null,
  jahr integer not null check (jahr between 2000 and 9999),
  ksv_aktiv boolean,
  sslv_aktiv boolean,
  primary key (schuetzen_id, jahr)
);

alter table ksv_private.mitgliedsbeitraege enable row level security;
revoke all on ksv_private.mitgliedsbeitraege from public, anon, authenticated;

create table if not exists ksv_private.mitgliedsschutz (
  singleton boolean primary key default true check (singleton),
  passwort_hash text not null,
  passwort_version uuid not null default gen_random_uuid()
);

create table if not exists ksv_private.mitgliedsfreigaben (
  token uuid primary key default gen_random_uuid(),
  user_id uuid not null references ksv_private.members(user_id) on delete cascade,
  session_id text not null,
  workspace_id uuid not null,
  passwort_version uuid not null,
  gueltig_bis timestamptz not null
);

create table if not exists ksv_private.mitgliedsversuche (
  user_id uuid primary key references ksv_private.members(user_id) on delete cascade,
  fehler integer not null default 0,
  fenster_bis timestamptz not null default '-infinity'
);

alter table ksv_private.mitgliedsschutz enable row level security;
alter table ksv_private.mitgliedsfreigaben enable row level security;
alter table ksv_private.mitgliedsversuche enable row level security;
revoke all on ksv_private.mitgliedsschutz, ksv_private.mitgliedsfreigaben, ksv_private.mitgliedsversuche
  from public, anon, authenticated;

create or replace function ksv_private.mitgliedspasswort_setzen(neues_passwort text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(octet_length(neues_passwort), 0) not between 1 and 72 then
    raise invalid_parameter_value using message = 'Das Passwort muss 1 bis 72 Byte lang sein.';
  end if;

  insert into ksv_private.mitgliedsschutz (singleton, passwort_hash)
    values (true, extensions.crypt(neues_passwort, extensions.gen_salt('bf', 12)))
    on conflict (singleton) do update
      set passwort_hash = excluded.passwort_hash, passwort_version = gen_random_uuid();
end;
$$;

create or replace function public.ksv_team_mitgliedsbeitraege_freischalten(target_workspace uuid, passwort text)
returns jsonb
language plpgsql
security definer set search_path = ''
as $$
declare
  benutzer uuid := auth.uid();
  sitzung text := auth.jwt() ->> 'session_id';
  schutz ksv_private.mitgliedsschutz%rowtype;
  versuch ksv_private.mitgliedsversuche%rowtype;
  jetzt timestamptz;
  neuer_token uuid;
begin
  if nullif(sitzung, '') is null or not exists (
    select 1 from ksv_private.members where user_id = benutzer
  ) then
    raise sqlstate 'PT403' using message = 'Kein Zugriff auf die Mitgliedsbeiträge.';
  end if;
  if not exists (
    select 1 from ksv_private.workspace where singleton and workspace_id = target_workspace
  ) then
    raise sqlstate 'PT409' using message = 'Bitte zuerst die gemeinsame Datenbank abgleichen.';
  end if;
  select * into schutz from ksv_private.mitgliedsschutz where singleton;
  if not found then
    return jsonb_build_object('status', 'nicht_eingerichtet');
  end if;

  insert into ksv_private.mitgliedsversuche (user_id) values (benutzer) on conflict do nothing;
  select * into strict versuch from ksv_private.mitgliedsversuche where user_id = benutzer for update;
  jetzt := clock_timestamp();
  if versuch.fenster_bis <= jetzt then
    versuch.fehler := 0;
    versuch.fenster_bis := jetzt + interval '10 minutes';
  elsif versuch.fehler >= 5 then
    return jsonb_build_object('status', 'gesperrt');
  end if;

  if coalesce(octet_length(passwort), 0) not between 1 and 72
      or extensions.crypt(passwort, schutz.passwort_hash) is distinct from schutz.passwort_hash then
    update ksv_private.mitgliedsversuche
      set fehler = versuch.fehler + 1, fenster_bis = versuch.fenster_bis
      where user_id = benutzer;
    return jsonb_build_object('status', 'falsch');
  end if;

  update ksv_private.mitgliedsversuche
    set fehler = 0, fenster_bis = '-infinity' where user_id = benutzer;
  delete from ksv_private.mitgliedsfreigaben where user_id = benutzer and gueltig_bis <= jetzt;
  insert into ksv_private.mitgliedsfreigaben (user_id, session_id, workspace_id, passwort_version, gueltig_bis)
    values (benutzer, sitzung, target_workspace, schutz.passwort_version, jetzt + interval '30 minutes')
    returning token into neuer_token;
  return jsonb_build_object('status', 'ok', 'freigabe', neuer_token, 'gueltig_in', 1800);
end;
$$;

create or replace function ksv_private.mitgliedsfreigabe_pruefen(target_workspace uuid, freigabe uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not exists (
    select 1 from ksv_private.mitgliedsfreigaben as f
    join ksv_private.mitgliedsschutz as s on s.passwort_version = f.passwort_version
    where f.token = freigabe and f.user_id = auth.uid()
      and f.session_id = (auth.jwt() ->> 'session_id')
      and f.workspace_id = target_workspace and f.gueltig_bis > statement_timestamp()
  ) then
    raise sqlstate 'PT412' using message = 'Die Freigabe ist abgelaufen. Bitte KSV Siemens erneut öffnen.';
  end if;
end;
$$;

drop function if exists public.ksv_team_mitgliedsbeitraege(uuid, integer[]);
drop function if exists public.ksv_team_mitgliedsbeitraege_import(uuid, jsonb);

create or replace function public.ksv_team_mitgliedsbeitraege(target_workspace uuid, jahre integer[], freigabe uuid)
returns jsonb
language plpgsql
stable
security definer set search_path = ''
as $$
declare
  schuetzen jsonb;
  may_write boolean;
begin
  select can_write into may_write from ksv_private.members where user_id = auth.uid();
  if not found then
    raise sqlstate 'PT403' using message = 'Kein Zugriff auf die Mitgliedsbeiträge.';
  end if;
  perform ksv_private.mitgliedsfreigabe_pruefen(target_workspace, freigabe);
  if coalesce(cardinality(jahre), 0) not between 1 and 2
     or exists (select 1 from unnest(jahre) as j where j is null or j not between 2000 and 9999) then
    raise invalid_parameter_value using message = 'Ungültiges Beitragsjahr.';
  end if;
  select state -> 'schuetzen' into schuetzen from ksv_private.workspace
    where singleton and workspace_id = target_workspace;
  if not found then
    raise sqlstate 'PT409' using message = 'Bitte zuerst die gemeinsame Datenbank abgleichen.';
  end if;

  return jsonb_build_object('can_write', may_write, 'eintraege', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.schuetzen_id, 'jahr', m.jahr, 'ksv', m.ksv_aktiv, 'sslv', m.sslv_aktiv
    ) order by m.jahr, m.schuetzen_id)
    from ksv_private.mitgliedsbeitraege as m
    where m.jahr = any (jahre)
      and lower(regexp_replace(btrim(schuetzen -> m.schuetzen_id ->> 'verein'), '[[:space:]-]+', ' ', 'g')) = 'ksv siemens'
  ), '[]'::jsonb));
end;
$$;

create or replace function public.ksv_team_mitgliedsbeitraege_speichern(target_workspace uuid, eintraege jsonb, freigabe uuid)
returns integer
language plpgsql
security definer set search_path = ''
as $$
declare
  schuetzen jsonb;
  eintrag jsonb;
  person text;
  anzahl integer;
begin
  if not exists (select 1 from ksv_private.members where user_id = auth.uid() and can_write) then
    raise sqlstate 'PT403' using message = 'Für Änderungen am Mitgliedsstatus ist Schreibzugriff nötig.';
  end if;
  perform ksv_private.mitgliedsfreigabe_pruefen(target_workspace, freigabe);
  if jsonb_typeof(eintraege) is distinct from 'array' then
    raise invalid_parameter_value using message = 'Ungültige Beitragsdaten.';
  end if;
  anzahl := jsonb_array_length(eintraege);
  if anzahl not between 1 and 5000 then
    raise invalid_parameter_value using message = 'Es können 1 bis 5.000 Beitragszeilen gespeichert werden.';
  end if;

  -- Dieselbe Aufstellung der KSV-Mitglieder für Prüfung und Speichern verwenden.
  select state -> 'schuetzen' into schuetzen from ksv_private.workspace
    where singleton and workspace_id = target_workspace for share;
  if not found then
    raise sqlstate 'PT409' using message = 'Der gemeinsame Stand wurde gewechselt. Bitte zuerst abgleichen.';
  end if;

  for eintrag in select value from jsonb_array_elements(eintraege)
  loop
    person := eintrag ->> 'id';
    if jsonb_typeof(eintrag) is distinct from 'object'
       or jsonb_typeof(eintrag -> 'id') is distinct from 'string'
       or person !~ '^[A-Za-z0-9_~-]+$'
       or length(person) > 256
       or jsonb_typeof(eintrag -> 'jahr') is distinct from 'number'
       or eintrag ->> 'jahr' !~ '^[2-9][0-9]{3}$'
       or coalesce(jsonb_typeof(eintrag -> 'ksv'), 'null') not in ('boolean', 'null')
       or coalesce(jsonb_typeof(eintrag -> 'sslv'), 'null') not in ('boolean', 'null')
       or (eintrag ->> 'ksv' is null and eintrag ->> 'sslv' is null) then
      raise invalid_parameter_value using message = 'Ungültige Beitragszeile.';
    end if;
    if lower(regexp_replace(btrim(schuetzen -> person ->> 'verein'), '[[:space:]-]+', ' ', 'g'))
       is distinct from 'ksv siemens' then
      raise invalid_parameter_value using message = 'Mindestens eine Person ist im gemeinsamen Stand kein KSV-Siemens-Mitglied. Bitte zuerst abgleichen.';
    end if;
  end loop;

  if exists (
    select 1 from jsonb_to_recordset(eintraege) as x(id text, jahr integer)
    group by x.id, x.jahr having count(*) > 1
  ) then
    raise invalid_parameter_value using message = 'Doppelte Person im selben Beitragsjahr.';
  end if;

  insert into ksv_private.mitgliedsbeitraege as m (schuetzen_id, jahr, ksv_aktiv, sslv_aktiv)
    select x.id, x.jahr, x.ksv, x.sslv
    from jsonb_to_recordset(eintraege) as x(id text, jahr integer, ksv boolean, sslv boolean)
    order by x.id, x.jahr
    on conflict (schuetzen_id, jahr) do update
      set ksv_aktiv = coalesce(excluded.ksv_aktiv, m.ksv_aktiv),
          sslv_aktiv = coalesce(excluded.sslv_aktiv, m.sslv_aktiv);
  return anzahl;
end;
$$;

revoke all on function ksv_private.mitgliedspasswort_setzen(text) from public, anon, authenticated;
revoke all on function ksv_private.mitgliedsfreigabe_pruefen(uuid, uuid) from public, anon, authenticated;
revoke all on function public.ksv_team_mitgliedsbeitraege_freischalten(uuid, text) from public, anon, authenticated;
revoke all on function public.ksv_team_mitgliedsbeitraege(uuid, integer[], uuid) from public, anon, authenticated;
revoke all on function public.ksv_team_mitgliedsbeitraege_speichern(uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.ksv_team_mitgliedsbeitraege_freischalten(uuid, text) to authenticated;
grant execute on function public.ksv_team_mitgliedsbeitraege(uuid, integer[], uuid) to authenticated;
grant execute on function public.ksv_team_mitgliedsbeitraege_speichern(uuid, jsonb, uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
