-- =====================================================================
-- 209 · Cartão de crédito BTG da NOX 30 no contas a pagar
--  · Cria a "conta" Cartão de crédito BTG 30 (tipo cartão), para dizer em qual cartão cada compra foi feita.
--  · As compras já lançadas no cartão BTG (PC-00069, PC-00070 e PC-00071) passam a apontar para esse cartão,
--    no pedido e em todas as parcelas do contas a pagar.
--  · Na tela do contas a pagar, essas parcelas ganham destaque: "CARTÃO BTG 30 · PARCELA x/y" e o aviso de que
--    são pagas na fatura (não pagar por Pix/boleto). Ao dar baixa por outra conta, o sistema pede confirmação.
--  · Para desfazer: tirar o cartão dos títulos (Conta prevista vazia) e inativar a conta.
-- =====================================================================

insert into public.contas_bancarias (empresa_id, tipo, banco, descricao, situacao, conciliavel, saldo_inicial)
select 1, 'cartao', 'BTG Pactual', 'Cartão de crédito BTG 30', 'ativo', false, 0
 where not exists (select 1 from public.contas_bancarias where empresa_id = 1 and tipo = 'cartao' and descricao = 'Cartão de crédito BTG 30');

update public.pedidos_compra
   set conta_bancaria_id = (select id from public.contas_bancarias where empresa_id = 1 and tipo = 'cartao' and descricao = 'Cartão de crédito BTG 30')
 where numero in ('PC-00069', 'PC-00070', 'PC-00071') and conta_bancaria_id is null;

update public.titulos_pagar t
   set conta_bancaria_id = p.conta_bancaria_id
  from public.pedidos_compra p
 where t.pedido_compra_id = p.id and p.numero in ('PC-00069', 'PC-00070', 'PC-00071')
   and t.conta_bancaria_id is null and t.situacao in ('aberto', 'programado', 'parcial');
