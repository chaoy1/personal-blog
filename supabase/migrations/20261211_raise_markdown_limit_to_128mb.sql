begin;

-- Raise Markdown staging bucket file size limit from 32 MB to 128 MB (134217728 bytes).
insert into storage.buckets (id, name, public, file_size_limit)
values ('zhishi-markdown-staging', 'zhishi-markdown-staging', false, 134217728)
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit;

notify pgrst, 'reload schema';

commit;
