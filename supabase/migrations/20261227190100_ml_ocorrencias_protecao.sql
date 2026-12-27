create table public.ml_ocorrencias_eventos (
 id bigint generated always as identity primary key,
 ocorrencia_id bigint not null references public.ml_ocorrencias_operacionais(id),
 registrado_em timestamptz not null default now(),
 anterior jsonb,
 posterior jsonb not null
);
alter table public.ml_ocorrencias_eventos enable row level security;
revoke all on public.ml_ocorrencias_eventos from public,anon,authenticated;
grant select on public.ml_ocorrencias_eventos to service_role;
create function public.ml_ocorrencia_historico() returns trigger language plpgsql security definer set search_path=public as $$
begin
 insert into ml_ocorrencias_eventos(ocorrencia_id,anterior,posterior)
 values(new.id,case when tg_op='UPDATE' then to_jsonb(old) else null end,to_jsonb(new));
 return new;
end $$;
revoke all on function public.ml_ocorrencia_historico() from public,anon,authenticated;
create trigger ml_ocorrencia_historico after insert or update on public.ml_ocorrencias_operacionais for each row execute function public.ml_ocorrencia_historico();
create function public.ml_recado_protege_ocorrencia() returns trigger language plpgsql security definer set search_path=public as $$
declare v_id bigint;
begin
 if old.link ~ '^pages/comercial/operacoes-ml2[.]html[?]canal=[12]&ocorrencia=[0-9]+$' then
 v_id:=split_part(old.link,'ocorrencia=',2)::bigint;
 if exists(select 1 from ml_ocorrencias_operacionais where id=v_id and estado='aberta') then
   if tg_op='DELETE' then raise exception 'Ocorrência ML #% ainda em investigação.',v_id; end if;
   if new.feito_em is not null or new.link is distinct from old.link then raise exception 'Ocorrência ML #% ainda em investigação. Registre a apuração e o encerramento factual.',v_id; end if;
 end if;
 end if;
 if tg_op='DELETE' then return old; end if;return new;
end $$;
revoke all on function public.ml_recado_protege_ocorrencia() from public,anon,authenticated;
create trigger ml_recado_protege_ocorrencia before update of feito_em,link or delete on public.recados for each row execute function public.ml_recado_protege_ocorrencia();
