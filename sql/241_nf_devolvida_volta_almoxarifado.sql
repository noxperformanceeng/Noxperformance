-- =====================================================================
-- 241 · NF devolvida pelo financeiro volta para o almoxarifado corrigir (caso PC-00049, 04/12/2026)
--  O que muda, em linguagem de negócio:
--  1. Quando o financeiro devolve uma entrada (Contas a pagar › NF recebidas › Devolver), quem deu a
--     entrada e o comprador recebem um RECADO com o motivo. Hoje o aviso só aparecia dentro da ficha
--     do pedido e ninguém do almoxarifado via.
--  2. Nova forma de INFORMAR A NF numa entrada que já mexeu no estoque (devolvida, ou "SEM NF"
--     aguardando o financeiro). Escolhe a NF que chegou da SEFAZ, anexa o XML ou digita o número e
--     anexa o PDF. A entrada troca "SEM NF" pela NF, a NF fica ligada ao pedido, os vencimentos saem das
--     duplicatas do XML e a entrada volta para o financeiro como "aguardando". O ESTOQUE NÃO É MEXIDO DE
--     NOVO e o valor da entrada continua o mesmo.
--  3. "Acertei · reenviar" (motivo que não é a NF) passa a valer também para o perfil do almoxarifado
--     (almoxarifado:criar). Antes só compras:alterar ou estoque:alterar.
--  4. Lista "devolvidas pelo financeiro" para a tela Estoque › Recebimento e para o Dashboard
--     (sem valores para quem não vê preço).
--  Sem tabela nova (as tabelas usadas já têm RLS, auditoria e tempo real). Sem drop.
--  Para desfazer: voltar pc_recebimento_acao do 132. As funções novas não são chamadas por mais nada.
-- =====================================================================

-- ---------- 1. Devolver avisa por recado; reenviar aceita o almoxarifado ----------
create or replace function public.pc_recebimento_acao(p_rec bigint, p_acao text, p_motivo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pedidos_compra_recebimentos; p public.pedidos_compra; v_forn text; v_link text; v_para uuid;
begin
  select * into r from public.pedidos_compra_recebimentos where id = p_rec for update;
  if r.id is null then raise exception 'Entrada não encontrada'; end if;
  v_link := 'pages/estoque/recebimento.html?devolvida=' || p_rec;
  if p_acao = 'devolver' then
    if not (select public.pode('pagar', 'criar')) then raise exception 'Sem permissão no contas a pagar'; end if;
    if r.situacao_financeiro <> 'aguardando' then raise exception 'Só NF aguardando o financeiro pode ser devolvida'; end if;
    if coalesce(trim(p_motivo), '') = '' then raise exception 'Informe o motivo da devolução'; end if;
    update public.pedidos_compra_recebimentos set situacao_financeiro = 'devolvido', devolvido_motivo = trim(p_motivo), devolvido_por = auth.uid(), devolvido_em = now() where id = p_rec;
    perform public.pc_evento(r.pedido_id, 'devolvido_financeiro', 'NF ' || r.nf_numero || ' devolvida pelo financeiro: ' || trim(p_motivo), jsonb_build_object('recebimento_id', p_rec));
    -- recado para quem deu a entrada e para o comprador (sem repetir e sem mandar para si mesmo)
    select * into p from public.pedidos_compra where id = r.pedido_id;
    select coalesce(nullif(nome_fantasia, ''), nome) into v_forn from public.fornecedores where id = p.fornecedor_id;
    for v_para in select distinct u from unnest(array[r.criado_por, coalesce(p.comprador_id, p.criado_por)]) u
                   where u is not null and u is distinct from auth.uid() loop
      insert into public.recados (de_id, para_id, texto, link, prazo)
      values (auth.uid(), v_para, 'NF DEVOLVIDA PELO FINANCEIRO · ' || p.numero || ' · ' || coalesce(v_forn, '') || ' · '
                || case when r.nf_numero = 'SEM NF' then 'entrada SEM NF' else 'NF ' || r.nf_numero end || ' · motivo: ' || trim(p_motivo)
                || '. Em Estoque › Recebimento › Devolvidas, informe a NF (SEFAZ, XML ou PDF) ou acerte e reenvie.',
              v_link, (now() at time zone 'America/Sao_Paulo')::date + 1);
    end loop;
  elsif p_acao = 'reenviar' then
    if not ((select public.pode('compras', 'alterar')) or (select public.pode('estoque', 'alterar')) or (select public.pode('almoxarifado', 'criar'))) then
      raise exception 'Sem permissão'; end if;
    if r.situacao_financeiro <> 'devolvido' then raise exception 'Só NF devolvida pode ser reenviada'; end if;
    update public.pedidos_compra_recebimentos set situacao_financeiro = 'aguardando',
      observacao = concat_ws(' · ', observacao, 'Devolvida: ' || devolvido_motivo, nullif('Resposta: ' || coalesce(trim(p_motivo), ''), 'Resposta: '))
     where id = p_rec;
    perform public.pc_evento(r.pedido_id, 'reenviado_financeiro', 'NF ' || r.nf_numero || ' reenviada ao financeiro' || coalesce(': ' || nullif(trim(p_motivo), ''), ''), jsonb_build_object('recebimento_id', p_rec));
    update public.recados set feito_em = now() where feito_em is null and link = v_link;
  else raise exception 'Ação desconhecida'; end if;
  perform public.pc_projetar_recebimento(p_rec);
end $$;
revoke execute on function public.pc_recebimento_acao(bigint, text, text) from public, anon;
grant execute on function public.pc_recebimento_acao(bigint, text, text) to authenticated;

-- ---------- 2. Informar a NF numa entrada que já deu estoque ----------
-- Uma das três formas: p_nfe (NF da SEFAZ) · p_xml (XML anexado) · p_numero + p_anexo (PDF/foto, opcionalmente com a chave)
-- p_anexo = {"caminho": "pedidos/<id>/nf-...", "nome": "...", "mime": "...", "tamanho": 123, "chave": "44 dígitos (opcional)"}
create or replace function public.pc_recebimento_informar_nf(p_rec bigint, p_nfe bigint default null, p_xml text default null,
  p_numero text default null, p_serie text default null, p_emissao date default null, p_anexo jsonb default null, p_resposta text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare r public.pedidos_compra_recebimentos; p public.pedidos_compra; n public.nfe_entrada;
        ns text[] := array[array['n', 'http://www.portalfiscal.inf.br/nfe']]; x xml; v_dest text; v_emp int;
        v_nfe bigint := p_nfe; v_num text; v_serie text; v_chave text; v_emissao date; v_obs text; v_ant text;
        v_chave_pdf text := regexp_replace(coalesce(p_anexo->>'chave', ''), '\D', '', 'g');
begin
  if not ((select public.pode('almoxarifado', 'criar')) or (select public.pode('estoque', 'alterar')) or (select public.pode('compras', 'alterar'))
          or (select public.pode('pagar', 'criar'))) then raise exception 'Sem permissão'; end if;
  select * into r from public.pedidos_compra_recebimentos where id = p_rec for update;
  if r.id is null then raise exception 'Entrada não encontrada'; end if;
  if r.situacao_financeiro = 'lancado' then raise exception 'Esta entrada já foi lançada no contas a pagar: a NF não pode mais ser trocada aqui'; end if;
  if not (r.situacao_financeiro = 'devolvido' or r.nf_numero = 'SEM NF') then
    raise exception 'Só entrada devolvida pelo financeiro ou "SEM NF" recebe a NF por aqui'; end if;
  select * into p from public.pedidos_compra where id = r.pedido_id;
  v_ant := r.nf_numero;

  -- XML anexado: registra a NF (como na tela Recebimento) e segue como NF da SEFAZ
  if v_nfe is null and coalesce(trim(p_xml), '') <> '' then
    begin x := xmlparse(document regexp_replace(p_xml, '^\s*<\?xml[^>]*\?>', ''));
    exception when others then raise exception 'Arquivo não é um XML válido'; end;
    if not xpath_exists('//n:infNFe', x, ns) then raise exception 'Arquivo não é um XML de NF-e'; end if;
    v_dest := regexp_replace(coalesce((xpath('//n:dest/n:CNPJ/text()', x, ns))[1]::text, ''), '\D', '', 'g');
    select id into v_emp from public.empresas where regexp_replace(coalesce(cnpj, ''), '\D', '', 'g') = v_dest and v_dest <> '';
    if v_emp is null then raise exception 'O destinatário desta NF não é um CNPJ da NOX (peça ao fornecedor para corrigir)'; end if;
    v_nfe := public.nfe_registrar(v_emp, p_xml, null, 'xml');
    if v_nfe is null then select id into v_nfe from public.nfe_entrada where chave = substr((xpath('//n:infNFe/@Id', x, ns))[1]::text, 4); end if;
  end if;
  -- PDF com a chave que já chegou da SEFAZ: usa a NF de lá
  if v_nfe is null and length(v_chave_pdf) = 44 then select id into v_nfe from public.nfe_entrada where chave = v_chave_pdf; end if;

  if v_nfe is not null then
    select * into n from public.nfe_entrada where id = v_nfe for update;
    if n.id is null then raise exception 'NF não encontrada'; end if;
    if n.situacao_sefaz <> 'autorizada' then raise exception 'A NF % está % na SEFAZ: não pode ser usada', n.numero, n.situacao_sefaz; end if;
    if n.empresa_id <> p.empresa_id then raise exception 'A NF % foi emitida para o outro CNPJ da NOX; o pedido % é da outra empresa', n.numero, p.numero; end if;
    if not public.pc_nf_combina(p.id, n.id) then raise exception 'A NF % é de % e o pedido % é de outro fornecedor', n.numero, n.emitente_nome, p.numero; end if;
    if n.pedido_compra_id is not null and n.pedido_compra_id <> p.id then raise exception 'A NF % já está ligada a outro pedido', n.numero; end if;
    if exists (select 1 from public.pedidos_compra_recebimentos o where o.nf_chave = n.chave and o.id <> p_rec) then
      raise exception 'A NF % já foi usada em outra entrada', n.numero; end if;
    update public.nfe_entrada set pedido_compra_id = p.id,
        fornecedor_id = coalesce(fornecedor_id, case when not public.pc_eh_ml(p.id) then p.fornecedor_id end),
        situacao = case when situacao in ('nova', 'conferida') then 'lancada' else situacao end,
        conferida_por = coalesce(conferida_por, auth.uid()), conferida_em = coalesce(conferida_em, now())
     where id = n.id;
    v_num := n.numero; v_serie := n.serie; v_chave := n.chave; v_emissao := (n.data_emissao at time zone 'America/Sao_Paulo')::date;
    v_obs := case when abs(n.valor_total - r.valor_nf) > 0.01
                  then 'NF ' || n.numero || ' de R$ ' || replace(to_char(n.valor_total, 'FM999999990.00'), '.', ',') || ' (entrada de R$ ' || replace(to_char(r.valor_nf, 'FM999999990.00'), '.', ',') || ')' end;
  else
    v_num := upper(trim(coalesce(p_numero, '')));
    if v_num = '' or v_num = 'SEM NF' then raise exception 'Escolha a NF, anexe o XML ou informe o número da NF'; end if;
    if coalesce(p_anexo->>'caminho', '') not like 'pedidos/' || p.id || '/nf-%' then raise exception 'Anexe o PDF ou a foto da NF'; end if;
    v_serie := nullif(trim(coalesce(p_serie, '')), ''); v_chave := null;
    v_emissao := coalesce(p_emissao, case when r.nf_numero = 'SEM NF' then null else r.nf_data_emissao end, r.data_recebimento);
    v_obs := 'NF SEM XML (PDF ANEXADO NO PEDIDO)';
  end if;

  if p_anexo is not null and coalesce(p_anexo->>'caminho', '') like 'pedidos/' || p.id || '/nf-%' then
    insert into public.pedidos_compra_anexos (pedido_id, tipo, nome, caminho, mime, tamanho, criado_por)
    values (p.id, 'nota_fiscal', coalesce(nullif(p_anexo->>'nome', ''), 'NF ' || v_num), p_anexo->>'caminho', p_anexo->>'mime',
            nullif(p_anexo->>'tamanho', '')::bigint, auth.uid());
  end if;

  update public.pedidos_compra_recebimentos set nf_numero = v_num, nf_serie = v_serie, nf_chave = v_chave, nf_data_emissao = v_emissao,
      parcelas = public.pc_parcelas_sugeridas(p.id, r.valor_nf, v_emissao, v_chave),
      situacao_financeiro = 'aguardando',
      observacao = concat_ws(' · ', observacao, case when r.situacao_financeiro = 'devolvido' then 'Devolvida: ' || r.devolvido_motivo end,
                             'NF informada depois da entrada (antes: ' || v_ant || ')', v_obs, nullif('Resposta: ' || coalesce(trim(p_resposta), ''), 'Resposta: '))
   where id = p_rec;
  update public.almox_chegadas set nfe_id = coalesce(v_nfe, nfe_id), nf_numero = v_num where recebimento_id = p_rec;
  update public.recados set feito_em = now() where feito_em is null and link = 'pages/estoque/recebimento.html?devolvida=' || p_rec;
  perform public.pc_evento(p.id, 'nf_informada', 'NF ' || v_num || ' informada na entrada (antes: ' || v_ant || ')'
    || case when v_nfe is null then ' · PDF, sem XML' else '' end || ' · estoque não muda · voltou para o financeiro lançar'
    || coalesce(' · ' || nullif(trim(p_resposta), ''), ''), jsonb_build_object('recebimento_id', p_rec, 'nfe_id', v_nfe));
  perform public.pc_projetar_recebimento(p_rec);
  return p_rec;
end $$;
revoke execute on function public.pc_recebimento_informar_nf(bigint, bigint, text, text, text, date, jsonb, text) from public, anon;
grant execute on function public.pc_recebimento_informar_nf(bigint, bigint, text, text, text, date, jsonb, text) to authenticated;

-- ---------- 3. Lista das devolvidas (tela Recebimento e Dashboard) ----------
-- Quem não vê preço (almoxarifado) recebe sem valor.
create or replace function public.almox_devolvidas()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'devolvido_em'), '[]') from (
    select jsonb_build_object('id', r.id, 'pedido_id', p.id, 'pedido', p.numero, 'empresa_id', p.empresa_id,
      'fornecedor', coalesce(nullif(f.nome_fantasia, ''), f.nome), 'nf', r.nf_numero, 'data_recebimento', r.data_recebimento,
      'motivo', r.devolvido_motivo, 'devolvido_em', r.devolvido_em, 'devolvido_por', ud.nome, 'entrada_por', ue.nome,
      'valor', case when (select public.pode('pagar')) or (select public.pode('compras', 'alterar')) then r.valor_nf end,
      'candidatas', jsonb_array_length(public.almox_nf_candidatas(p.id))) x
      from public.pedidos_compra_recebimentos r join public.pedidos_compra p on p.id = r.pedido_id
      left join public.fornecedores f on f.id = p.fornecedor_id
      left join public.usuarios ud on ud.id = r.devolvido_por left join public.usuarios ue on ue.id = r.criado_por
     where r.situacao_financeiro = 'devolvido'
  ) z where (select public.pode('almoxarifado')) or (select public.pode('estoque')) or (select public.pode('compras')) or (select public.pode('pagar'));
$$;
revoke execute on function public.almox_devolvidas() from public, anon;
grant execute on function public.almox_devolvidas() to authenticated;

-- Conferência (resultado esperado):
--   select public.almox_devolvidas();   -- deve listar o PC-00049 (Nosso Turbo) com o motivo "LANÇAR COM A NF"
