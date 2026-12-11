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
values ('zhishi-markdown-staging','zhishi-markdown-staging',false,134217728),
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

commit;
