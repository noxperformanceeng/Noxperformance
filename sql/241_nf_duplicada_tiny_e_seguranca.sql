-- =====================================================================
-- 241 · Contas a pagar: trava NF já lançada (Tiny) + ajustes de segurança
--  · Ao "Conferir e lançar" uma NF recebida, o sistema procura no Contas a pagar títulos do mesmo
--    fornecedor/empresa com o MESMO número de NF (vindos do Tiny ou de outro pedido). Se achar, NÃO
--    deixa lançar de novo (era o que duplicava a cobrança: casos USICAST NF 160474 e Nosso Turbo).
--  · Nova ação do financeiro na conferência: "Já lançada no financeiro" — fecha a entrada sem criar
--    parcelas (com o motivo registrado no histórico do pedido). Serve para pedido de regularização
--    de NF que já está no Tiny.
--  · Pedido de regularização (cotação dispensada com "regularização") mostra as contas do Tiny do
--    mesmo fornecedor dos últimos 120 dias, para o financeiro conferir antes de lançar.
--  · Segurança: as rotinas automáticas do almoxarifado (tarefa de locais e aviso semanal de sem
--    estoque) deixam de poder ser chamadas pela internet; só o agendador do banco roda.
--    Funções auxiliares ganham search_path fixo (aviso do Supabase).
--  · Desfazer: as funções antigas estão nos arquivos 0xx; nada é apagado.
-- =====================================================================

-- 1) Títulos que já existem para a NF desta entrada
create or replace function public.pc_recebimento_duplicados(p_rec bigint)
returns table (titulo_id bigint, origem text, situacao text, valor numeric, vencimento date, descricao text, motivo text)
language plpgsql stable security definer set search_path = public
as $$
declare r public.pedidos_compra_recebimentos; p public.pedidos_compra; v_num text; v_reg boolean;
begin
  if not (select public.pode('pagar', 'ver')) then raise exception 'Sem permissão no contas a pagar'; end if;
  select * into r from public.pedidos_compra_recebimentos where id = p_rec;
  if r.id is null then return; end if;
  select * into p from public.pedidos_compra where id = r.pedido_id;
  v_num := nullif(ltrim(regexp_replace(coalesce(r.nf_numero, ''), '\D', '', 'g'), '0'), '');
  v_reg := coalesce(p.cotacao_dispensa->>'motivo', '') || ' ' || coalesce(p.cotacao_dispensa_pedido->>'motivo', '') ~* 'regulariz';

  -- a) mesmo número de NF, mesmo fornecedor e empresa (Tiny ou outro pedido)
  if v_num is not null and upper(r.nf_numero) <> 'SEM NF' then
    return query
      select t.id, t.origem, t.situacao, t.valor, t.data_vencimento, left(t.descricao, 120), 'mesma_nf'::text
        from public.titulos_pagar t
       where t.fornecedor_id = p.fornecedor_id and t.empresa_id = p.empresa_id
         and t.situacao <> 'cancelado' and not coalesce(t.projecao, false)
         and not (t.origem = 'pedido_compra' and t.origem_ref->>'recebimento_id' = r.id::text)
         and (coalesce(t.descricao, '') ~* ('NF\s*n?[º°o]?\.?\s*0*' || v_num || '\M')
              or coalesce(t.documento, '') ~* ('NF\s*0*' || v_num || '\M')
              or ltrim(coalesce(t.origem_ref->>'nf', ''), '0') = v_num)
       order by t.data_vencimento;
  end if;

  -- b) pedido de regularização: contas do Tiny do fornecedor (120 dias antes da entrada) para conferir
  if v_reg then
    return query
      select t.id, t.origem, t.situacao, t.valor, t.data_vencimento, left(t.descricao, 120), 'regularizacao'::text
        from public.titulos_pagar t
       where t.fornecedor_id = p.fornecedor_id and t.empresa_id = p.empresa_id and t.origem = 'importacao'
         and t.situacao <> 'cancelado' and not coalesce(t.projecao, false)
         and t.data_emissao >= coalesce(r.data_recebimento, r.criado_em::date) - 120
       order by t.data_vencimento;
  end if;
end $$;
revoke execute on function public.pc_recebimento_duplicados(bigint) from public, anon;
grant execute on function public.pc_recebimento_duplicados(bigint) to authenticated;

-- 2) Lançar: trava quando a mesma NF já está no contas a pagar
do $$
declare v_def text; v_ancora text := 'if r.situacao_financeiro = ''devolvido'' then raise exception ''Esta NF foi devolvida: espere compras/almoxarifado reenviar''; end if;';
begin
  v_def := pg_get_functiondef('public.pc_recebimento_lancar(bigint, jsonb, bigint)'::regprocedure);
  if position('pc_recebimento_duplicados' in v_def) = 0 then
    if position(v_ancora in v_def) = 0 then raise exception 'pc_recebimento_lancar: trecho de referência não encontrado'; end if;
    v_def := replace(v_def, v_ancora, v_ancora || '
  if exists (select 1 from public.pc_recebimento_duplicados(p_rec) d where d.motivo = ''mesma_nf'') then
    raise exception ''A NF % deste fornecedor já está no contas a pagar (títulos nº %). Lançar de novo duplica a cobrança. Se for regularização de NF já lançada, use "Já lançada no financeiro".'',
      r.nf_numero, (select string_agg(d.titulo_id::text, '', '') from public.pc_recebimento_duplicados(p_rec) d where d.motivo = ''mesma_nf'');
  end if;');
    execute v_def;
  end if;
end $$;

-- 3) Nova ação: "Já lançada no financeiro" (fecha a entrada sem criar parcelas)
do $$
declare v_def text; v_ancora text := 'else raise exception ''Ação desconhecida''; end if;';
begin
  v_def := pg_get_functiondef('public.pc_recebimento_acao(bigint, text, text)'::regprocedure);
  if position('ja_lancado' in v_def) = 0 then
    if position(v_ancora in v_def) = 0 then raise exception 'pc_recebimento_acao: trecho de referência não encontrado'; end if;
    v_def := replace(v_def, v_ancora, 'elsif p_acao = ''ja_lancado'' then
    if not (select public.pode(''pagar'', ''criar'')) then raise exception ''Sem permissão no contas a pagar''; end if;
    if r.situacao_financeiro <> ''aguardando'' then raise exception ''Só NF aguardando o financeiro pode ser fechada como já lançada''; end if;
    if length(coalesce(trim(p_motivo), '''')) < 10 then raise exception ''Explique onde a conta já está lançada (ex.: Tiny, NF 1809, 3 parcelas)''; end if;
    update public.pedidos_compra_recebimentos set situacao_financeiro = ''lancado'', parcelas = ''[]''::jsonb, lancado_por = auth.uid(), lancado_em = now(),
           observacao = concat_ws('' · '', observacao, ''Já lançada no financeiro: '' || trim(p_motivo))
     where id = p_rec;
    perform public.pc_evento(r.pedido_id, ''ja_lancado_cp'', ''NF '' || r.nf_numero || '' fechada sem gerar parcelas (já lançada no financeiro): '' || trim(p_motivo), jsonb_build_object(''recebimento_id'', p_rec));
  ' || v_ancora);
    execute v_def;
  end if;
end $$;

-- 4) Segurança: rotinas do agendador não podem ser chamadas de fora
revoke execute on function public.almox_tarefa_locais(integer, integer) from public, anon, authenticated;
revoke execute on function public.almox_sem_estoque_semanal() from public, anon, authenticated;
revoke execute on function public.almox_fecha_recado_local() from public, anon;
revoke execute on function public.almox_recado_local_protege() from public, anon;
revoke execute on function public.almox_sem_estoque_libera() from public, anon;
revoke execute on function public.cot_orcamento_para_oc() from public, anon;
revoke execute on function public.pc_dispensa_na_aprovacao() from public, anon;
revoke execute on function public.pc_ml_tentar_ligar() from public, anon;

alter function public.tiny_num(text) set search_path = public;
alter function public.tiny_data(text) set search_path = public;
alter function public.rh_quinto_dia_util(date) set search_path = public;
alter function public.nivel_rank(text) set search_path = public;
alter function public.almox_texto_local(integer, integer, text, text, integer) set search_path = public;
alter function public.ml_texto_simples(text) set search_path = public;
alter function public.ml_reais(numeric) set search_path = public;

-- Resultado esperado:
--  select * from public.pc_recebimento_duplicados(24);  -- Nosso Turbo PC-00089: lista as contas do Tiny (regularização)
--  has_function_privilege('anon', 'public.almox_tarefa_locais(integer,integer)', 'execute') = false
