-- ==========================================================================
-- 253 · Liga 4 notas que estavam na SEFAZ a entradas fechadas como "SEM NF" (ok do Paulo em 15/12)
--   PC-00115 (HM)    ↔ NF 10809 · R$1.698,72 · mesmos 20 itens
--   PC-00137 (HM)    ↔ NF 10881 · R$304,08   · 300 arruelas de funileiro
--   PC-00106 (CMMAQ) ↔ NF 11930 · R$1.900,00 · 2 pinças anel (NOX 37)
--   PC-00050 (HM)    ↔ NF 10867 · R$553,94   · já tinha o número digitado, faltava ligar a nota
-- E o cadastro da HM: todas as 9 notas da HM saem pela FILIAL (CNPJ 00.156.268/0002-06, fornecedor 187);
-- a MATRIZ (0001-17, fornecedor 60) nunca emitiu. Os pedidos e títulos da HM passam para a filial.
-- Não mexe em estoque nem em valor de título (os títulos continuam com o valor do pedido; a Danielle ajusta
-- diferença de centavos se quiser). Título já pago: não troca o "documento" (regra do contas a pagar).
-- Correção de dados: roda uma vez só (se já rodou, não faz nada).
-- ==========================================================================

do $$
declare v record; n public.nfe_entrada; r public.pedidos_compra_recebimentos;
begin
  if exists (select 1 from public.almox_chegadas where pedido_id = 115 and nfe_id = 349) then
    raise notice '253 já aplicado'; return;
  end if;

  -- HM: pedidos e títulos da matriz (60) passam para a filial (187), que é quem emite as notas
  update public.pedidos_compra set fornecedor_id = 187 where fornecedor_id = 60;
  update public.titulos_pagar set fornecedor_id = 187 where fornecedor_id = 60 and pedido_compra_id is not null and coalesce(valor_pago, 0) = 0;
  update public.fornecedores set observacoes = concat_ws(E'\n', observacoes,
      'MATRIZ: AS NOTAS DA HM SAEM PELA FILIAL (CNPJ 00.156.268/0002-06). USE O CADASTRO DA FILIAL NOS PEDIDOS DE COMPRA. (15/12/2026)')
   where id = 60;

  for v in select * from (values (115::bigint, 349::bigint), (137, 482), (106, 554), (50, 474)) x(pid, nid) loop
    select * into n from public.nfe_entrada where id = v.nid;
    select rc.* into r from public.pedidos_compra_recebimentos rc where rc.pedido_id = v.pid order by rc.id desc limit 1;

    update public.pedidos_compra_recebimentos
       set nf_numero = n.numero, nf_serie = n.serie, nf_chave = n.chave,
           nf_data_emissao = (n.data_emissao at time zone 'America/Sao_Paulo')::date,
           observacao = concat_ws(' · ', nullif(observacao, ''), 'NF ' || n.numero || ' ligada em 15/12/2026 (a nota estava na SEFAZ)')
     where id = r.id;

    update public.almox_chegadas
       set nfe_id = n.id, nf_numero = n.numero,
           nf_obs = concat_ws(E'\n', nf_obs, '15/12 · NF ' || n.numero || ' encontrada na SEFAZ e ligada (ok do Paulo)'
                     || case when sem_nf_motivo is not null then ' · antes estava SEM NF: ' || sem_nf_motivo else '' end),
           sem_nf_motivo = null, sem_nf_por = null, sem_nf_em = null
     where pedido_id = v.pid;

    update public.nfe_entrada
       set pedido_compra_id = v.pid, situacao = 'lancada',
           conferida_em = coalesce(conferida_em, now()),
           observacoes = concat_ws(E'\n', observacoes, 'Ligada ao ' || (select numero from public.pedidos_compra where id = v.pid) || ' em 15/12/2026 (entrada estava SEM NF)')
     where id = n.id;

    update public.titulos_pagar t
       set nf_entrada_id = n.id,
           descricao = 'NF ' || n.numero || ' · ' || (select numero from public.pedidos_compra where id = v.pid),
           origem_ref = coalesce(t.origem_ref, '{}'::jsonb) || jsonb_build_object('nf', n.numero),
           documento = case when coalesce(t.valor_pago, 0) = 0 then 'NF ' || n.numero else t.documento end
     where t.pedido_compra_id = v.pid and t.origem = 'pedido_compra' and t.situacao <> 'cancelado';

    perform public.pc_evento(v.pid, 'nf_vinculada', 'NF ' || n.numero || ' encontrada na SEFAZ e ligada à entrada que estava SEM NF (15/12, ok do Paulo)');
    begin
      perform public.nfe_manifestar_pedir(n.id, 'confirmacao', null, 'automatico');
    exception when others then raise notice 'confirmação da NF % não entrou na fila: %', n.numero, sqlerrm;
    end;
  end loop;
end $$;
