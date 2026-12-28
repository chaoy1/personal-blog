begin;
alter table public.zhishi_posts add column if not exists write_id uuid;
alter table public.zhishi_profile add column if not exists write_id uuid;
notify pgrst, 'reload schema';
commit;
