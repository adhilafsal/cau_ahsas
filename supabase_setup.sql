-- AHSAS CAU: run this once in Supabase > SQL Editor > New query > Run

create table if not exists public.members (
  id uuid primary key references auth.users(id) on delete cascade,
  union_key text unique not null,
  role text not null default 'union' check (role in ('union','admin')),
  username text unique not null
);
alter table public.members enable row level security;

create table if not exists public.docs (
  col text not null, id text not null, owner text,
  data jsonb not null default '{}', updated_at timestamptz default now(),
  primary key (col, id)
);
alter table public.docs enable row level security;

grant usage on schema public to anon, authenticated, service_role;
grant all on table public.members to service_role;
grant select on table public.members to authenticated;
grant all on table public.docs to service_role;
grant select, insert, update, delete on table public.docs to authenticated;

create or replace function public.is_admin() returns boolean language sql stable security definer set search_path=public as
$$ select exists(select 1 from members where id=auth.uid() and role='admin') $$;
create or replace function public.my_union() returns text language sql stable security definer set search_path=public as
$$ select union_key from members where id=auth.uid() $$;
create or replace function public.owns_submission(sid text) returns boolean language sql stable security definer set search_path=public as
$$ select exists(select 1 from docs where col='submissions' and id=sid and owner=my_union()) $$;
create or replace function public.is_reviewed(sid text) returns boolean language sql stable security definer set search_path=public as
$$ select exists(select 1 from docs where col='reviews' and id=sid and data->>'status' in ('approved','rejected')) $$;
create or replace function public.window_open() returns boolean language plpgsql stable security definer set search_path=public as
$$
declare s jsonb; n timestamp := (now() at time zone 'Asia/Kolkata');
begin
  select data into s from docs where col='settings' and id='window';
  if s is null then return true; end if;
  if coalesce((s->>'maintenance')::boolean,false)=true then return false; end if;
  if coalesce((s->>'open')::boolean,true)=false then return false; end if;
  if coalesce(s->>'start','')<>'' and (s->>'start')::timestamp > n then return false; end if;
  if coalesce(s->>'end','')<>'' and (s->>'end')::timestamp < n then return false; end if;
  return true;
end $$;

drop policy if exists m_sel on public.members;
create policy m_sel on public.members for select to authenticated using (id=auth.uid() or is_admin());

drop policy if exists d_sel on public.docs; drop policy if exists d_ins on public.docs;
drop policy if exists d_upd on public.docs; drop policy if exists d_del on public.docs;
create policy d_sel on public.docs for select to authenticated using (
  is_admin() or col='settings'
  or (col in ('submissions','profiles') and owner=my_union())
  or (col='reviews' and owns_submission(id)));
create policy d_ins on public.docs for insert to authenticated with check (
  is_admin() or (col in ('submissions','profiles') and owner=my_union()));
create policy d_upd on public.docs for update to authenticated using (
  is_admin() or (col in ('submissions','profiles') and owner=my_union() and (col<>'submissions' or not is_reviewed(id))))
  with check (is_admin() or (col in ('submissions','profiles') and owner=my_union()));
create policy d_del on public.docs for delete to authenticated using (
  is_admin() or (col='submissions' and owner=my_union() and not is_reviewed(id)));

create or replace function public.docs_guard() returns trigger language plpgsql security definer set search_path=public as
$$
begin
  if not is_admin() then
    if tg_op='UPDATE' and (new.col<>old.col or new.id<>old.id or new.owner is distinct from old.owner) then
      raise exception 'Not allowed';
    end if;
    if new.col='submissions' and not window_open() then raise exception 'Submissions are closed'; end if;
    if new.col='submissions' and not exists (
      select 1 from jsonb_array_elements(coalesce(new.data->'files', '[]'::jsonb)) as f
      where coalesce(f->>'type', '') like 'image/%'
         or coalesce(f->>'name', '') ~* '\.(png|jpe?g|webp|gif|bmp|heic|heif|avif)$'
    ) then
      raise exception 'At least one photo is required to submit a report';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists docs_guard on public.docs;
create trigger docs_guard before insert or update on public.docs for each row execute function public.docs_guard();

insert into public.docs(col,id,data) values ('settings','window','{"open":true,"start":"","end":""}') on conflict do nothing;

-- proof files (50 MB max, matches the free plan limit)
insert into storage.buckets(id,name,public,file_size_limit) values ('proofs','proofs',true,52428800)
  on conflict (id) do update set public=true, file_size_limit=52428800;
drop policy if exists proofs_ins on storage.objects;
create policy proofs_ins on storage.objects for insert to authenticated with check (
  bucket_id='proofs' and ((storage.foldername(name))[1]=public.my_union() or public.is_admin()));

-- Admin-only aggregated leaderboard RPC
create or replace function public.get_leaderboard()
returns table (union_key text, approved_count bigint, total_marks numeric)
language sql stable security definer set search_path=public as $$
  select
    coalesce(s.owner, s.data->>'union') as union_key,
    count(*) filter (where r.data->>'status' = 'approved') as approved_count,
    coalesce(sum((r.data->>'marks')::numeric) filter (where r.data->>'status' = 'approved'), 0) as total_marks
  from public.docs s
  left join public.docs r on r.col = 'reviews' and r.id = s.id
  where s.col = 'submissions' and public.is_admin()
  group by coalesce(s.owner, s.data->>'union');
$$;
revoke all on function public.get_leaderboard() from public;
grant execute on function public.get_leaderboard() to authenticated;
