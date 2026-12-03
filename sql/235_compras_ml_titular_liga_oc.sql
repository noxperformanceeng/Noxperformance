-- =====================================================================
-- 235 · Compras no Mercado Livre: compra feita com o login do titular (Paulo/Leila) também se liga sozinha à OC
--
-- O que muda (linguagem de negócio):
-- · Antes, só a compra feita com o usuário do comprador (Elvis) era ligada sozinha à OC aprovada do ML.
--   Agora, a compra feita com o login principal da conta (NOXPEÇAS ou NOX ML2, usado pelo Paulo e pela Leila)
--   também se liga sozinha — mas SÓ quando é o mesmo anúncio do link colado no pedido de aprovação e a compra
--   foi feita depois de o pedido ser criado. Assim a compra pessoal ou avulsa do titular nunca cai numa OC errada
--   (sem ligar "pelo valor" e sem perguntas).
-- · Ligada, segue igual: OC passa para "em andamento", a conta a pagar nasce com o Pix (ou já marcada como paga
--   pelo ML, para o financeiro dar a baixa), entrega acompanhada sozinha.
-- Sem drop. Para desfazer: reaplicar ml_compra_vincular e pc_ml_tentar_ligar do 198.
-- =====================================================================

do $$ declare d text; n text; begin
  d := pg_get_functiondef('public.ml_compra_vincular(bigint)'::regprocedure);
  if position('titular da conta (Paulo/Leila)' in d) > 0 then return; end if;   -- já aplicado
  n := replace(d, $x$  if ml_operador_usuario(c.operador_id) is null then return null; end if;$x$,
                  $x$  if ml_operador_usuario(c.operador_id) is null and c.operador_id is not null then return null; end if;   -- operador desconhecido: não liga$x$);
  n := replace(n, $x$  v_dia := (c.data_compra at time zone 'America/Sao_Paulo')::date;$x$,
$x$  v_dia := (c.data_compra at time zone 'America/Sao_Paulo')::date;
  -- titular da conta (Paulo/Leila): só pelo anúncio do pedido de aprovação, com a compra feita depois do pedido
  if c.operador_id is null then
    select array_agg(p.id order by p.id) into v_ids from pedidos_compra p
     where p.fornecedor_id = v_forn and p.situacao in ('aprovado', 'enviado') and p.ml_item_id is not null
       and c.data_compra >= p.criado_em
       and not exists (select 1 from ml_compras m where m.pedido_compra_id = p.id)
       and p.ml_item_id in (select upper(i->>'item_id') from jsonb_array_elements(coalesce(c.itens, '[]')) i);
    if array_length(v_ids, 1) = 1 then perform ml_compra_ligar(p_ml, v_ids[1], 'automatico'); return v_ids[1]; end if;
    return null;
  end if;$x$);
  if n = d or position('titular da conta (Paulo/Leila)' in n) = 0 or position('operador desconhecido' in n) = 0 then
    raise exception 'ml_compra_vincular: ponto de troca não encontrado';
  end if;
  execute n;
end $$;

-- OC do ML aprovada: tenta ligar também as compras do titular que estão esperando
do $$ declare d text; n text; begin
  d := pg_get_functiondef('public.pc_ml_tentar_ligar()'::regprocedure);
  if position(' and operador_id is not null order by data_compra loop' in d) = 0 then return; end if;   -- já aplicado
  n := replace(d, ' and operador_id is not null order by data_compra loop', ' order by data_compra loop');
  execute n;
end $$;

-- compras do titular já gravadas e esperando: tenta ligar agora
select public.ml_compra_vincular(ml_order_id) from public.ml_compras
 where situacao_oc = 'pendente' and pedido_compra_id is null and operador_id is null and coalesce(status, '') <> 'cancelled'
   and data_compra > now() - interval '7 days'
 order by data_compra;
