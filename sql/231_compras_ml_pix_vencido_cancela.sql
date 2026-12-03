-- =====================================================================
-- 231 · Compras no Mercado Livre: Pix vencido cancela a OC e avisa quem pediu
--
-- O que muda (linguagem de negócio):
-- 1) Quando o Pix de uma compra do ML vence sem pagamento, o ML cancela o pagamento e a compra
--    morre ("O prazo para pagar sua compra venceu" — só dá para comprar de novo). O ML NÃO marca
--    a compra como cancelada para o sistema; por isso antes o sistema só avisava o comprador.
--    Agora o Pix vencido é tratado como compra cancelada: a OC é cancelada sozinha, a conta a
--    pagar sai, o item volta para a fila do comprador e vai recado para o comprador.
-- 2) Toda OC cancelada (pelo sistema ou por alguém) que atende uma solicitação de compra manda
--    recado para quem pediu: "a OC foi cancelada e o seu pedido voltou para a fila do comprador".
-- Sem drop. Para desfazer: reaplicar ml_compra_cancelada e ml_compra_alertas do 214.
-- =====================================================================

-- O ML cancelou a compra (ou o Pix venceu): cancela a OC se não foi paga nem recebida e avisa o comprador.
-- Quem pediu é avisado pelo gatilho pc_cancelada_avisa (abaixo), que vale para qualquer cancelamento.
create or replace function public.ml_compra_cancelada(p_ml bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare c record; p public.pedidos_compra; v_itens text; v_motivo text;
begin
  select * into c from public.ml_compras where ml_order_id = p_ml;
  if c.pedido_compra_id is null then return; end if;
  select * into p from public.pedidos_compra where id = c.pedido_compra_id for update;
  if p.id is null or p.situacao in ('cancelado', 'recebido') then return; end if;
  v_itens := left((select string_agg(coalesce((i->>'quantidade') || '× ', '') || (i->>'titulo'), '; ') from jsonb_array_elements(coalesce(c.itens, '[]')) i), 200);
  v_motivo := case when c.status = 'cancelled' then 'o Mercado Livre cancelou a compra' else 'o Pix venceu sem pagamento e o Mercado Livre cancelou o pagamento' end;
  if p.situacao = 'recebido_parcial' or p.valor_recebido > 0
     or exists (select 1 from public.titulos_pagar where pedido_compra_id = p.id and coalesce(valor_pago, 0) > 0) then
    perform public.pc_evento(p.id, 'alerta_ml', '⚠ Na compra ' || p_ml || ', ' || v_motivo || ', mas a OC já tem pagamento ou recebimento · confira o reembolso no ML');
    perform public.pc_avisar_compra(p.id, '⚠ Na compra da OC ' || p.numero || ' (' || coalesce(v_itens, '') || '), ' || v_motivo || ', mas ela já foi paga ou recebida. Confira o reembolso no ML.', false);
    return;
  end if;
  update public.pedidos_compra set situacao = 'cancelado',
         motivo_cancelamento = upper('Cancelada automaticamente: ' || v_motivo || ' (pedido ML ' || p_ml || ')')
   where id = p.id;
  perform public.pc_projetar(p.id);
  update public.titulos_pagar set situacao = 'cancelado', motivo_cancelamento = 'OC ' || p.numero || ' CANCELADA: ' || upper(v_motivo)
   where pedido_compra_id = p.id and coalesce(valor_pago, 0) = 0 and situacao not in ('cancelado', 'pago');
  perform public.pc_evento(p.id, 'cancelado', 'Cancelado automaticamente: ' || v_motivo || ' (compra ' || p_ml || ') · itens de solicitação voltaram para a fila do comprador');
  perform public.pc_avisar_compra(p.id, 'OC ' || p.numero || ' cancelada sozinha: ' || v_motivo || ' (' || coalesce(v_itens, '') || '). '
    || 'A conta a pagar saiu e o item voltou para a fila. Se ainda precisa, faça um novo pedido de aprovação do ML.', false);
end $$;
revoke execute on function public.ml_compra_cancelada(bigint) from public, anon, authenticated;

-- Avisos/ações nas compras do ML ainda não pagas: Pix vencido agora cancela a OC (antes só avisava)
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
