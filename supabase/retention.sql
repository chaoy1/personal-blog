-- Admin only. Run in the same session as the verified archive import.
-- Preview by default. See docs/operations.md for backups and explicit commit.
begin;
set local lock_timeout = '5s';
lock table public.zhishi_revisions in share row exclusive mode;
with ranked as (
 select id, saved_at, row_number() over(partition by target order by id desc) as position
 from public.zhishi_revisions
), eligible as (
 select id from ranked where position>20 and saved_at<now()-interval '180 days'
), verified as (
 select (payload->>'id')::bigint as id,payload from pg_temp.reviewed_archive
), retired as (
delete from public.zhishi_revisions r using eligible e, verified v
 where r.id=e.id and v.id=e.id
 and v.payload ?& array['id','target','title','markdown','sections','published_on','updated_at','saved_at','html','excerpt','reading_time']
 and to_jsonb(r)=to_jsonb(jsonb_populate_record(null::public.zhishi_revisions,v.payload))
 returning r.target,r.id,r.updated_at,r.title,r.published_on
)
insert into public.zhishi_retired_revisions(target,id,updated_at,title,published_on)
 select target,id,updated_at,title,published_on from retired
 returning target,id,updated_at;
rollback;
