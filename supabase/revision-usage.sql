-- Read-only. Adjust both retention thresholds to review archive candidates.
with ranked as (
 select target, saved_at, row_number() over(partition by target order by id desc) as position,
 octet_length(markdown)::bigint + coalesce(octet_length(html),0)
 + coalesce(octet_length(sections::text),0) + octet_length(title)
 + coalesce(octet_length(excerpt),0) as content_bytes
 from public.zhishi_revisions
)
select target, count(*) as versions, sum(content_bytes) as logical_bytes,
 count(*) filter(where position>20 and saved_at<now()-interval '180 days') as archive_candidates
from ranked group by target order by logical_bytes desc;
