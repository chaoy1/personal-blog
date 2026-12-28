begin;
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
notify pgrst, 'reload schema';
commit;
