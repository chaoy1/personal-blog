begin;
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
