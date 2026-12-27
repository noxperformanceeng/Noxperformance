-- Exclusively nxgnrtwknhzpqpjftwup. No secrets in migration.
begin;
create schema nox_ml_auth;
revoke all on schema nox_ml_auth from public,anon,authenticated;
grant usage on schema nox_ml_auth to service_role;
create table nox_ml_auth.sellers (
  seller_id text primary key check(seller_id in ('3969365664','3969441666')),
  role text not null
);
insert into nox_ml_auth.sellers values ('3969365664','vendedor_teste_01'),('3969441666','vendedor_teste_02');
create table nox_ml_auth.states (
  seller_id text primary key references nox_ml_auth.sellers,
  state_hash text not null unique check(state_hash ~ '^[a-f0-9]{64}$'),
  cookie_hash text not null check(cookie_hash ~ '^[a-f0-9]{64}$'),
  envelope text check(length(envelope)<=2048),
  expires_at timestamptz not null,
  consumed boolean not null default false
);
create table nox_ml_auth.tokens (
  seller_id text primary key references nox_ml_auth.sellers,
  envelope text not null check(length(envelope)<=16384),
  expires_at timestamptz not null,
  verified_at timestamptz not null default now()
);
alter table nox_ml_auth.sellers enable row level security;
alter table nox_ml_auth.states enable row level security;
alter table nox_ml_auth.tokens enable row level security;
revoke all on all tables in schema nox_ml_auth from public,anon,authenticated,service_role;
grant select on nox_ml_auth.sellers to service_role;
grant select,insert,update,delete on nox_ml_auth.states to service_role;
grant select,insert on nox_ml_auth.tokens to service_role;

create function public.nox_ml_test_start(p_seller text,p_state text,p_cookie text,p_envelope text)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  if not exists(select 1 from nox_ml_auth.sellers where seller_id=p_seller) or
     exists(select 1 from nox_ml_auth.tokens where seller_id=p_seller) then return false;end if;
  delete from nox_ml_auth.states where seller_id=p_seller and expires_at<=now();
  insert into nox_ml_auth.states(seller_id,state_hash,cookie_hash,envelope,expires_at)
    values(p_seller,p_state,p_cookie,p_envelope,now()+interval '5 minutes') on conflict do nothing;
  return found;
end;$$;

create function public.nox_ml_test_take(p_state text,p_cookie text)
returns table(seller_id text,envelope text) language plpgsql security invoker set search_path='' as $$
declare v_id text;v_envelope text;
begin
  update nox_ml_auth.states s set consumed=true
  where s.state_hash=p_state and s.cookie_hash=p_cookie and not s.consumed and s.expires_at>now()
  returning s.seller_id,s.envelope into v_id,v_envelope;
  if not found then return;end if;
  update nox_ml_auth.states s set envelope=null where s.seller_id=v_id;
  return query select v_id,v_envelope;
end;$$;

create function public.nox_ml_test_save(p_seller text,p_envelope text,p_seconds integer)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  if p_seconds not between 1 and 86400 or not exists (
    select 1 from nox_ml_auth.states where seller_id=p_seller and consumed and expires_at>now()
  ) then return false; end if;
  insert into nox_ml_auth.tokens(seller_id,envelope,expires_at)
    values(p_seller,p_envelope,now()+make_interval(secs=>p_seconds)) on conflict do nothing;
  return found;
end;$$;

create function public.nox_ml_test_status()
returns table(seller_id text, role text, authorized boolean, expires_at timestamptz)
language sql stable security invoker set search_path='' as $$
  select s.seller_id,s.role,t.seller_id is not null,t.expires_at from nox_ml_auth.sellers s
  left join nox_ml_auth.tokens t on t.seller_id=s.seller_id order by s.role;
$$;

revoke all on function public.nox_ml_test_start(text,text,text,text),public.nox_ml_test_take(text,text),
public.nox_ml_test_save(text,text,integer),public.nox_ml_test_status() from public,anon,authenticated;
grant execute on function public.nox_ml_test_start(text,text,text,text),public.nox_ml_test_take(text,text),
public.nox_ml_test_save(text,text,integer),public.nox_ml_test_status() to service_role;
commit;
