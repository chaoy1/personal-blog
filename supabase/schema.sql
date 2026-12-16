begin;

create table if not exists public.zhishi_posts (
  slug text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title text not null check (char_length(title) between 1 and 180),
  excerpt text not null default '',
  published_on date not null,
  updated_at timestamptz not null default now(),
  markdown text not null,
  html text,
  sections jsonb,
  archived_at timestamptz,
  reading_time text
);
create index if not exists zhishi_posts_publish_order on public.zhishi_posts (published_on desc, slug) where archived_at is null;

create table if not exists public.zhishi_profile (
  id smallint primary key check (id = 1),
  title text not null check (char_length(title) between 1 and 180),
  excerpt text not null default '',
  markdown text not null,
  html text not null,
  updated_at timestamptz not null default now()
);

alter table public.zhishi_posts enable row level security;
alter table public.zhishi_profile enable row level security;
revoke all on public.zhishi_posts, public.zhishi_profile from anon, authenticated;
grant select, insert, update on public.zhishi_posts, public.zhishi_profile to service_role;

-- Objects are written by the backend only. The media bucket allows public object reads.
insert into storage.buckets (id, name, public, file_size_limit)
values ('zhishi-markdown-staging','zhishi-markdown-staging',false,52428800),
       ('zhishi-blog-media','zhishi-blog-media',true,20971520)
on conflict (id) do update set public=excluded.public, file_size_limit=excluded.file_size_limit;

-- Durable login throttling across serverless instances. Keys are HMAC hashes, never raw IPs.
create table if not exists public.zhishi_login_limits (
 key text primary key check (char_length(key) between 1 and 128),
 window_start timestamptz not null default now(),
 attempts integer not null check (attempts between 1 and 11)
);
create index if not exists zhishi_login_limits_expiry on public.zhishi_login_limits(window_start);
alter table public.zhishi_login_limits enable row level security;
revoke all on public.zhishi_login_limits from public, anon, authenticated, service_role;
create or replace function public.zhishi_check_login_limit(p_key text) returns boolean
language plpgsql security definer set search_path = '' as $login$
declare current_attempts integer;
begin
 delete from public.zhishi_login_limits where window_start < now() - interval '1 day';
 insert into public.zhishi_login_limits as limits(key,window_start,attempts) values(p_key,now(),1)
 on conflict(key) do update set
 attempts=case when limits.window_start <= now()-interval '10 minutes' then 1 else least(limits.attempts+1,11) end,
 window_start=case when limits.window_start <= now()-interval '10 minutes' then now() else limits.window_start end
 returning attempts into current_attempts;
 return current_attempts <= 10;
end;
$login$;
revoke all on function public.zhishi_check_login_limit(text) from public, anon, authenticated;
grant execute on function public.zhishi_check_login_limit(text) to service_role;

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

-- Keep the previous editable source atomically with each content update.
create table if not exists public.zhishi_revisions (
 id bigint generated always as identity primary key,
 target text not null,
 title text not null,
 markdown text not null,
 sections jsonb,
 published_on date,
 updated_at timestamptz not null,
 saved_at timestamptz not null default now()
);
create index if not exists zhishi_revisions_target on public.zhishi_revisions(target,id desc);
alter table public.zhishi_revisions enable row level security;
revoke all on public.zhishi_revisions from public,anon,authenticated,service_role;
grant select on public.zhishi_revisions to service_role;

alter table public.zhishi_revisions
 add column if not exists excerpt text,
 add column if not exists html text,
 add column if not exists reading_time text;

create or replace function public.zhishi_keep_revision() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='zhishi_profile' then
  insert into public.zhishi_revisions(target,title,markdown,updated_at,excerpt,html)
  values('about',old.title,old.markdown,old.updated_at,old.excerpt,old.html);
 else
  insert into public.zhishi_revisions(target,title,markdown,sections,published_on,updated_at,excerpt,html,reading_time)
  values('articles/'||old.slug,old.title,old.markdown,old.sections,old.published_on,old.updated_at,old.excerpt,old.html,old.reading_time);
 end if;
 return new;
end;
$$;
revoke all on function public.zhishi_keep_revision() from public,anon,authenticated;
drop trigger if exists zhishi_keep on public.zhishi_posts;
create trigger zhishi_keep after update of title,markdown,sections,published_on,html on public.zhishi_posts
 for each row execute function public.zhishi_keep_revision();
drop trigger if exists zhishi_keep on public.zhishi_profile;
create trigger zhishi_keep after update of title,markdown,html on public.zhishi_profile
 for each row execute function public.zhishi_keep_revision();
notify pgrst, 'reload schema';
commit;
