begin;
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
notify pgrst, 'reload schema';
commit;
