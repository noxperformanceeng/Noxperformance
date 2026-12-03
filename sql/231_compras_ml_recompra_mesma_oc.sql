-- =====================================================================
-- 231 · Compras no Mercado Livre: compra cancelada pelo ML não gera OC nova — a mesma OC é recomprada
--
-- O que muda (linguagem de negócio):
-- 1) Quando o ML cancela a compra (falta de estoque, Pix que venceu sem pagamento, ou outro motivo) e ela
--    ainda não foi paga nem recebida, a OC NÃO é cancelada: ela volta sozinha para "aprovada" (falta comprar),
--    o Pix vencido sai da OC, a conta a pagar (não paga) sai do Contas a pagar e a compra cancelada fica
--    registrada na linha do tempo da OC.
--    O comprador recebe recado: "compre de novo no ML; o sistema liga a nova compra nesta mesma OC, não crie OC nova".
--    Quem pediu (solicitação) recebe recado avisando que a compra foi refeita e a entrega vai atrasar.
--    A nova compra se liga sozinha à mesma OC (pelo anúncio ou pelo valor) e o Pix novo vai para a conta a pagar.
--    Resultado: uma OC só por necessidade, sem OC cancelada + OC nova poluindo o banco.
-- 2) Se a compra cancelada já tinha sido paga ou recebida: não mexe na OC, só avisa o comprador para conferir o reembolso.
-- 3) O aviso de "Pix vencido" na linha do tempo deixa de dizer "gere um novo Pix" (o ML não deixa: a compra morre).
-- 4) Toda OC cancelada (por alguém, quando não precisa mais) que atende uma solicitação avisa quem pediu.
-- 5) OC do pedido de aprovação do ML: a conta a pagar só nasce quando a compra é feita no ML (já com o Pix),
--    e não mais na aprovação (antes ia sem Pix e sem nada). As OCs aprovadas que ainda não foram compradas
--    perdem a conta (sem pagamento) e ela volta sozinha quando a compra for feita.
-- Sem drop. Para desfazer: reaplicar ml_compra_cancelada e ml_compra_alertas do 214, ml_compra_sincronizar e ml_compra_ligar do 198
-- e tirar o trecho do ML do pc_projetar.
-- =====================================================================

-- Compra do ML que já foi de uma OC e foi cancelada (histórico; a OC atual fica em pedido_compra_id)
alter table public.ml_compras add column if not exists pedido_anterior_id bigint;
create index if not exists ml_compras_pedido_anterior_idx on public.ml_compras (pedido_anterior_id);

-- O ML cancelou a compra (ou o Pix venceu): a OC volta para "aprovada" para comprar de novo (não cancela)
create or replace function public.ml_compra_cancelada(p_ml bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare c record; p public.pedidos_compra; v_itens text; v_motivo text; v_de uuid;
begin
  select * into c from public.ml_compras where ml_order_id = p_ml;
  if c.pedido_compra_id is null then return; end if;
  select * into p from public.pedidos_compra where id = c.pedido_compra_id for update;
  if p.id is null or p.situacao in ('cancelado', 'recebido') then return; end if;
  v_itens := left((select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(c.itens, '[]')) i), 200);
  v_motivo := case when c.status = 'cancelled' then 'o Mercado Livre cancelou a compra (falta de estoque ou outro motivo do vendedor)'
                   else 'o Pix venceu sem pagamento e o Mercado Livre cancelou a compra' end;
  -- já pago ou recebido: não mexe na OC, só avisa para conferir o reembolso
  if p.situacao = 'recebido_parcial' or p.valor_recebido > 0 or c.pago_em is not null
     or exists (select 1 from public.titulos_pagar where pedido_compra_id = p.id and coalesce(valor_pago, 0) > 0) then
    perform public.pc_evento(p.id, 'alerta_ml', '⚠ Na compra ' || p_ml || ', ' || v_motivo || ', mas ela já tem pagamento ou recebimento · confira o reembolso no ML');
    perform public.pc_avisar_compra(p.id, '⚠ Na compra da OC ' || p.numero || ' (' || coalesce(v_itens, '') || '), ' || v_motivo
      || ', mas ela já foi paga ou recebida. Confira o reembolso no ML.', false);
    return;
  end if;

  -- a compra cancelada sai da OC (fica no histórico) e a OC volta para "aprovada"
  update public.ml_compras set pedido_anterior_id = p.id, pedido_compra_id = null,
         alerta = concat_ws(' · ', nullif(alerta, ''), 'Cancelada no ML · OC ' || p.numero || ' voltou para recompra')
   where ml_order_id = p_ml;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'pedidos_compra' and column_name = 'data_entrega_prometida') then
    execute 'update public.pedidos_compra set data_entrega_prometida = null where id = $1' using p.id;   -- a nova compra traz a nova data
  end if;
  update public.pedidos_compra set enviado_em = null, enviado_via = null, enviado_para = null, enviado_por = null,
         pagamento_pix = null, pagamento_link = null, pagamento_data = null, data_entrega_prevista = null
   where id = p.id;
  begin
    update public.pedidos_compra set situacao = 'aprovado' where id = p.id and situacao <> 'aprovado';
  exception when others then
    null;   -- OC antiga com alguma trava (ex.: item sem categoria): fica "em andamento", a nova compra liga do mesmo jeito
  end;
  -- a conta a pagar (não paga) sai do Contas a pagar: volta sozinha quando a nova compra for feita no ML
  perform public.pc_projetar(p.id);

  perform public.pc_evento(p.id, 'recompra_ml', 'Compra ' || p_ml || ' cancelada: ' || v_motivo || ' · a OC voltou para "aprovada" para comprar de novo no ML (a nova compra se liga sozinha aqui)',
    jsonb_build_object('ml_order_id', p_ml, 'motivo', case when c.status = 'cancelled' then 'cancelada_ml' else 'pix_vencido' end));
  -- comprador
  perform public.pc_avisar_compra(p.id, '⚠ OC ' || p.numero || ': ' || v_motivo || ' (' || coalesce(v_itens, '') || '). '
    || 'NÃO crie OC nova e NÃO cancele esta: compre de novo no Mercado Livre (mesmo anúncio ou outro) e o sistema liga a nova compra nesta mesma OC. '
    || 'Se não precisar mais, aí sim cancele a OC.', false);
  -- quem pediu
  v_de := nullif((select valor from public.integracao_config where chave = 'recados_sistema_de'), '')::uuid;
  insert into public.recados (de_id, para_id, texto, link, prazo)
  select coalesce(v_de, s.solicitante_id), s.solicitante_id,
         left('A compra do seu pedido ' || s.numero || ' (' || coalesce(v_itens, '') || ') foi cancelada no Mercado Livre: ' || v_motivo
           || '. O comprador vai comprar de novo; a entrega vai atrasar.', 2000),
         'pages/compras/solicitacoes.html', (now() at time zone 'America/Sao_Paulo')::date
    from (select distinct s.id, s.numero, s.solicitante_id from public.solicitacoes_compra s
           where s.id in (select i.solicitacao_id from public.solicitacoes_compra_itens i where i.pedido_id = p.id
                          union select ps.solicitacao_id from public.pedidos_compra_solicitacoes ps where ps.pedido_id = p.id)) s
    join public.usuarios u on u.id = s.solicitante_id and u.ativo
   where s.solicitante_id is not null and s.solicitante_id is distinct from coalesce(p.comprador_id, p.criado_por)
     and s.solicitante_id is distinct from v_de;
end $$;
revoke execute on function public.ml_compra_cancelada(bigint) from public, anon, authenticated;

-- Linha do tempo: o aviso de Pix vencido não manda mais "gerar novo Pix" (a compra morre no ML)
create or replace function public.ml_compra_sincronizar(p_ml bigint) returns void
language plpgsql security definer set search_path = public as $$
declare c record; p record; v_pg jsonb; v_sit text; v_qr text; v_exp timestamptz; v_link text; v_pago timestamptz;
  v_env text; v_prev date; v_txt text; v_de uuid; v_hora text;
begin
  select * into c from ml_compras where ml_order_id = p_ml;
  if c.pedido_compra_id is null then return; end if;
  select * into p from pedidos_compra where id = c.pedido_compra_id;
  if p.situacao = 'cancelado' then return; end if;
  -- comprada no ML: a OC aprovada passa para "em andamento" (aguardando entrega)
  if p.situacao = 'aprovado' then
    update pedidos_compra set situacao = 'enviado', enviado_em = coalesce(enviado_em, c.data_compra), enviado_via = 'mercado_livre',
           enviado_para = 'PEDIDO ML ' || p_ml where id = p.id;
    select * into p from pedidos_compra where id = c.pedido_compra_id;
  end if;

  -- ---- Pagamento ----
  select x into v_pg from jsonb_array_elements(coalesce(c.pagamentos, '[]')) x order by x->>'date_created' desc nulls last limit 1;
  select min((x->>'date_approved')::timestamptz) into v_pago from jsonb_array_elements(coalesce(c.pagamentos, '[]')) x where x->>'status' = 'approved';
  v_sit := case when c.status = 'cancelled' then 'cancelado'
                when v_pago is not null or c.status in ('paid', 'confirmed') then 'pago'
                when v_pg->>'status' in ('pending', 'in_process', 'authorized', 'in_mediation') then 'aguardando'
                when v_pg->>'status' = 'rejected' then 'recusado'
                when v_pg->>'status' = 'cancelled' then 'vencido'
                else 'aguardando' end;
  if v_sit = 'aguardando' then
    v_qr := v_pg->'point_of_interaction'->'transaction_data'->>'qr_code';
    v_link := v_pg->'point_of_interaction'->'transaction_data'->>'ticket_url';
    v_exp := (v_pg->>'date_of_expiration')::timestamptz;
  end if;
  v_hora := to_char(v_exp at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI');

  if v_sit is distinct from c.pag_visto or v_qr is distinct from c.pix_codigo then
    v_txt := case v_sit
      when 'aguardando' then case when v_qr is not null then 'Pix gerado no ML · ' || ml_reais(c.valor_total) || ' · vence ' || v_hora || ' · já está no Contas a pagar (urgente)'
                                  else 'Compra no ML aguardando pagamento' end
      when 'pago' then 'Pagamento confirmado pelo Mercado Livre em ' || to_char(v_pago at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI')
      when 'vencido' then '⚠ O Pix venceu sem pagamento · o Mercado Livre cancelou a compra · a OC volta para aprovada para comprar de novo'
      when 'recusado' then '⚠ Pagamento recusado no ML · pague de novo ou cancele a OC'
      else null end;
    if v_txt is not null then perform pc_evento(p.id, case when v_sit in ('vencido', 'recusado') then 'alerta_ml' else 'pagamento_ml' end, v_txt, jsonb_build_object('ml_order_id', p_ml)); end if;
  end if;
  update ml_compras set pag_situacao = v_sit, pix_codigo = v_qr, pix_expira = v_exp, pix_link = v_link, pago_em = v_pago, pag_visto = v_sit
   where ml_order_id = p_ml;

  -- Pix na OC (o comprador vê) e na conta do Contas a pagar (o financeiro paga antes de vencer)
  if v_qr is not null and p.pagamento_pix is distinct from v_qr then
    update pedidos_compra set pagamento_pix = v_qr, pagamento_link = v_link, pagamento_data = (v_exp at time zone 'America/Sao_Paulo')::date,
           pagamento_antecipado = true, pagamento_urgente = true where id = p.id;
  end if;
  update titulos_pagar t set
         pix = case when v_sit = 'aguardando' and v_qr is not null then v_qr when v_sit = 'vencido' then null else t.pix end,
         link_pagamento = case when v_sit = 'aguardando' and v_link is not null then v_link else t.link_pagamento end,
         pix_expira = case when v_sit = 'aguardando' then coalesce(v_exp, t.pix_expira) else t.pix_expira end,
         data_vencimento = case when v_sit = 'aguardando' and v_exp is not null then (v_exp at time zone 'America/Sao_Paulo')::date else t.data_vencimento end,
         data_programada = case when v_sit = 'aguardando' and v_exp is not null then (v_exp at time zone 'America/Sao_Paulo')::date else t.data_programada end,
         urgente = case when v_sit = 'aguardando' then true else t.urgente end,
         valor = case when v_sit = 'aguardando' and t.parcelas = 1 and abs(t.valor - c.valor_total) >= 0.01 then c.valor_total else t.valor end,
         saldo = case when v_sit = 'aguardando' and t.parcelas = 1 and abs(t.valor - c.valor_total) >= 0.01 then c.valor_total else t.saldo end,
         ml_pagamento = v_sit, ml_pago_em = v_pago,
         ml_itens = (select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(c.itens, '[]')) i)
   where t.pedido_compra_id = p.id and t.origem = 'pedido_compra' and t.origem_ref->>'antecipado' = 'true'
     and t.situacao <> 'cancelado' and (coalesce(t.valor_pago, 0) = 0 or v_sit = 'pago')
     and (t.ml_pagamento is distinct from v_sit or t.pix is distinct from v_qr or t.ml_pago_em is distinct from v_pago or t.ml_itens is null);

  -- ---- Entrega ----
  v_env := c.envio->>'status';
  v_prev := left(c.envio->'shipping_option'->'estimated_delivery_time'->>'date', 10)::date;
  if v_prev is not null and p.situacao in ('aprovado', 'enviado', 'recebido_parcial') and p.data_entrega_prevista is distinct from v_prev then
    update pedidos_compra set data_entrega_prevista = v_prev where id = p.id;
  end if;
  if v_env is not null and v_env is distinct from c.envio_visto then
    v_txt := case v_env
      when 'handling' then 'Vendedor preparando o envio' || coalesce(' · previsão ' || to_char(v_prev, 'DD/MM'), '')
      when 'ready_to_ship' then 'Vendedor separou e etiquetou' || coalesce(' · previsão ' || to_char(v_prev, 'DD/MM'), '')
      when 'shipped' then 'Vendedor enviou' || coalesce(' · rastreio ' || (c.envio->>'tracking_number'), '') || coalesce(' · previsão ' || to_char(v_prev, 'DD/MM'), '')
      when 'delivered' then 'Entregue pelo Mercado Livre' || coalesce(' em ' || to_char(((c.envio->'status_history'->>'date_delivered')::timestamptz) at time zone 'America/Sao_Paulo', 'DD/MM "às" HH24:MI'), '')
                            || ' · falta o almoxarifado conferir e dar entrada'
      when 'not_delivered' then '⚠ O Mercado Livre informa que NÃO foi entregue · acompanhe no ML'
      when 'cancelled' then '⚠ Envio cancelado no Mercado Livre'
      else null end;
    if v_txt is not null then perform pc_evento(p.id, case when v_env in ('not_delivered', 'cancelled') then 'alerta_ml' else 'envio_ml' end, v_txt, jsonb_build_object('ml_order_id', p_ml, 'envio', v_env)); end if;
    -- chegou: avisa o almoxarifado no Dashboard (se ainda não deu entrada; na primeira leitura não, para não repetir aviso antigo)
    if v_env = 'delivered' and c.envio_visto is not null and p.situacao in ('aprovado', 'enviado', 'recebido_parcial') then
      v_de := coalesce(p.comprador_id, p.criado_por);
      if v_de is not null then
        insert into recados (de_id, para_id, texto, link)
        select v_de, u.id, 'Chegou pelo Mercado Livre: ordem de compra ' || p.numero || coalesce(' · ' || c.vendedor_nome, '')
               || '. Confira o material e dê entrada no pedido.', 'pages/compras/pedidos.html?abrir=' || p.id
          from usuarios u where u.ativo and u.perfil_id = 'estoque' and u.id <> v_de;
      end if;
    end if;
    update ml_compras set envio_visto = v_env where ml_order_id = p_ml;
  end if;
end $$;
revoke execute on function public.ml_compra_sincronizar(bigint) from public, anon, authenticated;

-- Avisos nas compras do ML ainda não pagas: Pix vencido agora manda a OC para recompra (antes só avisava)
create or replace function public.ml_compra_alertas(p_ml bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare c record; p public.pedidos_compra; v_chave text; v_txt text; v_itens text;
begin
  select * into c from public.ml_compras where ml_order_id = p_ml;
  if c.pedido_compra_id is null or c.status = 'cancelled' or c.pag_situacao = 'pago' then return; end if;
  select * into p from public.pedidos_compra where id = c.pedido_compra_id;
  if p.id is null or p.situacao in ('cancelado', 'recebido') then return; end if;
  if c.pag_situacao = 'vencido' then
    perform public.ml_compra_cancelada(p_ml);
    update public.ml_compras set aviso_visto = 'pix_vencido' where ml_order_id = p_ml;
    return;
  end if;
  v_itens := left((select string_agg(i->>'titulo', '; ') from jsonb_array_elements(coalesce(c.itens, '[]')) i), 150);
  if c.anuncio is not null and (coalesce((c.anuncio->>'disponivel')::numeric, 1) <= 0 or c.anuncio->>'status' in ('paused', 'closed', 'inactive', 'under_review')) then
    v_chave := 'anuncio_' || coalesce(c.anuncio->>'status', '') || '_' || coalesce(c.anuncio->>'disponivel', '');
    v_txt := '⚠ O anúncio da compra da OC ' || p.numero || ' (' || coalesce(v_itens, '') || ') está '
      || case when coalesce((c.anuncio->>'disponivel')::numeric, 1) <= 0 then 'SEM ESTOQUE' when c.anuncio->>'status' = 'paused' then 'PAUSADO' else 'ENCERRADO' end
      || ' no Mercado Livre. Confira no ML se a compra foi cancelada; se foi, não pague e compre em outro anúncio.';
  end if;
  if v_chave is null or v_chave is not distinct from c.aviso_visto then return; end if;
  perform public.pc_evento(p.id, 'alerta_ml', v_txt, jsonb_build_object('ml_order_id', p_ml));
  perform public.pc_avisar_compra(p.id, v_txt, false);
  update public.ml_compras set aviso_visto = v_chave where ml_order_id = p_ml;
end $$;
revoke execute on function public.ml_compra_alertas(bigint) from public, anon, authenticated;

-- Qualquer OC cancelada que atende solicitação: recado para quem pediu
create or replace function public.pc_cancelada_avisa()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_de uuid;
begin
  if new.situacao = 'cancelado' and old.situacao is distinct from 'cancelado' then
    v_de := nullif((select valor from public.integracao_config where chave = 'recados_sistema_de'), '')::uuid;
    insert into public.recados (de_id, para_id, texto, link, prazo)
    select coalesce(v_de, s.solicitante_id), s.solicitante_id,
           left('A OC ' || new.numero || ' que atendia a sua solicitação ' || s.numero || ' foi cancelada'
             || coalesce(' (' || lower(new.motivo_cancelamento) || ')', '') || '. O seu pedido voltou para a fila do comprador.', 2000),
           'pages/compras/solicitacoes.html', (now() at time zone 'America/Sao_Paulo')::date
      from (select distinct s.id, s.numero, s.solicitante_id
              from public.solicitacoes_compra s
             where s.id in (select i.solicitacao_id from public.solicitacoes_compra_itens i where i.pedido_id = new.id
                            union select ps.solicitacao_id from public.pedidos_compra_solicitacoes ps where ps.pedido_id = new.id)) s
      join public.usuarios u on u.id = s.solicitante_id and u.ativo
     where s.solicitante_id is not null and s.solicitante_id is distinct from coalesce(new.comprador_id, new.criado_por);
  end if;
  return null;
end $$;
revoke execute on function public.pc_cancelada_avisa() from public, anon, authenticated;

create or replace trigger pc_cancelada_avisa after update of situacao on public.pedidos_compra
  for each row execute function public.pc_cancelada_avisa();

-- 5) Conta a pagar da OC do ML só depois da compra feita no ML
do $$ declare d text; n text; begin
  d := pg_get_functiondef('public.pc_projetar(bigint)'::regprocedure);
  if position('OC do pedido de aprovação do Mercado Livre' in d) > 0 then return; end if;   -- já aplicado
  n := replace(d,
$x$    if exists (select 1 from public.titulos_pagar where pedido_compra_id = p_id and origem_ref->>'antecipado' = 'true' and situacao <> 'cancelado') then return 0; end if;$x$,
$x$    -- OC do pedido de aprovação do Mercado Livre: a conta só nasce quando a compra é feita no ML (e some se o ML cancelar a compra)
    if p.ml_item_id is not null and not exists (select 1 from public.ml_compras m where m.pedido_compra_id = p_id)
       and exists (select 1 from public.fornecedores f where f.id = p.fornecedor_id and upper(trim(f.nome)) = 'MERCADO LIVRE') then
      delete from public.titulos_pagar where pedido_compra_id = p_id and origem = 'pedido_compra' and origem_ref->>'antecipado' = 'true'
         and coalesce(valor_pago, 0) = 0 and situacao in ('aberto', 'programado');
      return 0;
    end if;
    if exists (select 1 from public.titulos_pagar where pedido_compra_id = p_id and origem_ref->>'antecipado' = 'true' and situacao <> 'cancelado') then return 0; end if;$x$);
  if n = d then raise exception 'pc_projetar: ponto de troca não encontrado'; end if;
  execute n;
end $$;

-- a compra do ML foi ligada à OC: a conta a pagar nasce agora (e o Pix entra logo em seguida)
do $$ declare d text; n text; begin
  d := pg_get_functiondef('public.ml_compra_ligar(bigint, bigint, text)'::regprocedure);
  if position('perform pc_projetar(p_pedido)' in d) > 0 then return; end if;   -- já aplicado
  n := replace(d, $x$  perform ml_compra_sincronizar(p_ml);
end $x$, $x$  perform pc_projetar(p_pedido);
  perform ml_compra_sincronizar(p_ml);
end $x$);
  if n = d then raise exception 'ml_compra_ligar: ponto de troca não encontrado'; end if;
  execute n;
end $$;

-- OCs do ML aprovadas e ainda não compradas: tira a conta sem Pix (volta sozinha com a compra)
select public.pc_projetar(p.id)
  from public.pedidos_compra p
 where p.ml_item_id is not null and p.situacao in ('aprovado', 'enviado') and coalesce(p.origem, 'sistema') <> 'tiny'
   and not exists (select 1 from public.ml_compras m where m.pedido_compra_id = p.id);
