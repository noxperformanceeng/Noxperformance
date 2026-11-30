-- =====================================================================
-- 207 · Pós-venda: variação do produto, devolução que chegou depois da reclamação encerrada e "Preciso de ajuda"
--  · Reclamações e Devoluções mostram a variação vendida (ex.: cor, motor), além do produto.
--  · Devolução de reclamação já encerrada no ML (ex.: o ML decidiu, o produto passou pela triagem e voltou para a
--    NOX) passa a aparecer em Devoluções com a etapa real (chegou → conferir), e a reclamação mostra o que o ML
--    ainda deixa a NOX fazer (confirmar que chegou bem, "Preciso de ajuda", pedir mediação).
--  · "Preciso de ajuda" (produto devolvido chegou com problema): o pós-venda escolhe o motivo do ML, descreve e
--    anexa fotos; vai para autorização (como os reembolsos) e, autorizado, o sistema envia ao ML com as fotos.
--  · Fotos do pós-venda ficam num arquivo próprio (pos-venda), visível só para quem usa Reclamações/Devoluções.
--  · Colunas e funções novas; nada existente é apagado.
-- =====================================================================

alter table public.reclamacoes add column if not exists variacao text;
alter table public.reclamacoes add column if not exists motivos_falha jsonb;          -- motivos do ML para "Preciso de ajuda"
alter table public.reclamacoes add column if not exists motivos_em timestamptz;
alter table public.devolucoes add column if not exists variacao text;

alter table public.pos_venda_autorizacoes add column if not exists motivo_ml text;     -- motivo do ML escolhido (ex.: SRF2)
alter table public.pos_venda_autorizacoes add column if not exists motivo_ml_nome text;
alter table public.pos_venda_autorizacoes add column if not exists mensagem text;      -- o que vai escrito para o ML
alter table public.pos_venda_autorizacoes add column if not exists fotos text[];       -- caminhos no arquivo pos-venda
-- a lista de ações aceitas ganha "ml_produto_problema" (troca só a regra da coluna; nenhum dado é apagado)
alter table public.pos_venda_autorizacoes drop constraint if exists pos_venda_autorizacoes_acao_check;
alter table public.pos_venda_autorizacoes add constraint pos_venda_autorizacoes_acao_check check (acao in
  ('ml_reembolso', 'ml_autorizar_devolucao', 'ml_produto_ok', 'ml_produto_problema', 'ml_mediacao',
   'shp_aceitar', 'shp_parcial', 'shp_aceitar_oferta', 'decisao_livre')) not valid;

create or replace function public.pos_venda_acao_nome(p_acao text, p_pct numeric default null)
returns text language sql immutable set search_path = public as $$
  select case p_acao
    when 'ml_reembolso' then 'Devolver o dinheiro ao comprador (total)'
    when 'ml_autorizar_devolucao' then 'Autorizar a devolução (comprador recebe a etiqueta)'
    when 'ml_produto_ok' then 'Confirmar ao ML que o produto devolvido chegou bem'
    when 'ml_produto_problema' then 'Preciso de ajuda: produto devolvido chegou com problema'
    when 'ml_mediacao' then 'Pedir a mediação do Mercado Livre'
    when 'shp_aceitar' then 'Aceitar o pedido de devolução/reembolso na Shopee'
    when 'shp_parcial' then 'Oferecer reembolso parcial de ' || rtrim(to_char(p_pct, 'FM990.##'), '.') || '%'
    when 'shp_aceitar_oferta' then 'Aceitar a proposta do comprador na Shopee'
    when 'decisao_livre' then 'Outra decisão (feita no marketplace)'
    else p_acao end;
$$;

-- pedido em reclamação já encerrada: vale enquanto o ML ainda oferece a ação (revisão da devolução, mediação…)
do $$
declare def text;
  velho text := '  if not r.aberta then raise exception ''Esta reclamação já foi encerrada no marketplace''; end if;';
  novo text := '  if not r.aberta and p_acao not in (''ml_produto_ok'', ''ml_mediacao'', ''ml_reembolso'') then raise exception ''Esta reclamação já foi encerrada no marketplace''; end if;';
begin
  def := pg_get_functiondef('public.pos_venda_pedir(text,text,text,numeric)'::regprocedure);
  if position(novo in def) > 0 then return; end if;
  if position(velho in def) = 0 then raise exception '207: trecho não encontrado em pos_venda_pedir'; end if;
  execute replace(def, velho, novo);
end $$;

-- ---------- "Preciso de ajuda": produto devolvido chegou com problema (vai para autorização) ----------
create or replace function public.pos_venda_pedir_ajuda(p_rec text, p_motivo text, p_mensagem text, p_fotos text[] default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare r public.reclamacoes; v_id bigint; v_auto boolean := (select public.eh_admin()); v_nome text;
begin
  if not (select public.pode('reclamacoes', 'alterar')) and not (select public.pode_acao('pos_venda.autorizar')) then raise exception 'Sem permissão'; end if;
  p_mensagem := nullif(btrim(coalesce(p_mensagem, '')), '');
  if p_mensagem is null then raise exception 'Descreva o problema do produto que voltou'; end if;
  if nullif(btrim(coalesce(p_motivo, '')), '') is null then raise exception 'Escolha o motivo'; end if;
  select * into r from public.reclamacoes where id = p_rec for update;
  if not found then raise exception 'Reclamação não encontrada'; end if;
  if r.plataforma <> 'ml' then raise exception '"Preciso de ajuda" pelo sistema é só para o Mercado Livre'; end if;
  if not coalesce(r.acoes, '{}') && array['return_review_fail', 'return_review_unified_fail'] then
    raise exception 'O Mercado Livre não oferece mais "Preciso de ajuda" nesta devolução (clique em Atualizar para conferir)'; end if;
  if exists (select 1 from public.pos_venda_autorizacoes where reclamacao_id = p_rec and acao = 'ml_produto_problema' and situacao in ('pendente', 'aprovado', 'executando')) then
    raise exception 'Já existe um "Preciso de ajuda" em andamento nesta reclamação'; end if;
  if exists (select 1 from unnest(coalesce(p_fotos, '{}')) f where f not like p_rec || '/%') then raise exception 'Foto fora da pasta desta reclamação'; end if;
  select x->>'nome' into v_nome from jsonb_array_elements(coalesce(r.motivos_falha, '[]')) x where x->>'id' = p_motivo;
  insert into public.pos_venda_autorizacoes (reclamacao_id, acao, justificativa, mensagem, motivo_ml, motivo_ml_nome, fotos, situacao,
         pedido_por, pedido_por_nome, decidido_por, decidido_por_nome, decidido_em)
  values (p_rec, 'ml_produto_problema', upper(coalesce(v_nome, p_motivo)) || ': ' || p_mensagem, p_mensagem, p_motivo, v_nome, p_fotos,
          case when v_auto then 'aprovado' else 'pendente' end, auth.uid(), public.pos_venda_eu(),
          case when v_auto then auth.uid() end, case when v_auto then public.pos_venda_eu() end, case when v_auto then now() end)
  returning id into v_id;
  perform public.pos_venda_anotar(p_rec, null, case when v_auto then 'Ação feita direto (administrador): ' else 'Pediu autorização: ' end
          || 'Preciso de ajuda — ' || coalesce(v_nome, p_motivo) || ' — ' || p_mensagem || coalesce(' (' || cardinality(p_fotos) || ' foto(s))', ''));
  update public.reclamacoes set atualizado_em = now(), andamento = case when andamento in ('nova', 'resolvida') then 'em_andamento' else andamento end where id = p_rec;
  if v_auto then perform public.integracao_disparar('pos-venda', jsonb_build_object('acao', 'executar', 'id', v_id)); end if;
  return v_id;
end $$;
revoke execute on function public.pos_venda_pedir_ajuda(text, text, text, text[]) from public, anon;
grant execute on function public.pos_venda_pedir_ajuda(text, text, text, text[]) to authenticated;

-- motivos do ML para "Preciso de ajuda" (busca no ML e grava na reclamação; a tela se atualiza sozinha)
create or replace function public.reclamacao_motivos(p_id text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (select public.pode('reclamacoes', 'alterar')) then raise exception 'Sem permissão'; end if;
  if not exists (select 1 from public.reclamacoes where id = p_id and plataforma = 'ml') then raise exception 'Reclamação do Mercado Livre não encontrada'; end if;
  perform public.integracao_disparar('pos-venda', jsonb_build_object('acao', 'motivos', 'id', p_id));
end $$;
revoke execute on function public.reclamacao_motivos(text) from public, anon;
grant execute on function public.reclamacao_motivos(text) to authenticated;

-- ---------- Arquivo das fotos do pós-venda ----------
insert into storage.buckets (id, name, public, file_size_limit) values ('pos-venda', 'pos-venda', false, 10485760)
on conflict (id) do nothing;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'pos-venda gravar') then
    create policy "pos-venda gravar" on storage.objects for insert to authenticated
      with check (bucket_id = 'pos-venda' and ((select public.pode('reclamacoes', 'alterar')) or (select public.pode('devolucoes', 'alterar'))));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'pos-venda ler') then
    create policy "pos-venda ler" on storage.objects for select to authenticated
      using (bucket_id = 'pos-venda' and ((select public.pode('reclamacoes')) or (select public.pode('devolucoes')) or (select public.pode_acao('pos_venda.autorizar'))));
  end if;
end $$;
