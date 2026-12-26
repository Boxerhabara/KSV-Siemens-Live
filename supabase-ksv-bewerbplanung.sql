-- Nach der aktualisierten supabase-ksv-sync.sql ausführen.
begin;

create or replace function ksv_private.planung_belegung(akt jsonb, plan jsonb, slot jsonb)
returns jsonb
language sql
set search_path = ''
as $$
  with startzeiten as (
    select p
    from jsonb_array_elements(coalesce(akt -> 'bewerbe' -> (plan ->> 'bewerbId') -> 'plan','[]')) p
    where p ->> 'datum' = slot ->> 'datum' and p ->> 'zeit' = slot ->> 'zeit'
  ), staende as (
    select s from startzeiten cross join lateral jsonb_array_elements(p -> 'staende') s
    where coalesce(s ->> 'sid','') <> ''
  ), meldungen as (
    select m from jsonb_each(coalesce(plan -> 'meldungen','{}')) as eintrag(id,m)
    where m ->> 'slot' = slot ->> 'id' and coalesce(m ->> 'abgemeldet','') = ''
  ), zaehler as (
    select (select count(*) from staende) +
      (select count(*) from meldungen where not exists (select 1 from staende where s ->> 'anmeldungId' = m ->> 'id')) as belegt,
      (select count(*) from meldungen where m -> 'online' = 'true') as online_belegt
  )
  select jsonb_build_object('belegt',belegt,
    'frei',greatest(0,least(jsonb_array_length(slot -> 'staende')-belegt,(slot ->> 'online')::int-online_belegt)),
    'gestartet',exists(select 1 from startzeiten where coalesce(p ->> 'dg','') <> ''))
  from zaehler;
$$;

create or replace function ksv_private.planung_offen(akt jsonb, plan jsonb)
returns boolean
language sql
set search_path = ''
as $$
  select coalesce(plan -> 'publiziert' = 'true',false)
    and (clock_timestamp() at time zone 'Europe/Vienna')::date <= (plan ->> 'frist')::date
    and (
      coalesce(plan ->> 'bewerbId','') = '' or
      (akt -> 'bewerbe' ? (plan ->> 'bewerbId') and
       coalesce(akt -> 'bewerbe' -> (plan ->> 'bewerbId') ->> 'status','offen') <> 'abgeschlossen')
    );
$$;

create or replace function ksv_private.planung_person(meldung jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_array(
    lower(regexp_replace(btrim(meldung ->> 'vorname'),'\s+',' ','g')),
    lower(regexp_replace(btrim(meldung ->> 'nachname'),'\s+',' ','g')),
    lower(btrim(meldung ->> 'email'))
  )::text;
$$;

create or replace function ksv_private.planung_pruefen()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  plan jsonb;
  alter_plan jsonb;
  slot jsonb;
  alter_slot jsonb;
  meld jsonb;
  slots jsonb;
  meldungen jsonb;
  bewerb jsonb;
  zeile record;
  belegung jsonb;
begin
  if new.state -> 'planungen' is null then
    if coalesce(old.state -> 'planungen','{}') <> '{}' then
      raise invalid_parameter_value using message = 'Bitte die aktuelle KSV-App und ein Backup mit Bewerb-Planung verwenden.';
    end if;
    return new;
  end if;
  if jsonb_typeof(new.state -> 'planungen') <> 'object' then
    raise invalid_parameter_value using message = 'Ungültige Daten für die Bewerb-Planung.';
  end if;
  if new.state -> 'planungen' is not distinct from old.state -> 'planungen'
     and new.state -> 'bewerbe' is not distinct from old.state -> 'bewerbe' then
    return new;
  end if;
  if exists (
    select 1 from jsonb_each(new.state -> 'planungen') as eintrag(id,planung)
    where coalesce(planung ->> 'bewerbId','') <> ''
    group by planung ->> 'bewerbId' having count(*) > 1
  ) then
    raise invalid_parameter_value using message = 'Für diesen Bewerb gibt es bereits eine Planung.';
  end if;
  for zeile in select * from jsonb_each(new.state -> 'planungen') loop
    plan := zeile.value;
    alter_plan := case when new.workspace_id = old.workspace_id then old.state -> 'planungen' -> zeile.key end;
    slots := plan -> 'slots';
    meldungen := plan -> 'meldungen';
    bewerb := new.state -> 'bewerbe' -> (plan ->> 'bewerbId');
    if alter_plan is not distinct from plan and
       bewerb is not distinct from old.state -> 'bewerbe' -> (plan ->> 'bewerbId') then
      continue;
    end if;
    if plan ->> 'id' is distinct from zeile.key or zeile.key !~ '^[0-9a-f-]{36}$'
       or nullif(btrim(plan ->> 'name'),'') is null
       or jsonb_typeof(slots) is distinct from 'object' or jsonb_typeof(meldungen) is distinct from 'object'
       or jsonb_typeof(plan -> 'kaliber') is distinct from 'array'
       or jsonb_typeof(plan -> 'publiziert') is distinct from 'boolean'
       or (plan ->> 'start')::date is null or (plan ->> 'ende')::date is null
       or (plan ->> 'ende')::date < (plan ->> 'start')::date
       or (plan ->> 'frist')::date is null or (plan ->> 'frist')::date >= (plan ->> 'start')::date then
      raise invalid_parameter_value using message = 'Bitte Name, Bewerbszeitraum und Meldeschluss prüfen.';
    end if;
    if exists (
      select 1 from jsonb_each(slots) a
      group by a.value ->> 'datum',a.value ->> 'zeit' having count(*) > 1
    ) then
      raise invalid_parameter_value using message = 'Eine Startzeit darf pro Datum nur einmal eingetragen sein.';
    end if;
    if exists (select 1 from jsonb_each(slots) entry where entry.key is distinct from entry.value ->> 'id')
       or exists (select 1 from jsonb_each(meldungen) entry where entry.key is distinct from entry.value ->> 'id') then
      raise invalid_parameter_value using message = 'Ungültige Kennung für eine Startzeit oder Anmeldung.';
    end if;
    for slot in select value from jsonb_each(slots) loop
      if jsonb_typeof(slot -> 'staende') is distinct from 'array'
         or (slot ->> 'online') is null or (slot ->> 'online') !~ '^\d{1,2}$'
         or (slot ->> 'datum')::date is null
         or (slot ->> 'datum')::date not between (plan ->> 'start')::date and (plan ->> 'ende')::date
         or coalesce(slot ->> 'zeit','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
        raise invalid_parameter_value using message = 'Ungültiges Datum, Uhrzeit oder Anzahl der Online-Plätze.';
      end if;
      if jsonb_array_length(slot -> 'staende') not between 1 and 60
         or (slot ->> 'online')::int > jsonb_array_length(slot -> 'staende')
         or exists(select 1 from jsonb_array_elements_text(slot -> 'staende') s where s !~ '^[0-9]{1,5}$')
         or (select count(distinct s) from jsonb_array_elements_text(slot -> 'staende') s) <> jsonb_array_length(slot -> 'staende') then
        raise invalid_parameter_value using message = 'Bitte die Standnummern und Online-Plätze prüfen.';
      end if;
      belegung := ksv_private.planung_belegung(new.state,plan,slot);
      if (belegung ->> 'belegt')::int > jsonb_array_length(slot -> 'staende') then
        raise invalid_parameter_value using message = 'Diese Startzeit ist bereits voll belegt. Bitte zuerst die Anmeldungen prüfen.';
      end if;
    end loop;
    for meld in select value from jsonb_each(meldungen) where coalesce(value ->> 'abgemeldet','') = '' loop
      slot := slots -> (meld ->> 'slot');
      alter_slot := alter_plan -> 'slots' -> (meld ->> 'slot');
      if slot is null or (alter_slot is not null and
        ((slot -> 'datum',slot -> 'zeit') is distinct from (alter_slot -> 'datum',alter_slot -> 'zeit'))) then
        raise invalid_parameter_value using message = 'Zu dieser Startzeit gibt es Anmeldungen. Bitte zuerst die Meldungen verschieben.';
      end if;
      if coalesce(meld ->> 'stand','') <> '' and not (slot -> 'staende' ? (meld ->> 'stand')) then
        raise invalid_parameter_value using message = 'Ein Stand ist bereits einer Anmeldung zugeteilt.';
      end if;
      if coalesce(meld ->> 'sid','') = '' and coalesce(meld ->> 'stand','') <> '' and exists (
          select 1 from jsonb_array_elements(coalesce(bewerb -> 'plan','[]')) p
          cross join lateral jsonb_array_elements(p -> 'staende') s
          where p ->> 'datum' = slot ->> 'datum' and p ->> 'zeit' = slot ->> 'zeit'
            and s ->> 'stand' = meld ->> 'stand' and coalesce(s ->> 'sid','') <> ''
      ) then
        raise invalid_parameter_value using message = 'Dieser Stand ist bereits einer Anmeldung zugeteilt.';
      end if;
      if coalesce(meld ->> 'sid','') <> '' and not exists (
        select 1 from jsonb_array_elements(coalesce(bewerb -> 'plan','[]')) p
        cross join lateral jsonb_array_elements(p -> 'staende') s
        where p ->> 'datum' = slot ->> 'datum' and p ->> 'zeit' = slot ->> 'zeit'
          and s ->> 'anmeldungId' = meld ->> 'id' and s ->> 'sid' = meld ->> 'sid' and s ->> 'stand' = meld ->> 'stand'
      ) then
        raise invalid_parameter_value using message = 'Bitte übernommene Anmeldungen in der Bewerb-Planung umbuchen oder abmelden.';
      end if;
    end loop;
    if exists (
      select 1 from jsonb_each(meldungen) m
      where coalesce(m.value ->> 'abgemeldet','') = '' and coalesce(m.value ->> 'stand','') <> ''
      group by m.value ->> 'slot',m.value ->> 'stand' having count(*) > 1
    ) then
      raise invalid_parameter_value using message = 'Ein Stand ist in einer Startzeit doppelt vergeben.';
    end if;
    if exists (
      select 1 from jsonb_each(meldungen) m
      cross join lateral (values (ksv_private.planung_person(m.value)),(nullif(nullif(m.value ->> 'personId',''),'__neu'))) p(kennung)
      where coalesce(m.value ->> 'abgemeldet','') = '' and p.kennung is not null
      group by p.kennung
      having count(*) > 5 or count(*) > count(distinct m.value ->> 'slot')
    ) then
      raise invalid_parameter_value using message = 'Eine Person darf höchstens fünf verschiedene Startzeiten buchen.';
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists ksv_bewerbplanung_guard on ksv_private.workspace;
create trigger ksv_bewerbplanung_guard before update of state on ksv_private.workspace
  for each row execute function ksv_private.planung_pruefen();

create or replace function public.ksv_planung_lesen(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  akt jsonb;
  plan jsonb;
  termine jsonb;
  offen boolean;
begin
  select state into strict akt from ksv_private.workspace where singleton;
  plan := akt -> 'planungen' -> p_id::text;
  if plan is null or plan -> 'publiziert' is distinct from 'true'::jsonb then return null; end if;
  offen := ksv_private.planung_offen(akt,plan);
  select coalesce(jsonb_agg(jsonb_build_object('id',s.key,'datum',s.value ->> 'datum','zeit',s.value ->> 'zeit',
      'frei',case when offen then (stand.wert ->> 'frei')::int else 0 end)
      order by s.value ->> 'datum',s.value ->> 'zeit'),'[]')
    into termine
    from jsonb_each(plan -> 'slots') s
    cross join lateral (select ksv_private.planung_belegung(akt,plan,s.value) as wert) stand
    where (s.value ->> 'online')::int > 0 and not (stand.wert ->> 'gestartet')::boolean;
  return jsonb_build_object('name',plan ->> 'name','ort',plan ->> 'ort','start',plan ->> 'start',
    'ende',plan ->> 'ende','frist',plan ->> 'frist','nenngeld',plan ->> 'nenngeld','kontakt',plan ->> 'kontakt',
    'offen',offen,'kaliber',plan -> 'kaliber','slots',termine);
end;
$$;

create or replace function public.ksv_planung_buchen(p_id uuid, p_gruppe uuid, p_von text, p_starts jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws ksv_private.workspace%rowtype;
  plan jsonb;
  slot jsonb;
  raw jsonb;
  meld jsonb;
  start_id text;
  id text;
  belegt jsonb;
  neu jsonb;
  von text := regexp_replace(btrim(coalesce(p_von,'')),'\s+',' ','g');
  vorname text;
  nachname text;
  email text;
  kal text;
  anzahl integer;
begin
  if p_id is null or p_gruppe is null or length(von) not between 1 and 200
     or jsonb_typeof(p_starts) is distinct from 'array' or octet_length(p_starts::text) > 40000 then
    raise invalid_parameter_value using message = 'Bitte den Namen der anmeldenden Person und die Buchungen prüfen.';
  end if;
  anzahl := jsonb_array_length(p_starts);
  if anzahl not between 1 and 50 then
    raise invalid_parameter_value using message = 'Bitte zwischen einem und 50 Starts pro Formular angeben.';
  end if;
  select * into strict ws from ksv_private.workspace where singleton for update;
  plan := ws.state -> 'planungen' -> p_id::text;
  if plan is null then
    raise invalid_parameter_value using message = 'Dieser Anmeldelink ist nicht verfügbar.';
  end if;
  if exists (select 1 from jsonb_each(plan -> 'meldungen') item where item.value ->> 'gruppe' = p_gruppe::text) then
    return jsonb_build_object('reserviert',true);
  end if;
  if not ksv_private.planung_offen(ws.state,plan) then
    raise invalid_parameter_value using message = 'Die Online-Anmeldung ist geschlossen.';
  end if;
  for raw in select value from jsonb_array_elements(p_starts) loop
    vorname := regexp_replace(btrim(coalesce(raw ->> 'vorname','')),'\s+',' ','g');
    nachname := regexp_replace(btrim(coalesce(raw ->> 'nachname','')),'\s+',' ','g');
    email := lower(btrim(coalesce(raw ->> 'email','')));
    if length(vorname) not between 1 and 100 or length(nachname) not between 1 and 100
       or length(email) > 254 or email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
       or length(coalesce(raw ->> 'telefon','')) > 80 or length(coalesce(raw ->> 'verein','')) > 160 then
      raise invalid_parameter_value using message = 'Bitte Vorname, Nachname und eine gültige E-Mail-Adresse angeben.';
    end if;
    start_id := coalesce(raw ->> 'slot','');
    slot := plan -> 'slots' -> start_id;
    if slot is null then raise invalid_parameter_value using message = 'Diese Startzeit ist nicht verfügbar.'; end if;
    kal := coalesce(raw ->> 'kal','');
    if jsonb_array_length(plan -> 'kaliber') = 1 then kal := plan -> 'kaliber' ->> 0; end if;
    if jsonb_array_length(plan -> 'kaliber') > 0 and not (plan -> 'kaliber' ? kal) then
      raise invalid_parameter_value using message = 'Bitte ein angebotenes Kaliber auswählen.';
    end if;
    belegt := ksv_private.planung_belegung(ws.state,plan,slot);
    if (belegt ->> 'frei')::int < 1 or (belegt ->> 'gestartet')::boolean then
      raise invalid_parameter_value using message = 'Diese Startzeit ist inzwischen ausgebucht. Bitte eine andere Uhrzeit wählen.';
    end if;
    id := gen_random_uuid()::text;
    meld := jsonb_build_object('id',id,'gruppe',p_gruppe,'von',von,'vorname',vorname,'nachname',nachname,
      'email',email,'telefon',btrim(coalesce(raw ->> 'telefon','')),'verein',btrim(coalesce(raw ->> 'verein','')),
      'kal',kal,'slot',start_id,'online',true,'erstellt',clock_timestamp());
    if exists (
      select 1 from jsonb_each(plan -> 'meldungen') m
      where coalesce(m.value ->> 'abgemeldet','') = '' and m.value ->> 'slot' = start_id
        and ksv_private.planung_person(m.value) = ksv_private.planung_person(meld)
    ) then
      raise invalid_parameter_value using message = 'Diese Person ist zu dieser Uhrzeit bereits angemeldet.';
    end if;
    plan := jsonb_set(plan,array['meldungen',id],meld);
  end loop;
  neu := jsonb_set(ws.state,array['planungen',p_id::text],plan);
  update ksv_private.workspace set state = neu, revision = ws.revision + 1 where singleton;
  insert into ksv_private.history(revision,change_id,saved_by,state,state_hash)
    values(ws.revision+1,gen_random_uuid(),'00000000-0000-0000-0000-000000000000',neu,sha256(convert_to(neu::text,'UTF8')));
  perform ksv_private.ksv_prune_history();
  return jsonb_build_object('reserviert',true);
end;
$$;

revoke all on function ksv_private.planung_belegung(jsonb,jsonb,jsonb) from public,anon,authenticated;
revoke all on function ksv_private.planung_offen(jsonb,jsonb) from public,anon,authenticated;
revoke all on function ksv_private.planung_person(jsonb) from public,anon,authenticated;
revoke all on function ksv_private.planung_pruefen() from public,anon,authenticated;
revoke all on function public.ksv_planung_lesen(uuid) from public,anon,authenticated;
revoke all on function public.ksv_planung_buchen(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.ksv_planung_lesen(uuid) to anon,authenticated;
grant execute on function public.ksv_planung_buchen(uuid,uuid,text,jsonb) to anon,authenticated;

commit;
