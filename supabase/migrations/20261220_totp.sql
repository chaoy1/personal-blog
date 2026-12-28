begin;
create table if not exists public.zhishi_totp_state (
 singleton boolean primary key check(singleton),
 last_step bigint not null
);
alter table public.zhishi_totp_state enable row level security;
revoke all on public.zhishi_totp_state from public,anon,authenticated,service_role;

create or replace function public.zhishi_consume_totp(p_step bigint)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_step is null or p_step<0 then return false; end if;
 insert into public.zhishi_totp_state as state(singleton,last_step) values(true,p_step)
 on conflict(singleton) do update set last_step=excluded.last_step
 where state.last_step<excluded.last_step;
 return found;
end;
$$;
revoke all on function public.zhishi_consume_totp(bigint) from public,anon,authenticated;
grant execute on function public.zhishi_consume_totp(bigint) to service_role;
notify pgrst, 'reload schema';
commit;
