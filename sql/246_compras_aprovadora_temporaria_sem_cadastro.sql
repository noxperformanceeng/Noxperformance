-- =====================================================================
-- 246 · Compras: uma porta só (aprovação) e a Kawane aprovando até R$ 5.000 até 18/12
--
-- O que muda (linguagem de negócio):
-- 1) Acaba a etapa separada "Liberar item sem cadastro". Pedido com item digitado (compra ocasional)
--    vai direto para a aprovação; quem aprova vê o aviso "Item sem cadastro (compra ocasional)" e
--    decide ali mesmo: aprovar ou recusar. O pedido de aprovação do Mercado Livre continua exigindo
--    cadastro (decisão de 29/11).
-- 2) Alçada pode ter TETO de valor e VALIDADE. Entra a alçada temporária da Kawane: aprova pedidos de
--    compra de até R$ 5.000,00, até 18/12/2026 (ausência do Paulo e da Leila; a empresa para de 18/12 a 04/01). Acima de R$ 5.000 ou depois
--    dessa data, só o Paulo ou a Leila. A da diretoria (Paulo ou Leila) continua igual, sem teto.
-- Sem drop. Para desfazer: inativar a alçada da Kawane (ativo = false) e reaplicar pc_pendencias,
-- pedido_compra_acao e pc_pode_aprovar anteriores (238/170).
-- =====================================================================

alter table public.compras_alcadas add column if not exists valor_maximo numeric(14,2);
alter table public.compras_alcadas add column if not exists valido_ate date;
comment on column public.compras_alcadas.valor_maximo is 'Teto: esta alçada só aprova pedido até este valor (vazio = sem teto)';
comment on column public.compras_alcadas.valido_ate is 'Alçada temporária: vale até esta data (vazio = sem prazo)';

-- Alçada vale para este pedido? (ativa, empresa, dentro da validade e do teto)
create or replace function public.pc_alcada_vale(a public.compras_alcadas, p public.pedidos_compra)
returns boolean language sql stable set search_path = public as $$
  select a.ativo and (a.empresa_id is null or a.empresa_id = p.empresa_id)
     and (a.valido_ate is null or a.valido_ate >= (now() at time zone 'America/Sao_Paulo')::date)
     and (a.valor_maximo is null or p.valor_total <= a.valor_maximo)
$$;
revoke execute on function public.pc_alcada_vale(public.compras_alcadas, public.pedidos_compra) from public, anon;

-- Quem pode aprovar a etapa atual: agora respeita teto e validade da alçada
create or replace function public.pc_pode_aprovar(p_id bigint)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare p public.pedidos_compra; v_nivel int;
begin
  select * into p from public.pedidos_compra where id = p_id;
  if p.situacao <> 'em_aprovacao' then return false; end if;
  select n into v_nivel from unnest(p.niveis_exigidos) n where not n = any(p.niveis_aprovados) order by n limit 1;
  if v_nivel is null then return false; end if;
  if public.eh_admin() then return true; end if;
  if v_nivel = 0 then return public.pode_acao('compras.aprovar'); end if;
  return exists (select 1 from public.compras_alcadas a where a.nivel = v_nivel and public.pc_alcada_vale(a, p) and auth.uid() = any(a.aprovadores));
end $$;
revoke execute on function public.pc_pode_aprovar(bigint) from public, anon;
grant execute on function public.pc_pode_aprovar(bigint) to authenticated;

-- 1) Item sem cadastro deixa de travar o envio para aprovação (vira aviso para quem aprova)
do $$ declare d text; n text; begin
  d := pg_get_functiondef('public.pc_pendencias(bigint)'::regprocedure);
  if position('compra ocasional — quem aprova decide' in d) > 0 then return; end if;   -- já aplicado
  n := replace(d, $x$'id', 'avulso', 'bloqueia', true, 'texto', 'Item sem cadastro aguardando liberação: '$x$,
                  $x$'id', 'avulso', 'bloqueia', false, 'texto', 'Item sem cadastro (compra ocasional — quem aprova decide): '$x$);
  if n = d then raise exception 'pc_pendencias: ponto de troca não encontrado'; end if;
  execute n;
end $$;

do $$ declare d text; n text; begin
  d := pg_get_functiondef('public.pedido_compra_acao(bigint,text,text,jsonb)'::regprocedure);
  if position('pc_alcada_vale' in d) > 0 then return; end if;   -- já aplicado
  n := replace(d, $x$    if cardinality(public.pc_avulsos_pendentes(p_id)) > 0 then
      raise exception 'Item sem cadastro precisa de liberação do administrador: %', array_to_string(public.pc_avulsos_pendentes(p_id), ', ');
    end if;
$x$, '');
  -- etapas exigidas: só as alçadas que valem para o pedido (validade e teto)
  n := replace(n, $x$     where a.ativo and a.valor_minimo <= p.valor_total and (a.empresa_id is null or a.empresa_id = p.empresa_id);$x$,
                  $x$     where a.valor_minimo <= p.valor_total and public.pc_alcada_vale(a, p);$x$);
  n := replace(n, $x$                          else exists (select 1 from public.compras_alcadas a where a.ativo and a.nivel = n
                                          and (a.empresa_id is null or a.empresa_id = p.empresa_id) and auth.uid() = any(a.aprovadores)) end)) then$x$,
                  $x$                          else exists (select 1 from public.compras_alcadas a where a.nivel = n and public.pc_alcada_vale(a, p)
                                          and auth.uid() = any(a.aprovadores)) end)) then$x$);
  if position('pc_alcada_vale(a, p);' in n) = 0 or position('precisa de liberação do administrador' in n) > 0 then
    raise exception 'pedido_compra_acao: ponto de troca não encontrado';
  end if;
  execute n;
end $$;

-- 2) Alçada temporária da Kawane: até R$ 5.000, até 18/12/2026
insert into public.compras_alcadas (nivel, nome, valor_minimo, valor_maximo, valido_ate, aprovadores, ativo)
select 1, 'Kawane (até R$ 5.000 · até 18/12/2026)', 0, 5000, date '2026-12-18', array[u.id], true
  from public.usuarios u
 where upper(u.nome) = 'KAWANE' and u.ativo
   and not exists (select 1 from public.compras_alcadas a where a.nome like 'Kawane (%');
