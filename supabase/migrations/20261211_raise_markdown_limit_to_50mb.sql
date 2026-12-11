begin;

-- Raise Markdown staging bucket file size limit from 32 MB to 50 MB (52428800 bytes).
insert into storage.buckets (id, name, public, file_size_limit)
values ('zhishi-markdown-staging', 'zhishi-markdown-staging', false, 52428800)
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit;

notify pgrst, 'reload schema';

commit;
