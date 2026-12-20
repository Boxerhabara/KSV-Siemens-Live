-- Ergänzung zu supabase-ksv-sync.sql im bestehenden KSV-Projekt.
begin;

create table if not exists ksv_private.mitgliedsbeitraege (
  schuetzen_id text not null,
  jahr integer not null check (jahr between 2000 and 9999),
  ksv_aktiv boolean,
  sslv_aktiv boolean,
  primary key (schuetzen_id, jahr)
);

alter table ksv_private.mitgliedsbeitraege enable row level security;
revoke all on ksv_private.mitgliedsbeitraege from public, anon, authenticated;

create or replace function public.ksv_team_mitgliedsbeitraege(target_workspace uuid, jahre integer[])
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

create or replace function public.ksv_team_mitgliedsbeitraege_import(target_workspace uuid, eintraege jsonb)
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
    raise sqlstate 'PT403' using message = 'Für den Excel-Import ist Schreibzugriff nötig.';
  end if;
  if jsonb_typeof(eintraege) is distinct from 'array' then
    raise invalid_parameter_value using message = 'Ungültige Excel-Daten.';
  end if;
  anzahl := jsonb_array_length(eintraege);
  if anzahl not between 1 and 5000 then
    raise invalid_parameter_value using message = 'Die Datei muss 1 bis 5.000 Beitragszeilen enthalten.';
  end if;

  -- Dieselbe Aufstellung der KSV-Mitglieder für Prüfung und Import verwenden.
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

revoke all on function public.ksv_team_mitgliedsbeitraege(uuid, integer[]) from public, anon, authenticated;
revoke all on function public.ksv_team_mitgliedsbeitraege_import(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ksv_team_mitgliedsbeitraege(uuid, integer[]) to authenticated;
grant execute on function public.ksv_team_mitgliedsbeitraege_import(uuid, jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
