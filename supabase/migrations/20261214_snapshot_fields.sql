begin;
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
notify pgrst, 'reload schema';
commit;
