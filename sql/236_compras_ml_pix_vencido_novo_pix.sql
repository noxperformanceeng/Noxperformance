-- =====================================================================
-- 236 · Compras no Mercado Livre: Pix vencido NÃO manda recomprar — gera-se um Pix novo na mesma compra
--
-- O que muda (linguagem de negócio):
-- · Correção do 231. Quando o Pix vence, o ML mostra "pagamento cancelado", mas a compra continua aberta:
--   dá para gerar um Pix novo nela (Minhas compras › a compra › Pagar). Foi o que aconteceu com a bomba da
--   PC-00092/PC-00100. Por isso:
--   - Pix vencido: a OC continua com a mesma compra; o Pix velho sai do Contas a pagar e o comprador recebe
--     recado "gere um Pix novo na mesma compra, NÃO compre de novo". O Pix novo chega sozinho.
--   - Só quando o ML cancela a compra de fato (sem estoque, ou muitos dias sem pagar) a OC volta para
--     "falta comprar no ML" para recomprar (regra do 231, que continua valendo).
-- · Textos da linha do tempo ajustados.
-- Sem drop. Para desfazer: reaplicar ml_compra_alertas do 231.
-- =====================================================================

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
  v_itens := left((select string_agg(i->>'titulo', '; ') from jsonb_array_elements(coalesce(c.itens, '[]')) i), 150);
  if c.pag_situacao = 'vencido' then
    -- um aviso por Pix vencido (se vencer de novo, avisa de novo)
    v_chave := 'pix_vencido_' || coalesce((select max(x->>'id') from jsonb_array_elements(coalesce(c.pagamentos, '[]')) x), '');
    v_txt := '⚠ O Pix da compra da OC ' || p.numero || ' (' || coalesce(v_itens, '') || ') venceu sem pagamento. '
      || 'NÃO compre de novo e NÃO cancele a OC: no Mercado Livre abra Minhas compras › esta compra › Pagar e gere um Pix novo. '
      || 'Ele chega sozinho no Contas a pagar. Se o ML cancelar a compra, a OC volta sozinha para recomprar.';
  elsif c.anuncio is not null and (coalesce((c.anuncio->>'disponivel')::numeric, 1) <= 0 or c.anuncio->>'status' in ('paused', 'closed', 'inactive', 'under_review')) then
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

-- linha do tempo: texto do Pix vencido
do $$ declare d text; n text; begin
  d := pg_get_functiondef('public.ml_compra_sincronizar(bigint)'::regprocedure);
  if position('gere um Pix novo na mesma compra' in d) > 0 then return; end if;   -- já aplicado
  n := replace(d, $x$'⚠ O Pix venceu sem pagamento · o Mercado Livre cancelou a compra · a OC volta para aprovada para comprar de novo'$x$,
                  $x$'⚠ O Pix venceu sem pagamento · gere um Pix novo na mesma compra no ML (Minhas compras › Pagar); não compre de novo'$x$);
  if n = d then raise exception 'ml_compra_sincronizar: ponto de troca não encontrado'; end if;
  execute n;
end $$;

-- texto do cancelamento pelo ML (agora só acontece quando o ML cancela a compra de fato)
do $$ declare d text; n text; begin
  d := pg_get_functiondef('public.ml_compra_cancelada(bigint)'::regprocedure);
  if position('o ML cancelou a compra por falta de pagamento' in d) > 0 then return; end if;   -- já aplicado
  n := replace(d, $x$'o Pix venceu sem pagamento e o Mercado Livre cancelou a compra'$x$, $x$'o ML cancelou a compra por falta de pagamento'$x$);
  if n = d then raise exception 'ml_compra_cancelada: ponto de troca não encontrado'; end if;
  execute n;
end $$;
