begin;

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

create or replace function public.zhishi_keep_revision() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='zhishi_profile' then
  insert into public.zhishi_revisions(target,title,markdown,updated_at)
  values('about',old.title,old.markdown,old.updated_at);
 else
  insert into public.zhishi_revisions(target,title,markdown,sections,published_on,updated_at)
  values('articles/'||old.slug,old.title,old.markdown,old.sections,old.published_on,old.updated_at);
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
