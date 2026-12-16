begin;
create table if not exists public.zhishi_revocations (
 token_hash text primary key, expires_at timestamptz not null
);
create table if not exists public.zhishi_audit (
 id bigint generated always as identity primary key,
 occurred_at timestamptz not null default now(),
 action text not null, target text not null
);
alter table public.zhishi_revocations enable row level security;
alter table public.zhishi_audit enable row level security;
revoke all on public.zhishi_revocations, public.zhishi_audit from public,anon,authenticated,service_role;
grant select on public.zhishi_audit to service_role;

create or replace function public.zhishi_session(p_hash text,p_revoke boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_revoke then
  delete from public.zhishi_revocations where expires_at<=now();
  insert into public.zhishi_revocations values(p_hash,now()+interval '8 hours') on conflict do nothing;
  return false;
 end if;
 return not exists(select from public.zhishi_revocations where token_hash=p_hash and expires_at>now());
end;
$$;

create or replace function public.zhishi_log_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare event text := lower(tg_op);
begin
 if tg_table_name='zhishi_profile' then
  insert into public.zhishi_audit(action,target) values(event,'about');
 else
  if tg_op='UPDATE' and new.archived_at is distinct from old.archived_at then
   event:=case when new.archived_at is null then 'restore' else 'archive' end;
  end if;
  insert into public.zhishi_audit(action,target) values(event,'articles/'||new.slug);
 end if;
 return new;
end;
$$;
drop trigger if exists zhishi_change on public.zhishi_posts;
create trigger zhishi_change after insert or update on public.zhishi_posts for each row execute function public.zhishi_log_change();
drop trigger if exists zhishi_change on public.zhishi_profile;
create trigger zhishi_change after insert or update on public.zhishi_profile for each row execute function public.zhishi_log_change();

create or replace function public.zhishi_inventory(p_search text,p_status text,p_order text,p_page integer)
returns jsonb language sql stable security invoker set search_path='' as $$
 with filtered as (
  select slug as id,title,published_on as date,updated_at as "updatedAt",archived_at as "archivedAt"
  from public.zhishi_posts
  where (p_status='all' or (archived_at is null)=(p_status='published'))
   and (strpos(lower(title),lower(p_search))>0 or strpos(slug,lower(p_search))>0)
 ), stats as (
  select count(*) as matches,least(greatest(1,p_page),greatest(1,(count(*)+9)/10)) as page from filtered
 ), items as (
  select * from filtered order by
   case when p_order='updated' then "updatedAt" end desc,
   case when p_order='oldest' then date end asc,
   case when p_order='recent' then date end desc,id
  limit 10 offset (select (page-1)*10 from stats)
 )
 select jsonb_build_object('posts',coalesce((select jsonb_agg(items) from items),'[]'::jsonb),
 'matches',stats.matches,'page',stats.page,'published',totals.published,'archived',totals.archived,'latest',totals.latest)
 from stats cross join (
  select count(*) filter(where archived_at is null) published,count(archived_at) archived,max(updated_at) latest
  from public.zhishi_posts
 ) totals;
$$;
revoke all on function public.zhishi_session(text,boolean), public.zhishi_inventory(text,text,text,integer),public.zhishi_log_change() from public,anon,authenticated;
grant execute on function public.zhishi_session(text,boolean), public.zhishi_inventory(text,text,text,integer) to service_role;
notify pgrst, 'reload schema';
commit;
