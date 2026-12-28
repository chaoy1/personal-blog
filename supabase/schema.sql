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
revoke all on function public.zhishi_session(text,boolean), public.zhishi_inventory(text,text,text,integer),public.zhishi_log_change() from public,anon,authenticated;
grant execute on function public.zhishi_session(text,boolean), public.zhishi_inventory(text,text,text,integer) to service_role;
notify pgrst, 'reload schema';

-- Keep the previous editable source atomically with each content update.
alter table public.zhishi_posts add column if not exists write_id uuid;
alter table public.zhishi_profile add column if not exists write_id uuid;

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
-- Only return a bounded page of IDs and logical byte estimates.
create or replace function public.zhishi_cleanup_sizes(p_table text, p_offset integer)
returns table(record_key text, bytes bigint)
language plpgsql stable security invoker set search_path='' as $$
begin
 if p_table='zhishi_posts' then
  return query select slug, octet_length(markdown)::bigint + coalesce(octet_length(html),0)
    + coalesce(octet_length(sections::text),0) + octet_length(title) + octet_length(excerpt)
    from public.zhishi_posts order by slug limit 100 offset p_offset;
 elsif p_table='zhishi_revisions' then
  return query select id::text, octet_length(markdown)::bigint + coalesce(octet_length(html),0)
    + coalesce(octet_length(sections::text),0) + octet_length(title) + coalesce(octet_length(excerpt),0)
    from public.zhishi_revisions r order by r.id limit 100 offset p_offset;
 else
  raise exception 'Unexpected cleanup table';
 end if;
end;
$$;
revoke all on function public.zhishi_cleanup_sizes(text,integer) from public,anon,authenticated;
grant execute on function public.zhishi_cleanup_sizes(text,integer) to service_role;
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
create table if not exists public.zhishi_totp_state (
 singleton boolean primary key check(singleton),
 last_step bigint not null
);
alter table public.zhishi_totp_state enable row level security;
revoke all on public.zhishi_totp_state from public,anon,authenticated,service_role;

create or replace function public.zhishi_consume_totp(p_step bigint)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_step is null or p_step<0 then return false; end if;
 insert into public.zhishi_totp_state as state(singleton,last_step) values(true,p_step)
 on conflict(singleton) do update set last_step=excluded.last_step
 where state.last_step<excluded.last_step;
 return found;
end;
$$;
revoke all on function public.zhishi_consume_totp(bigint) from public,anon,authenticated;
grant execute on function public.zhishi_consume_totp(bigint) to service_role;
-- Preserve the title and date of offline drafts after full snapshots are retired.
create table if not exists public.zhishi_retired_revisions (
 id bigint primary key,
 target text not null,
 updated_at timestamptz not null,
 title text not null,
 published_on date
);
alter table public.zhishi_retired_revisions enable row level security;
revoke all on public.zhishi_retired_revisions from public,anon,authenticated,service_role;
grant select on public.zhishi_retired_revisions to service_role;
create index if not exists zhishi_retired_lookup on public.zhishi_retired_revisions(target,updated_at,id);
create or replace view public.zhishi_revision_metadata with (security_invoker=true) as
 select id,target,updated_at,title,published_on from public.zhishi_revisions
 union all
 select id,target,updated_at,title,published_on from public.zhishi_retired_revisions;
revoke all on public.zhishi_revision_metadata from public,anon,authenticated,service_role;
grant select on public.zhishi_revision_metadata to service_role;
-- Only service_role may read a published page. Keep source and private fields out of the result.
alter table public.zhishi_posts add column if not exists reading_index jsonb;
create or replace function public.zhishi_read_post(p_slug text,p_page integer)
returns table(slug text,title text,published_on date,updated_at timestamptz,excerpt text,
 html text,sections jsonb,reading_time text,page integer,pages integer,full_length integer)
language plpgsql stable security invoker set search_path='' as $$
declare
 idx jsonb;
 first_char integer;
 last_char integer;
begin
 select p.slug,p.title,p.published_on,p.updated_at,p.excerpt,p.html,p.sections,p.reading_time,p.reading_index
 into slug,title,published_on,updated_at,excerpt,html,sections,reading_time,idx
 from public.zhishi_posts p where p.slug=p_slug and p.archived_at is null;
 if not found then return; end if;
 page := 1;
 pages := 1;
 -- An out-of-band edit can leave stale offsets. Only slice the exact indexed HTML.
 if idx is not null and idx->>'digest'=encode(sha256(convert_to(html,'UTF8')),'hex') then
  pages := jsonb_array_length(idx->'ends');
  page := greatest(1,least(coalesce(p_page,1),pages));
  full_length := (idx->>'length')::integer;
  first_char := case when page=1 then 0 else (idx->'ends'->>(page-2))::integer end;
  last_char := (idx->'ends'->>(page-1))::integer;
  html := '<p>' || substr(html,4+first_char,last_char-first_char) || '</p>';
 end if;
 return next;
end;
$$;
revoke all on function public.zhishi_read_post(text,integer) from public,anon,authenticated;
grant execute on function public.zhishi_read_post(text,integer) to service_role;
notify pgrst, 'reload schema';
commit;
