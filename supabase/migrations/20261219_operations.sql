begin;
-- Preserve historical ordering where the original creation time is unknown.
alter table public.zhishi_posts add column if not exists created_at timestamptz;
alter table public.zhishi_posts alter column created_at set default clock_timestamp();
create index if not exists zhishi_posts_chronological
 on public.zhishi_posts(published_on desc,created_at desc nulls last,slug) where archived_at is null;

create or replace function public.zhishi_inventory(p_search text,p_status text,p_order text,p_page integer)
returns jsonb language sql stable security invoker set search_path='' as $$
 with filtered as (
  select slug as id,created_at as "createdAt",title,published_on as date,updated_at as "updatedAt",archived_at as "archivedAt"
  from public.zhishi_posts
  where (p_status='all' or (archived_at is null)=(p_status='published'))
   and (strpos(lower(title),lower(p_search))>0 or strpos(slug,lower(p_search))>0)
 ), stats as (
  select count(*) as matches,least(greatest(1,p_page),greatest(1,(count(*)+9)/10)) as page from filtered
 ), items as (
  select * from filtered order by
   case when p_order='updated' then "updatedAt" end desc,
   case when p_order='oldest' then date end asc,
   case when p_order='recent' then date end desc,
   case when p_order='recent' then "createdAt" end desc nulls last,
   case when p_order='oldest' then "createdAt" end asc nulls first,id
  limit 10 offset (select (page-1)*10 from stats)
 )
 select jsonb_build_object('posts',coalesce((select jsonb_agg(items) from items),'[]'::jsonb),
 'matches',stats.matches,'page',stats.page,'published',totals.published,'archived',totals.archived,'latest',totals.latest)
 from stats cross join (
  select count(*) filter(where archived_at is null) published,count(archived_at) archived,max(updated_at) latest
  from public.zhishi_posts
 ) totals;
$$;
-- Writers hold a shared row lock until commit. Maintenance waits for earlier writers.
create table if not exists public.zhishi_maintenance_state (
 singleton boolean primary key check(singleton), owner_id uuid, operation text, started_at timestamptz
);
insert into public.zhishi_maintenance_state(singleton) values(true) on conflict do nothing;
alter table public.zhishi_maintenance_state enable row level security;
revoke all on public.zhishi_maintenance_state from public,anon,authenticated,service_role;

create or replace function public.zhishi_maintenance(p_action text,p_token uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_token is null then return false; end if;
 if p_action='release' then
  update public.zhishi_maintenance_state set owner_id=null,operation=null,started_at=null
   where singleton and owner_id=p_token;
 elsif p_action in ('cleanup','rewrite') then
  update public.zhishi_maintenance_state set owner_id=p_token,operation=p_action,started_at=now()
   where singleton and owner_id is null;
 else return false;
 end if;
 return found;
end;
$$;

create or replace function public.zhishi_guard_write() returns trigger
language plpgsql security definer set search_path='' as $$
declare state public.zhishi_maintenance_state;
begin
 select * into strict state from public.zhishi_maintenance_state where singleton for share;
 if state.owner_id is not null and not (
   state.operation='rewrite' and coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-zhishi-maintenance','')=state.owner_id::text
 ) then raise exception 'Content maintenance in progress' using errcode='55P03'; end if;
 return null;
end;
$$;
revoke all on function public.zhishi_guard_write(),public.zhishi_maintenance(text,uuid) from public,anon,authenticated;
grant execute on function public.zhishi_maintenance(text,uuid) to service_role;
drop trigger if exists zhishi_guard on public.zhishi_posts;
create trigger zhishi_guard before insert or update or delete on public.zhishi_posts
 for each statement execute function public.zhishi_guard_write();
drop trigger if exists zhishi_guard on public.zhishi_profile;
create trigger zhishi_guard before insert or update or delete on public.zhishi_profile
 for each statement execute function public.zhishi_guard_write();

create or replace function public.zhishi_revision_capacity()
returns bigint language sql stable security definer set search_path='' as $$
 select pg_total_relation_size('public.zhishi_revisions'::regclass);
$$;
revoke all on function public.zhishi_revision_capacity() from public,anon,authenticated;
grant execute on function public.zhishi_revision_capacity() to service_role;
notify pgrst, 'reload schema';
commit;
