-- =====================================================================
-- 206 · Pós-venda: pedido de autorização para reembolso e decisões das reclamações
--  · Na tela Reclamações, o pós-venda escolhe a ação e escreve o porquê: devolver o dinheiro, autorizar a
--    devolução, confirmar que o produto devolvido chegou bem, pedir mediação (ML); aceitar o pedido, oferecer
--    reembolso parcial em %, aceitar a proposta do comprador (Shopee); ou outra decisão (troca, enviar peça…).
--  · O pedido vai para a Central de aprovações de quem tem a ação "Autorizar reembolsos e decisões do pós-venda"
--    (os administradores e quem for liberado na tela Usuários). Aprovado, o sistema faz
--    a ação sozinho no Mercado Livre / Shopee; recusado, volta com o motivo. "Outra decisão" só fica registrada:
--    a equipe faz no marketplace.
--  · Pedido feito por administrador já sai aprovado (como nas compras); os demais sempre passam por outra pessoa.
--  · Tudo fica no histórico da reclamação: quem pediu, quem decidiu, quando e o resultado (ou o erro do marketplace).
--  · A Central de aprovações mostra o valor da venda para quem decide; a tela Reclamações continua sem valores.
--  · Comercial / Atendimento passa a ver a tela Reclamações (só ver), para abrir o pedido a partir da Central.
--  · Tabela nova; as funções da Central de aprovações ganham o tipo "pos_venda". Para desfazer: tirar a ação dos
--    usuários (nada é executado sem aprovação).
-- =====================================================================

create table if not exists public.pos_venda_autorizacoes (
  id                 bigserial primary key,
  reclamacao_id      text not null references public.reclamacoes(id),
  acao               text not null check (acao in ('ml_reembolso', 'ml_autorizar_devolucao', 'ml_produto_ok', 'ml_mediacao',
                                                    'shp_aceitar', 'shp_parcial', 'shp_aceitar_oferta', 'decisao_livre')),
  percentual         numeric(5,2) check (percentual is null or (percentual > 0 and percentual < 100)),
  justificativa      text not null,
  situacao           text not null default 'pendente'
                     check (situacao in ('pendente', 'aprovado', 'executando', 'executado', 'recusado', 'erro', 'cancelado')),
  pedido_por         uuid references public.usuarios(id),
  pedido_por_nome    text,
  pedido_em          timestamptz not null default now(),
  decidido_por       uuid references public.usuarios(id),
  decidido_por_nome  text,
  decidido_em        timestamptz,
  motivo_recusa      text,
  executado_em       timestamptz,
  resultado          text,                      -- o que o marketplace respondeu (ou o erro)
  atualizado_em      timestamptz not null default now()
);
create index if not exists pos_venda_autorizacoes_rec on public.pos_venda_autorizacoes (reclamacao_id, pedido_em desc);
create index if not exists pos_venda_autorizacoes_pend on public.pos_venda_autorizacoes (situacao) where situacao = 'pendente';
comment on table public.pos_venda_autorizacoes is 'Pós-venda: pedidos de autorização (reembolso, devolução, mediação…) e o resultado no marketplace';

alter table public.pos_venda_autorizacoes enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'pos_venda_autorizacoes' and policyname = 'ver pos_venda_autorizacoes') then
    create policy "ver pos_venda_autorizacoes" on public.pos_venda_autorizacoes for select to authenticated
      using ((select public.pode('reclamacoes')) or (select public.pode_acao('pos_venda.autorizar')));
  end if;
end $$;
revoke insert, update, delete on public.pos_venda_autorizacoes from anon, authenticated;

-- ---------- Ação de permissão e telas ----------
insert into public.acoes (id, modulo_id, nome, descricao, ordem) values
  ('pos_venda.autorizar', 'reclamacoes', 'Autorizar reembolsos e decisões do pós-venda',
   'Aprova ou recusa o que o pós-venda pede: devolver dinheiro, autorizar devolução, reembolso parcial, mediação e outras decisões.', 1)
on conflict (id) do nothing;
insert into public.permissoes (perfil_id, modulo_id, nivel) values ('comercial', 'reclamacoes', 'ver')
on conflict do nothing;

-- nomes das ações (histórico e Central de aprovações)
create or replace function public.pos_venda_acao_nome(p_acao text, p_pct numeric default null)
returns text language sql immutable set search_path = public as $$
  select case p_acao
    when 'ml_reembolso' then 'Devolver o dinheiro ao comprador (total)'
    when 'ml_autorizar_devolucao' then 'Autorizar a devolução (comprador recebe a etiqueta)'
    when 'ml_produto_ok' then 'Confirmar que o produto devolvido chegou bem'
    when 'ml_mediacao' then 'Pedir a mediação do Mercado Livre'
    when 'shp_aceitar' then 'Aceitar o pedido de devolução/reembolso na Shopee'
    when 'shp_parcial' then 'Oferecer reembolso parcial de ' || rtrim(to_char(p_pct, 'FM990.##'), '.') || '%'
    when 'shp_aceitar_oferta' then 'Aceitar a proposta do comprador na Shopee'
    when 'decisao_livre' then 'Outra decisão (feita no marketplace)'
    else p_acao end;
$$;

-- ---------- Pedir (ou fazer direto, para quem pode autorizar) ----------
create or replace function public.pos_venda_pedir(p_rec text, p_acao text, p_justificativa text, p_percentual numeric default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare r public.reclamacoes; v_id bigint; v_auto boolean := (select public.eh_admin()); a text[];
begin
  if not (select public.pode('reclamacoes', 'alterar')) and not (select public.pode_acao('pos_venda.autorizar')) then raise exception 'Sem permissão para pedir ações do pós-venda'; end if;
  p_justificativa := nullif(btrim(coalesce(p_justificativa, '')), '');
  if p_justificativa is null then raise exception 'Explique o porquê (o que aconteceu e o que foi combinado)'; end if;
  select * into r from public.reclamacoes where id = p_rec for update;   -- um pedido por vez na mesma reclamação
  if not found then raise exception 'Reclamação não encontrada'; end if;
  if not r.aberta then raise exception 'Esta reclamação já foi encerrada no marketplace'; end if;
  a := coalesce(r.acoes, '{}');
  if p_acao like 'ml\_%' and r.plataforma <> 'ml' or p_acao like 'shp\_%' and r.plataforma <> 'shopee' then raise exception 'Ação não é deste marketplace'; end if;
  if p_acao = 'ml_reembolso' and not 'refund' = any(a)
     or p_acao = 'ml_autorizar_devolucao' and not a && array['allow_return', 'allow_return_label']
     or p_acao = 'ml_produto_ok' and not a && array['return_review_ok', 'return_review_unified_ok']
     or p_acao = 'ml_mediacao' and not 'open_dispute' = any(a)
     or p_acao in ('shp_aceitar', 'shp_parcial') and coalesce(r.situacao_externa, '') not in ('REQUESTED', 'PROCESSING')
     or p_acao = 'shp_aceitar_oferta' and coalesce(r.etapa, '') = '' then
    raise exception 'O marketplace não permite "%" nesta reclamação agora (clique em Atualizar para conferir)', public.pos_venda_acao_nome(p_acao, p_percentual); end if;
  if p_acao = 'shp_parcial' and (p_percentual is null or p_percentual <= 0 or p_percentual >= 100) then raise exception 'Informe o percentual do reembolso (entre 1 e 99)'; end if;
  if p_acao <> 'shp_parcial' then p_percentual := null; end if;
  if exists (select 1 from public.pos_venda_autorizacoes where reclamacao_id = p_rec and acao = p_acao and situacao in ('pendente', 'aprovado', 'executando')) then
    raise exception 'Já existe um pedido igual em andamento nesta reclamação'; end if;
  insert into public.pos_venda_autorizacoes (reclamacao_id, acao, percentual, justificativa, situacao, pedido_por, pedido_por_nome,
         decidido_por, decidido_por_nome, decidido_em)
  values (p_rec, p_acao, p_percentual, upper(p_justificativa), case when v_auto then 'aprovado' else 'pendente' end, auth.uid(), public.pos_venda_eu(),
          case when v_auto then auth.uid() end, case when v_auto then public.pos_venda_eu() end, case when v_auto then now() end)
  returning id into v_id;
  perform public.pos_venda_anotar(p_rec, null, case when v_auto then 'Ação feita direto (administrador): ' else 'Pediu autorização: ' end
          || public.pos_venda_acao_nome(p_acao, p_percentual) || ' — ' || upper(p_justificativa));
  update public.reclamacoes set atualizado_em = now(), andamento = case when andamento = 'nova' then 'em_andamento' else andamento end,
    responsavel_id = coalesce(responsavel_id, auth.uid()), responsavel_nome = coalesce(responsavel_nome, public.pos_venda_eu())
   where id = p_rec;
  if v_auto then perform public.integracao_disparar('pos-venda', jsonb_build_object('acao', 'executar', 'id', v_id)); end if;
  return v_id;
end $$;
revoke execute on function public.pos_venda_pedir(text, text, text, numeric) from public, anon;
grant execute on function public.pos_venda_pedir(text, text, text, numeric) to authenticated;

-- ---------- Decidir (chamada pela Central de aprovações: aprovacao_decidir tipo 'pos_venda') ----------
create or replace function public.pos_venda_decidir(p_id bigint, p_aprovar boolean, p_motivo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v public.pos_venda_autorizacoes;
begin
  if not (select public.pode_acao('pos_venda.autorizar')) then raise exception 'Sem permissão para autorizar ações do pós-venda'; end if;
  select * into v from public.pos_venda_autorizacoes where id = p_id for update;
  if not found then raise exception 'Pedido de autorização % não encontrado', p_id; end if;
  if v.situacao <> 'pendente' then raise exception 'Este pedido já foi decidido'; end if;
  if v.pedido_por = auth.uid() and not (select public.eh_admin()) then raise exception 'Quem pediu não pode aprovar o próprio pedido'; end if;
  if not p_aprovar and nullif(btrim(coalesce(p_motivo, '')), '') is null then raise exception 'Informe o motivo da recusa'; end if;
  update public.pos_venda_autorizacoes set situacao = case when p_aprovar then 'aprovado' else 'recusado' end,
    decidido_por = auth.uid(), decidido_por_nome = public.pos_venda_eu(), decidido_em = now(),
    motivo_recusa = case when p_aprovar then null else upper(btrim(p_motivo)) end, atualizado_em = now()
   where id = p_id;
  perform public.pos_venda_anotar(v.reclamacao_id, null, case when p_aprovar then 'Autorizado: ' else 'Recusado: ' end
          || public.pos_venda_acao_nome(v.acao, v.percentual) || case when p_aprovar then '' else ' — motivo: ' || upper(btrim(p_motivo)) end);
  if p_aprovar then perform public.integracao_disparar('pos-venda', jsonb_build_object('acao', 'executar', 'id', p_id)); end if;
end $$;
revoke execute on function public.pos_venda_decidir(bigint, boolean, text) from public, anon, authenticated;

-- ---------- Cancelar um pedido ainda pendente (quem pediu ou quem autoriza) ----------
create or replace function public.pos_venda_cancelar(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare v public.pos_venda_autorizacoes;
begin
  select * into v from public.pos_venda_autorizacoes where id = p_id for update;
  if not found then raise exception 'Pedido não encontrado'; end if;
  if not (v.pedido_por = auth.uid() or (select public.pode_acao('pos_venda.autorizar'))) then raise exception 'Só quem pediu ou quem autoriza pode cancelar'; end if;
  if v.situacao not in ('pendente', 'erro') then raise exception 'Só dá para cancelar pedido pendente ou com erro'; end if;
  update public.pos_venda_autorizacoes set situacao = 'cancelado', atualizado_em = now() where id = p_id;
  perform public.pos_venda_anotar(v.reclamacao_id, null, 'Pedido cancelado: ' || public.pos_venda_acao_nome(v.acao, v.percentual));
end $$;
revoke execute on function public.pos_venda_cancelar(bigint) from public, anon;
grant execute on function public.pos_venda_cancelar(bigint) to authenticated;

-- ---------- Central de aprovações: novo tipo "pos_venda" ----------
do $$
declare def text; ancora text := '    else raise exception ''Tipo de aprovação desconhecido: %'', p_tipo; end if;';
begin
  def := pg_get_functiondef('public.aprovacao_decidir(text,bigint[],boolean,text)'::regprocedure);
  if position('pos_venda_decidir' in def) > 0 then return; end if;
  if position(ancora in def) = 0 then raise exception '206: trecho não encontrado em aprovacao_decidir'; end if;
  begin
    def := replace(def, ancora, $novo$    elsif p_tipo = 'pos_venda' then
      perform public.pos_venda_decidir(v_id, p_aprovar, v_mot);
      select coalesce(r.cliente_nome, 'comprador') || ' · ' || public.pos_venda_acao_nome(a.acao, a.percentual), pv.valor_total, a.pedido_por into v_txt, v_val, v_cri
        from public.pos_venda_autorizacoes a join public.reclamacoes r on r.id = a.reclamacao_id
        left join public.pedidos_venda pv on pv.id = r.pedido_venda_id where a.id = v_id;
$novo$ || ancora);
    execute def;
  end;
end $$;

do $$
declare def text; ancora text := E'  return v;\nend';
begin
  def := pg_get_functiondef('public.minhas_aprovacoes()'::regprocedure);
  if position('pos_venda_autorizacoes' in def) > 0 then return; end if;
  if position(ancora in def) = 0 then raise exception '206: trecho não encontrado em minhas_aprovacoes'; end if;
  begin
    def := replace(def, ancora, $novo$  if (select public.pode_acao('pos_venda.autorizar')) then
    select coalesce(jsonb_agg(jsonb_build_object('id', a.id,
             'texto', case r.plataforma when 'ml' then 'ML ' else 'Shopee ' end || r.numero || ' · ' || coalesce(r.cliente_nome, 'comprador') || ' · '
                      || coalesce(left(r.produto, 60), '') || ' · ' || public.pos_venda_acao_nome(a.acao, a.percentual)
                      || ' · motivo do comprador: ' || coalesce(r.motivo, '—') || ' · ' || a.justificativa,
             'valor', pv.valor_total, 'data', a.pedido_em, 'quem', a.pedido_por_nome,
             'link', 'pages/comercial/reclamacoes.html?id=' || r.id) order by a.pedido_em), '[]') into v_itens
      from public.pos_venda_autorizacoes a join public.reclamacoes r on r.id = a.reclamacao_id
      left join public.pedidos_venda pv on pv.id = r.pedido_venda_id
     where a.situacao = 'pendente' and (a.pedido_por is distinct from v_eu or v_admin);
    v := v || jsonb_build_object('tipo', 'pos_venda', 'area', 'Pós-venda', 'titulo', 'Pós-venda: reembolsos e decisões das reclamações (valor da venda)', 'itens', v_itens, 'aprovar_aqui', true);
  end if;
$novo$ || ancora);
    execute def;
  end;
end $$;

-- motivo da Shopee que vinha em inglês
update public.reclamacoes set motivo = 'Não serviu' where motivo in ('ITEM_NOT_FIT', 'NOT_FIT');
update public.devolucoes set motivo = 'Não serviu' where motivo in ('ITEM_NOT_FIT', 'NOT_FIT');

select public.ligar_auditoria('pos_venda_autorizacoes');
select public.ligar_tempo_real('pos_venda_autorizacoes');
