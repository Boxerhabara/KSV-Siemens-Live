-- Privater Speicher für Unterschriften. Leserechte werden separat pro Mitglied erteilt.
begin;

create table if not exists ksv_private.signature_readers (
  user_id uuid primary key references ksv_private.members(user_id) on delete cascade
);
alter table ksv_private.signature_readers enable row level security;
revoke all on ksv_private.signature_readers from public, anon, authenticated;

create or replace function public.ksv_signatures_allowed()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from ksv_private.signature_readers where user_id = auth.uid()
  );
$$;
revoke all on function public.ksv_signatures_allowed() from public, anon, authenticated;
grant execute on function public.ksv_signatures_allowed() to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ksv-unterschriften', 'ksv-unterschriften', false, 2097152, array['image/png', 'image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "KSV signatures read" on storage.objects;
create policy "KSV signatures read" on storage.objects for select to authenticated
  using (bucket_id = 'ksv-unterschriften' and (select public.ksv_signatures_allowed()));

-- Schützt den Bucket auch dann, wenn andere Buckets großzügigere Regeln haben.
drop policy if exists "KSV signatures restrict reads" on storage.objects;
create policy "KSV signatures restrict reads" on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'ksv-unterschriften' or (select public.ksv_signatures_allowed()));

drop policy if exists "KSV signatures block anonymous access" on storage.objects;
create policy "KSV signatures block anonymous access" on storage.objects as restrictive for all to anon
  using (bucket_id <> 'ksv-unterschriften') with check (bucket_id <> 'ksv-unterschriften');

drop policy if exists "KSV signatures block inserts" on storage.objects;
create policy "KSV signatures block inserts" on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'ksv-unterschriften');

drop policy if exists "KSV signatures block updates" on storage.objects;
create policy "KSV signatures block updates" on storage.objects as restrictive for update to authenticated
  using (bucket_id <> 'ksv-unterschriften') with check (bucket_id <> 'ksv-unterschriften');

drop policy if exists "KSV signatures block deletes" on storage.objects;
create policy "KSV signatures block deletes" on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'ksv-unterschriften');

commit;
