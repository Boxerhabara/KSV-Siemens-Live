-- Im SQL Editor des privaten Supabase-Projekts ausführen.
begin;

create schema if not exists ksv_private;
revoke all on schema ksv_private from public, anon, authenticated;

create table if not exists ksv_private.members (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table if not exists ksv_private.workspace (
  singleton boolean primary key default true check (singleton),
  workspace_id uuid not null unique default gen_random_uuid(),
  revision bigint not null default 0,
  state jsonb not null default '{"bewerbe":{},"schuetzen":{},"ergebnisse":{},"geloescht":{},"konflikte":{}}'
);

create table if not exists ksv_private.history (
  revision bigint primary key,
  change_id uuid not null unique,
  saved_at timestamptz not null default now(),
  saved_by uuid not null,
  state jsonb not null
);

alter table ksv_private.members enable row level security;
alter table ksv_private.workspace enable row level security;
alter table ksv_private.history enable row level security;
revoke all on all tables in schema ksv_private from public, anon, authenticated;
insert into ksv_private.workspace default values on conflict (singleton) do nothing;

create or replace function public.ksv_team_read(known_revision bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_workspace ksv_private.workspace%rowtype;
begin
  if not exists (select 1 from ksv_private.members where user_id = auth.uid()) then
    raise insufficient_privilege using message = 'Kein Zugang zur KSV-Datenbank';
  end if;
  select * into strict current_workspace from ksv_private.workspace where singleton;
  return jsonb_build_object(
    'version', 1, 'workspace', current_workspace.workspace_id, 'revision', current_workspace.revision,
    'state', case when known_revision = current_workspace.revision then null else current_workspace.state end
  );
end;
$$;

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
begin
  if not exists (select 1 from ksv_private.members where user_id = actor) then
    raise insufficient_privilege using message = 'Kein Zugang zur KSV-Datenbank';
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
    raise invalid_parameter_value using message = 'KSV-Datenbank wurde geändert';
  end if;

  select * into previous_attempt from ksv_private.history as h where h.change_id = ksv_team_commit.change_id;
  if found then
    if previous_attempt.revision <> expected_revision + 1 or previous_attempt.state is distinct from next_state then
      raise invalid_parameter_value using message = 'Änderungskennung wurde bereits verwendet';
    end if;
    next_revision := previous_attempt.revision;
  elsif current_workspace.revision = expected_revision then
    next_revision := expected_revision + 1;
    update ksv_private.workspace set revision = next_revision, state = next_state where singleton;
    insert into ksv_private.history (revision, change_id, saved_by, state)
      values (next_revision, ksv_team_commit.change_id, actor, next_state);
  end if;
  return jsonb_build_object(
    'version', 1, 'workspace', current_workspace.workspace_id, 'accepted', next_revision is not null,
    'revision', coalesce(next_revision, current_workspace.revision)
  );
end;
$$;

revoke all on function public.ksv_team_read(bigint) from public, anon, authenticated;
revoke all on function public.ksv_team_commit(bigint, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ksv_team_read(bigint) to authenticated;
grant execute on function public.ksv_team_commit(bigint, uuid, uuid, jsonb) to authenticated;

commit;
