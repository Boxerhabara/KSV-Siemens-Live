-- Nach supabase-ksv-sync.sql im SQL-Editor des KSV-Projekts ausführen.
begin;

create table if not exists ksv_private.urkunden_versand (
  auftrag uuid primary key,
  workspace_id uuid not null,
  vereinsnutzer uuid not null,
  bewerb_id text not null,
  schuetze_id text not null,
  status text not null default 'offen' check (status in ('offen', 'gesendet', 'fehlgeschlagen')),
  angelegt_am timestamptz not null default now()
);

alter table ksv_private.urkunden_versand enable row level security;
revoke all on ksv_private.urkunden_versand from public, anon, authenticated;

create or replace function public.ksv_urkunde_versand_start(
  p_auftrag uuid, p_workspace uuid, p_revision bigint, p_bewerb text, p_schuetze text, p_email text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  nutzer uuid := auth.uid();
  stand ksv_private.workspace%rowtype;
  vorhanden ksv_private.urkunden_versand%rowtype;
  bewerb jsonb;
  schuetze jsonb;
  empfaenger text;
begin
  if not exists (select 1 from ksv_private.members where user_id = nutzer) then
    raise insufficient_privilege using message = 'Kein Zugang zur KSV-Datenbank';
  end if;
  if p_auftrag is null or p_workspace is null or p_revision is null
    or p_bewerb is null or p_schuetze is null or p_email is null then
    return jsonb_build_object('status', 'invalid');
  end if;

  select * into vorhanden from ksv_private.urkunden_versand as versand where versand.auftrag = p_auftrag;
  if not found then
    select * into stand from ksv_private.workspace where singleton and workspace_id = p_workspace for share;
    if not found or stand.revision <> p_revision then
      return jsonb_build_object('status', 'changed');
    end if;

    bewerb := stand.state -> 'bewerbe' -> p_bewerb;
    schuetze := stand.state -> 'schuetzen' -> p_schuetze;
    empfaenger := btrim(schuetze ->> 'email');
    if bewerb is null or empfaenger is null or empfaenger <> p_email
      or not exists (
        select 1 from jsonb_each(stand.state -> 'ergebnisse') as ergebnis(id, daten)
          where daten ->> 'bewerbId' = p_bewerb and daten ->> 'sid' = p_schuetze
      ) then
      return jsonb_build_object('status', 'recipient');
    end if;

    insert into ksv_private.urkunden_versand (auftrag, workspace_id, vereinsnutzer, bewerb_id, schuetze_id)
      values (p_auftrag, p_workspace, nutzer, p_bewerb, p_schuetze)
      on conflict (auftrag) do nothing;
    if found then
      return jsonb_build_object('status', 'neu', 'email', empfaenger,
        'bewerb', bewerb ->> 'name', 'vorname', schuetze ->> 'vorname');
    end if;
    select * into strict vorhanden from ksv_private.urkunden_versand as versand where versand.auftrag = p_auftrag;
  end if;

  if vorhanden.vereinsnutzer <> nutzer or vorhanden.workspace_id <> p_workspace
    or vorhanden.bewerb_id <> p_bewerb or vorhanden.schuetze_id <> p_schuetze then
    return jsonb_build_object('status', 'invalid');
  end if;
  return jsonb_build_object('status', vorhanden.status);
end;
$$;

create or replace function public.ksv_urkunde_versand_abschluss(p_auftrag uuid, p_status text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status is null or p_status not in ('gesendet', 'fehlgeschlagen') then
    return false;
  end if;
  update ksv_private.urkunden_versand set status = p_status where auftrag = p_auftrag and status = 'offen';
  return found;
end;
$$;

revoke all on function public.ksv_urkunde_versand_start(uuid,uuid,bigint,text,text,text) from public, anon, authenticated;
revoke all on function public.ksv_urkunde_versand_abschluss(uuid,text) from public, anon, authenticated;
grant execute on function public.ksv_urkunde_versand_start(uuid,uuid,bigint,text,text,text) to authenticated;
grant execute on function public.ksv_urkunde_versand_abschluss(uuid,text) to service_role;

commit;
