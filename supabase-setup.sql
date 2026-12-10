-- Life Organiser: run this once in Supabase → SQL Editor → New query → Run.

create table if not exists public.organiser (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb       not null default '{}'::jsonb,
  rev        bigint      not null default 1,
  updated_at timestamptz not null default now()
);

-- Let signed-in users reach the table (newer projects don't do this automatically).
grant usage on schema public to authenticated;
grant select, insert, update on public.organiser to authenticated;

-- Only you can see or change your own row.
alter table public.organiser enable row level security;

drop policy if exists "read own" on public.organiser;
drop policy if exists "add own" on public.organiser;
drop policy if exists "change own" on public.organiser;
create policy "read own"   on public.organiser for select to authenticated using ((select auth.uid()) = user_id);
create policy "add own"    on public.organiser for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "change own" on public.organiser for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Live updates between your PC and phone.
do $$ begin
  alter publication supabase_realtime add table public.organiser;
exception when duplicate_object then null; end $$;
