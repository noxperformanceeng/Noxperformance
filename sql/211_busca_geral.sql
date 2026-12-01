-- =====================================================================
-- 211 · Busca geral do sistema (botão "Buscar" no menu ou Ctrl+K)
--  · Uma caixa só procura telas e registros: clientes, fornecedores, produtos, vendas, pedidos e solicitações
--    de compra, contas a pagar, notas fiscais de entrada, leads do CRM e colaboradores.
--  · Cada pessoa só encontra o que já pode ver nas telas: a busca roda com o login dela (mesmas regras de
--    acesso de cada tela) e não traz valores em R$.
--  · Sem acento, palavras em qualquer ordem, tolera singular/plural ("nota fiscal" acha "notas fiscais").
--  · Só uma função nova; nada existente muda.
-- =====================================================================

-- Roda com o login de quem busca (security invoker): as regras de acesso (RLS) de cada tabela valem aqui também.
create or replace function public.busca_geral(p_termo text)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare
  -- sem acento e minúsculo; cada palavra vira um padrão: palavra curta (1-2 letras) só no começo de palavra,
  -- palavra de 5+ letras vale também sem a última letra (plural: "fiscal" acha "fiscais")
  ca constant text := 'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ';
  sa constant text := 'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC';
  w text[] := array(select x from unnest(regexp_split_to_array(lower(translate(btrim(coalesce(p_termo, '')), ca, sa)), '\s+')) x where x <> '');
  pats text[] := array(select case when length(x) <= 2 then '% ' || x || '%' when length(x) >= 5 then '%' || left(x, -1) || '%' else '%' || x || '%' end from unnest(w) x);
  r jsonb := '[]'::jsonb;
  lim constant int := 6;
begin
  if auth.uid() is null then raise exception 'Faça login'; end if;
  if coalesce(length(array_to_string(w, '')), 0) < 2 then return r; end if;

  if public.pode('clientes') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Cliente' tipo, c.id, c.nome titulo,
             concat_ws(' · ', nullif(c.nome_fantasia, ''), case c.tipo_cliente when 'representante' then 'Representante' end, nullif(concat_ws('/', c.cidade, c.uf), '')) sub,
             'pages/cadastros/clientes.html?abrir=' || c.id tela
        from public.clientes c
       where (' ' || lower(translate(concat_ws(' ', c.nome, c.nome_fantasia, c.cpf_cnpj, c.email, c.telefone, c.celular, c.cidade), ca, sa))) like all (pats)
       order by (c.situacao = 'ativo') desc, length(c.nome) limit lim) x), '[]');
  end if;

  if public.pode('fornecedores') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Fornecedor' tipo, f.id, f.nome titulo,
             concat_ws(' · ', nullif(f.nome_fantasia, ''), nullif(f.categoria, ''), nullif(concat_ws('/', f.cidade, f.uf), '')) sub,
             'pages/cadastros/fornecedores.html?abrir=' || f.id tela
        from public.fornecedores f
       where (' ' || lower(translate(concat_ws(' ', f.nome, f.nome_fantasia, f.cnpj, f.categoria, f.email, f.cidade), ca, sa))) like all (pats)
       order by (f.situacao = 'ativo') desc, length(f.nome) limit lim) x), '[]');
  end if;

  if public.pode('produtos') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Produto' tipo, p.id, concat_ws(' · ', p.codigo, p.descricao) titulo,
             concat_ws(' · ', p.tipo, nullif(p.grupo, ''), case when p.situacao <> 'ativo' then 'inativo' end) sub,
             'pages/cadastros/produtos.html?abrir=' || p.id tela
        from public.produtos p
       where (' ' || lower(translate(concat_ws(' ', p.codigo, p.descricao, p.gtin, p.codigo_desenho, p.ref_tiny), ca, sa))) like all (pats)
       order by (p.situacao = 'ativo') desc, (lower(p.codigo) = w[1]) desc, length(p.descricao) limit lim) x), '[]');
  end if;

  if public.pode('pedidos') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Venda' tipo, v.id, 'Venda ' || coalesce(v.numero_externo, v.id::text) titulo,
             concat_ws(' · ', v.cliente_nome, to_char(v.data_pedido, 'DD/MM/YYYY'), v.situacao, case when v.nf_numero is not null then 'NF ' || v.nf_numero end) sub,
             'pages/comercial/pedidos-venda.html?abrir=' || v.id tela
        from public.pedidos_venda v
       where (' ' || lower(translate(concat_ws(' ', v.numero_externo, v.pack_id, v.envio_id, v.codigo_rastreio, v.cliente_nome, v.nf_numero), ca, sa))) like all (pats)
       order by v.data_pedido desc nulls last limit lim) x), '[]');
  end if;

  if public.pode('compras') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Pedido de compra' tipo, o.id, o.numero titulo,
             concat_ws(' · ', f.nome, to_char(o.data_pedido, 'DD/MM/YYYY'), o.situacao) sub,
             'pages/compras/pedidos.html?abrir=' || o.id tela
        from public.pedidos_compra o left join public.fornecedores f on f.id = o.fornecedor_id
       where (' ' || lower(translate(concat_ws(' ', 'oc pc', o.numero, ltrim(regexp_replace(o.numero::text, '\D', '', 'g'), '0'), o.numero_tiny, o.orcamento_numero, f.nome, f.nome_fantasia), ca, sa))) like all (pats)
       order by o.data_pedido desc nulls last, o.id desc limit lim) x), '[]');
  end if;

  if public.pode('solicitacoes_compra') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Solicitação de compra' tipo, s.id, s.numero::text titulo,
             concat_ws(' · ', left(s.justificativa, 80), to_char(s.data_solicitacao, 'DD/MM/YYYY'), s.situacao) sub,
             'pages/compras/solicitacoes.html?abrir=' || s.id tela
        from public.solicitacoes_compra s
       where (' ' || lower(translate(concat_ws(' ', 'sc solicitacao', s.numero, ltrim(regexp_replace(s.numero::text, '\D', '', 'g'), '0'), s.justificativa), ca, sa))) like all (pats)
       order by s.data_solicitacao desc nulls last, s.id desc limit lim) x), '[]');
  end if;

  if public.pode('pagar') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Conta a pagar' tipo, t.id, coalesce(nullif(t.descricao, ''), t.documento, 'Título ' || t.id) titulo,
             concat_ws(' · ', f.nome, nullif(t.documento, ''), 'venc. ' || to_char(t.data_vencimento, 'DD/MM/YYYY'), t.situacao) sub,
             'pages/financeiro/contas-pagar.html?abrir=' || t.id tela
        from public.titulos_pagar t left join public.fornecedores f on f.id = t.fornecedor_id
       where (' ' || lower(translate(concat_ws(' ', t.documento, t.descricao, f.nome, f.nome_fantasia), ca, sa))) like all (pats)
       order by t.data_vencimento desc nulls last limit lim) x), '[]');
  end if;

  if public.pode('notas') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Nota fiscal de entrada' tipo, n.id, 'NF ' || n.numero || coalesce(' · ' || n.emitente_nome, '') titulo,
             concat_ws(' · ', to_char(n.data_emissao, 'DD/MM/YYYY'), n.situacao) sub,
             'pages/financeiro/notas-fiscais.html?abrir=' || n.id tela
        from public.nfe_entrada n
       where (' ' || lower(translate(concat_ws(' ', 'nf nota', n.numero, n.chave, n.emitente_nome, n.emitente_cnpj), ca, sa))) like all (pats)
       order by n.data_emissao desc nulls last limit lim) x), '[]');
  end if;

  if public.pode('crm') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Lead (CRM)' tipo, l.id, l.nome titulo,
             concat_ws(' · ', nullif(l.interesse, ''), l.canal, l.etapa) sub,
             'pages/comercial/crm.html?abrir=' || l.id tela
        from public.crm_leads l
       where (' ' || lower(translate(concat_ws(' ', l.nome, l.telefone, l.interesse, l.pedido_ref), ca, sa))) like all (pats)
       order by l.data_contato desc nulls last, l.id desc limit lim) x), '[]');
  end if;

  if public.pode('funcionarios') then
    r := r || coalesce((select jsonb_agg(x) from (
      select 'Colaborador' tipo, c.id, c.nome titulo,
             concat_ws(' · ', nullif(c.cargo, ''), nullif(c.setor, ''), case when c.situacao <> 'ativo' then c.situacao end) sub,
             'pages/cadastros/funcionarios.html?abrir=' || c.id tela
        from public.funcionarios c
       where (' ' || lower(translate(concat_ws(' ', c.nome, c.matricula, c.cargo, c.setor), ca, sa))) like all (pats)
       order by (c.situacao = 'ativo') desc, c.nome limit lim) x), '[]');
  end if;

  return r;
end $$;
revoke execute on function public.busca_geral(text) from public, anon;
grant execute on function public.busca_geral(text) to authenticated;
