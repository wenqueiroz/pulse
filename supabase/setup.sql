-- Pulse: tabela de dados, regras de acesso e pasta de fotos e vídeos.
-- Rode uma vez no SQL Editor do Supabase.

create table if not exists public.docs (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.docs enable row level security;
drop policy if exists "pulse docs dono" on public.docs;
create policy "pulse docs dono" on public.docs for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

insert into storage.buckets (id, name, public, file_size_limit)
values ('media', 'media', false, 52428800)
on conflict (id) do nothing;

drop policy if exists "pulse media ler" on storage.objects;
drop policy if exists "pulse media enviar" on storage.objects;
drop policy if exists "pulse media mudar" on storage.objects;
drop policy if exists "pulse media apagar" on storage.objects;
create policy "pulse media ler" on storage.objects for select to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "pulse media enviar" on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "pulse media mudar" on storage.objects for update to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "pulse media apagar" on storage.objects for delete to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = auth.uid()::text);
