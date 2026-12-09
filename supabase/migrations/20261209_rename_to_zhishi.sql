begin;

-- Rename in place to preserve content, constraints, grants and RLS.
do $migration$
declare
 old_name text;
 new_name text;
 suffix text;
 old_kind "char";
begin
 foreach suffix in array array['posts', 'profile', 'login_limits'] loop
  old_name := 'siji_' || suffix;
  new_name := 'zhishi_' || suffix;
  if to_regclass('public.' || old_name) is not null then
   select relkind into old_kind from pg_class where oid = to_regclass('public.' || old_name);
   if old_kind = 'v' and to_regclass('public.' || new_name) is not null then
    continue;
   elsif to_regclass('public.' || new_name) is not null then
    raise exception 'Cannot merge existing tables % and % automatically', old_name, new_name;
   end if;
   execute format('alter table public.%I rename to %I', old_name, new_name);
  end if;
 end loop;
end;
$migration$;

-- Table renames retain the generated names of existing constraints.
do $constraints$
declare
 item record;
begin
 for item in
  select tab.relname as table_name, con.conname as old_name
  from pg_constraint con
  join pg_class tab on tab.oid = con.conrelid
  where con.connamespace = 'public'::regnamespace
    and tab.relname in ('zhishi_posts', 'zhishi_profile', 'zhishi_login_limits')
    and starts_with(con.conname, 'siji_')
 loop
  execute format('alter table public.%I rename constraint %I to %I',
   item.table_name, item.old_name, 'zhishi_' || substr(item.old_name, 6));
 end loop;
end;
$constraints$;

alter table public.zhishi_posts add column if not exists archived_at timestamptz;
alter index if exists public.siji_posts_publish_order rename to zhishi_posts_date_order;
alter index if exists public.siji_login_limits_expiry rename to zhishi_login_limits_expiry;
create index if not exists zhishi_posts_publish_order on public.zhishi_posts (published_on desc, slug)
 where archived_at is null;

-- Use a new RPC with the renamed table. Invalidate old sessions and upload tickets at rollout.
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

drop function if exists public.siji_check_login_limit(text);

-- Keep the previous release working while the new Vercel build rolls out.
-- These simple views remain automatically updatable for service_role only.
do $compatibility$
begin
 if to_regclass('public.siji_posts') is null then
  execute 'create view public.siji_posts with (security_invoker = true) as
   select slug,title,excerpt,published_on,updated_at,markdown,html,sections,reading_time
   from public.zhishi_posts where archived_at is null';
 end if;
 if to_regclass('public.siji_profile') is null then
  execute 'create view public.siji_profile with (security_invoker = true) as
   select id,title,excerpt,markdown,html,updated_at from public.zhishi_profile';
 end if;
end;
$compatibility$;

revoke all on public.siji_posts, public.siji_profile from public, anon, authenticated;
grant select, insert, update on public.siji_posts, public.siji_profile to service_role;

create or replace function public.siji_check_login_limit(p_key text) returns boolean
language sql security definer set search_path = '' as $compatibility$
 select public.zhishi_check_login_limit(p_key);
$compatibility$;
revoke all on function public.siji_check_login_limit(text) from public, anon, authenticated;
grant execute on function public.siji_check_login_limit(text) to service_role;

-- Create the new buckets before the application switches to their names.
insert into storage.buckets (id, name, public, file_size_limit)
values ('zhishi-markdown-staging','zhishi-markdown-staging',false,33554432),
       ('zhishi-blog-media','zhishi-blog-media',true,20971520)
on conflict (id) do update set
 name=excluded.name,
 public=excluded.public,
 file_size_limit=excluded.file_size_limit;

notify pgrst, 'reload schema';
commit;
