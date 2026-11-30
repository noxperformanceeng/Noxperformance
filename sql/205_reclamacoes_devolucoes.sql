-- =====================================================================
-- 205 · Pós-venda: telas de Reclamações (Mercado Livre e Shopee) e Devoluções
--  · Reclamações: as reclamações das duas contas do ML (mediações, devoluções pedidas e casos do Full) e os
--    pedidos de devolução/reembolso da Shopee chegam sozinhos a cada 5 minutos, com pedido, produto, motivo,
--    PRAZO da NOX (o que o ML exige e até quando) e a conversa com o comprador / mediador do ML.
--  · A equipe responde pela tela (vai direto para a reclamação no ML), marca o andamento (nova, em andamento,
--    aguardando comprador, aguardando o ML, resolvida) e escreve anotações. Tudo fica no histórico, com nome e hora.
--  · Devoluções: cada produto que volta (devolução do ML ou da Shopee, ou registrada à mão para distribuidor e
--    venda direta) com rastreio e situação do envio de volta; a equipe marca "chegou", confere (bom para revenda,
--    com defeito, incompleto…) e diz o destino do produto (estoque, quarentena, conserto, descarte).
--    O estoque ainda NÃO é movimentado por aqui (fica para quando o inventário estiver feito).
--  · Ninguém vê valores nestas telas (regra do SQL 191/192): valor de reembolso não é gravado.
--  · Quem usa: perfil Pós-venda (Italo) inclui e altera; administradores. Devoluções: as permissões que já
--    existiam (Comercial, Expedição e Financeiro) continuam.
--  · Cartões novos no Dashboard / contador do menu: reclamações esperando a NOX, devoluções que chegaram para
--    conferir e mensagens pós-venda do ML esperando resposta.
--  · Os dados das reclamações vêm do ML/Shopee e são atualizados a cada 5 min: como as mensagens (SQL 187), ficam
--    fora da auditoria; o que a equipe faz fica em pos_venda_historico. Devoluções têm auditoria.
--  · Tabelas novas; nada existente muda (só ganha cartões no Dashboard). Para desfazer: pausar o agendamento
--    'nox-pos-venda' e voltar os itens do menu para "em breve".
-- =====================================================================

-- ---------- Reclamações ----------
create table if not exists public.reclamacoes (
  id                 text primary key,                 -- 'ML-<nº da reclamação>' ou 'SHP-<nº da devolução Shopee>'
  plataforma         text not null check (plataforma in ('ml', 'shopee')),
  canal_id           bigint not null references public.canais_venda(id),
  numero             text not null,                    -- nº da reclamação no ML / return_sn na Shopee
  tipo               text,                             -- ML: mediations, returns, fulfillment… · Shopee: devolucao, reembolso
  etapa              text,                             -- ML: claim (com o comprador), dispute (mediação do ML), recontact
  situacao_externa   text,                             -- ML: opened/closed · Shopee: REQUESTED, ACCEPTED, JUDGING…
  aberta             boolean not null default true,
  motivo_codigo      text,
  motivo             text,                             -- motivo do comprador (texto do ML/Shopee)
  detalhe_comprador  text,                             -- o que o comprador escreveu ao abrir (Shopee)
  pedido_numero      text,
  pedido_venda_id    bigint references public.pedidos_venda(id),
  cliente_nome       text,
  produto            text,
  sku                text,
  quantidade         numeric,
  prazo              timestamptz,                      -- até quando a NOX precisa agir
  acoes              text[],                           -- ações que o ML/Shopee espera da NOX
  precisa_acao       boolean not null default false,   -- há ação obrigatória da NOX
  destinatarios      text[],                           -- com quem a NOX pode falar: complainant (comprador), mediator (ML)
  tem_devolucao      boolean not null default false,
  resolucao          text,                             -- como terminou (ML: motivo da resolução)
  beneficiado        text,                             -- a favor de quem terminou
  ultima_msg_em      timestamptz,
  ultima_msg_de      text,
  msgs_lidas_em      timestamptz,                      -- quando a conversa foi lida do ML pela última vez
  aberta_em          timestamptz,
  encerrada_em       timestamptz,
  atualizado_ext_em  timestamptz,                      -- última alteração no ML/Shopee
  -- acompanhamento da NOX
  andamento          text not null default 'nova'
                     check (andamento in ('nova', 'em_andamento', 'aguardando_comprador', 'aguardando_ml', 'resolvida')),
  responsavel_id     uuid references public.usuarios(id),
  responsavel_nome   text,
  resposta_pendente  text,
  resposta_para      text,
  respondida_por     uuid references public.usuarios(id),
  enviando_em        timestamptz,
  resposta_erro      text,
  atualizado_em      timestamptz not null default now()
);
create index if not exists reclamacoes_abertas on public.reclamacoes (aberta, prazo);
create index if not exists reclamacoes_pedido on public.reclamacoes (pedido_numero);
comment on table public.reclamacoes is 'Pós-venda: reclamações do Mercado Livre e pedidos de devolução/reembolso da Shopee (vêm sozinhos a cada 5 min)';

create table if not exists public.reclamacao_mensagens (
  id               text primary key,                   -- hash da mensagem no ML
  reclamacao_id    text not null references public.reclamacoes(id),
  de               text,                               -- complainant (comprador), respondent (NOX), mediator (ML)
  para             text,
  texto            text,
  anexos           jsonb,
  enviada_em       timestamptz not null,
  lida_em          timestamptz,
  origem           text not null default 'ml' check (origem in ('ml', 'sistema')),
  enviada_por      uuid references public.usuarios(id),
  enviada_por_nome text
);
create index if not exists reclamacao_mensagens_rec on public.reclamacao_mensagens (reclamacao_id, enviada_em);

-- ---------- Devoluções ----------
create table if not exists public.devolucoes (
  id                  bigserial primary key,
  origem              text not null check (origem in ('ml', 'shopee', 'manual')),
  chave_externa       text unique,                     -- 'ML-<id da devolução>' / 'SHP-<return_sn>'
  reclamacao_id       text references public.reclamacoes(id),
  canal_id            bigint references public.canais_venda(id),
  pedido_numero       text,
  pedido_venda_id     bigint references public.pedidos_venda(id),
  cliente_nome        text,
  produto             text,
  sku                 text,
  produto_id          bigint references public.produtos(id),
  quantidade          numeric not null default 1,
  motivo              text,
  parcial             boolean not null default false,
  volta_para_nox      boolean not null default true,   -- false = vai para o depósito do ML (Full) ou é só reembolso
  situacao_externa    text,                            -- situação da devolução no ML/Shopee
  envio_situacao      text,                            -- situação do envio de volta
  rastreio            text,
  dinheiro            text,                            -- ML: retido / devolvido ao comprador / liberado para a NOX (sem valor)
  prazo_envio         timestamptz,                     -- até quando o comprador precisa postar
  etapa               text not null default 'aguardando_envio'
                      check (etapa in ('aguardando_envio', 'a_caminho', 'chegou', 'conferida', 'encerrada', 'cancelada')),
  chegou_em           timestamptz,
  recebida_por_nome   text,
  conferida_em        timestamptz,
  conferida_por_nome  text,
  resultado           text check (resultado in ('bom_revenda', 'defeito', 'incompleto', 'produto_errado', 'avariado_transporte', 'nao_chegou')),
  destino_produto     text check (destino_produto in ('estoque', 'quarentena', 'conserto', 'descarte', 'reenviar_cliente')),
  observacao          text,
  aberta_em           timestamptz not null default now(),
  atualizado_ext_em   timestamptz,
  criado_em timestamptz not null default now(), criado_por uuid references public.usuarios(id),
  atualizado_em timestamptz not null default now(), atualizado_por uuid references public.usuarios(id)
);
create index if not exists devolucoes_etapa on public.devolucoes (etapa);
create index if not exists devolucoes_rec on public.devolucoes (reclamacao_id);
comment on table public.devolucoes is 'Pós-venda: produtos voltando do comprador (ML, Shopee ou registrados à mão), chegada e conferência';
create or replace trigger carimbo before insert or update on public.devolucoes for each row execute function public.carimbo_cadastro();

-- ---------- Histórico do que a equipe fez (andamento, anotações, respostas, conferência) ----------
create table if not exists public.pos_venda_historico (
  id             bigserial primary key,
  reclamacao_id  text references public.reclamacoes(id),
  devolucao_id   bigint references public.devolucoes(id),
  texto          text not null,
  usuario_id     uuid references public.usuarios(id),
  usuario_nome   text,
  criado_em      timestamptz not null default now(),
  check (reclamacao_id is not null or devolucao_id is not null)
);
create index if not exists pos_venda_historico_rec on public.pos_venda_historico (reclamacao_id, criado_em);
create index if not exists pos_venda_historico_dev on public.pos_venda_historico (devolucao_id, criado_em);

-- ---------- Dados brutos do ML/Shopee (só o servidor lê: têm valores de reembolso) ----------
create table if not exists public.pos_venda_brutos (
  id           text primary key,                       -- 'ML-<claim>', 'MLDEV-<claim>', 'SHP-<return_sn>'
  dados        jsonb,
  buscado_em   timestamptz not null default now()
);

-- ---------- Segurança ----------
alter table public.reclamacoes enable row level security;
alter table public.reclamacao_mensagens enable row level security;
alter table public.devolucoes enable row level security;
alter table public.pos_venda_historico enable row level security;
alter table public.pos_venda_brutos enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reclamacoes' and policyname = 'ver reclamacoes') then
    create policy "ver reclamacoes" on public.reclamacoes for select to authenticated using ((select public.pode('reclamacoes')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reclamacao_mensagens' and policyname = 'ver reclamacao_mensagens') then
    create policy "ver reclamacao_mensagens" on public.reclamacao_mensagens for select to authenticated using ((select public.pode('reclamacoes')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'devolucoes' and policyname = 'ver devolucoes') then
    create policy "ver devolucoes" on public.devolucoes for select to authenticated using ((select public.pode('devolucoes')));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'pos_venda_historico' and policyname = 'ver pos_venda_historico') then
    create policy "ver pos_venda_historico" on public.pos_venda_historico for select to authenticated
      using ((reclamacao_id is not null and (select public.pode('reclamacoes'))) or (devolucao_id is not null and (select public.pode('devolucoes'))));
  end if;
end $$;
-- escrita só pelo servidor (sincronização) e pelas funções abaixo; os brutos nem leitura
revoke insert, update, delete on public.reclamacoes, public.reclamacao_mensagens, public.devolucoes, public.pos_venda_historico from anon, authenticated;
revoke all on public.pos_venda_brutos from anon, authenticated;

-- nome de quem está usando (os usuários não leem a tabela de usuários dos outros)
create or replace function public.pos_venda_eu()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select nome from public.usuarios where id = auth.uid()), 'Sistema');
$$;
revoke execute on function public.pos_venda_eu() from public, anon, authenticated;

create or replace function public.pos_venda_anotar(p_rec text, p_dev bigint, p_texto text)
returns void language sql security definer set search_path = public as $$
  insert into public.pos_venda_historico (reclamacao_id, devolucao_id, texto, usuario_id, usuario_nome)
  values (p_rec, p_dev, p_texto, auth.uid(), public.pos_venda_eu());
$$;
revoke execute on function public.pos_venda_anotar(text, bigint, text) from public, anon, authenticated;

-- ---------- Reclamação: andamento e anotação ----------
create or replace function public.reclamacao_andamento(p_id text, p_andamento text, p_nota text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v public.reclamacoes; nomes jsonb := '{"nova":"Nova","em_andamento":"Em andamento","aguardando_comprador":"Aguardando o comprador","aguardando_ml":"Aguardando o marketplace","resolvida":"Resolvida"}';
begin
  if not (select public.pode('reclamacoes', 'alterar')) then raise exception 'Sem permissão para alterar reclamações'; end if;
  select * into v from public.reclamacoes where id = p_id for update;
  if not found then raise exception 'Reclamação não encontrada'; end if;
  p_nota := nullif(btrim(coalesce(p_nota, '')), '');
  if p_andamento is not null and not nomes ? p_andamento then raise exception 'Andamento inválido'; end if;
  if p_andamento is null and p_nota is null then raise exception 'Escreva a anotação'; end if;
  if p_andamento is not null and p_andamento <> v.andamento then
    update public.reclamacoes set andamento = p_andamento, atualizado_em = now(),
      responsavel_id = coalesce(responsavel_id, auth.uid()), responsavel_nome = coalesce(responsavel_nome, public.pos_venda_eu())
     where id = p_id;
    perform public.pos_venda_anotar(p_id, null, 'Andamento: ' || (nomes->>v.andamento) || ' → ' || (nomes->>p_andamento));
  end if;
  if p_nota is not null then
    perform public.pos_venda_anotar(p_id, null, p_nota);
    update public.reclamacoes set atualizado_em = now(), andamento = case when andamento = 'nova' then 'em_andamento' else andamento end,
      responsavel_id = coalesce(responsavel_id, auth.uid()), responsavel_nome = coalesce(responsavel_nome, public.pos_venda_eu())
     where id = p_id;
  end if;
end $$;
revoke execute on function public.reclamacao_andamento(text, text, text) from public, anon;
grant execute on function public.reclamacao_andamento(text, text, text) to authenticated;

-- ---------- Reclamação: responder no ML (comprador ou mediador) ----------
create or replace function public.reclamacao_responder(p_id text, p_para text, p_texto text)
returns void language plpgsql security definer set search_path = public as $$
declare v public.reclamacoes;
begin
  if not (select public.pode('reclamacoes', 'alterar')) then raise exception 'Sem permissão para responder reclamações'; end if;
  p_texto := btrim(coalesce(p_texto, ''));
  if p_texto = '' then raise exception 'Escreva a mensagem'; end if;
  if length(p_texto) > 2000 then raise exception 'Mensagem muito longa (máximo 2.000 caracteres; tem %)', length(p_texto); end if;
  select * into v from public.reclamacoes where id = p_id for update;
  if not found then raise exception 'Reclamação não encontrada'; end if;
  if v.plataforma <> 'ml' then raise exception 'Reclamação da Shopee: responda pelo chat da Shopee ou pela Central do Vendedor'; end if;
  if not v.aberta then raise exception 'Esta reclamação já foi encerrada no Mercado Livre'; end if;
  if p_para is null or not (p_para = any(coalesce(v.destinatarios, '{}'))) then
    raise exception 'O Mercado Livre não deixa mandar mensagem para % nesta etapa', case p_para when 'mediator' then 'o mediador' else 'o comprador' end; end if;
  if v.enviando_em is not null and v.enviando_em > now() - interval '1 minute' and v.resposta_erro is null and v.resposta_pendente is not null then
    raise exception 'Já há uma mensagem desta reclamação sendo enviada'; end if;
  update public.reclamacoes set resposta_pendente = p_texto, resposta_para = p_para, respondida_por = auth.uid(), enviando_em = now(),
    resposta_erro = null, atualizado_em = now(),
    andamento = case when andamento = 'nova' then 'em_andamento' else andamento end,
    responsavel_id = coalesce(responsavel_id, auth.uid()), responsavel_nome = coalesce(responsavel_nome, public.pos_venda_eu())
   where id = p_id;
  perform public.integracao_disparar('pos-venda', jsonb_build_object('acao', 'enviar', 'id', p_id));
end $$;
revoke execute on function public.reclamacao_responder(text, text, text) from public, anon;
grant execute on function public.reclamacao_responder(text, text, text) to authenticated;

-- ---------- Atualizar agora (uma reclamação, com a conversa; ou tudo) ----------
create or replace function public.reclamacao_atualizar(p_id text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not (select public.pode('reclamacoes')) and not (select public.pode('devolucoes')) then raise exception 'Sem permissão'; end if;
  if p_id is null then perform public.integracao_disparar('pos-venda', '{"acao":"sync"}'::jsonb);
  else
    if not exists (select 1 from public.reclamacoes where id = p_id) then raise exception 'Reclamação não encontrada'; end if;
    perform public.integracao_disparar('pos-venda', jsonb_build_object('acao', 'uma', 'id', p_id));
  end if;
end $$;
revoke execute on function public.reclamacao_atualizar(text) from public, anon;
grant execute on function public.reclamacao_atualizar(text) to authenticated;

-- ---------- Devolução: registrar à mão (distribuidor / venda direta) ou atualizar a chegada e a conferência ----------
-- p_dados: pedido_numero, cliente_nome, produto, sku, quantidade, motivo, rastreio (só na manual);
--          etapa, resultado, destino_produto, observacao, nota (em qualquer uma)
create or replace function public.devolucao_salvar(p_id bigint, p_dados jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare v public.devolucoes; d jsonb := coalesce(p_dados, '{}'); novo text; muda text[] := '{}'; v_id bigint;
  etapas jsonb := '{"aguardando_envio":"Aguardando o envio","a_caminho":"A caminho","chegou":"Chegou","conferida":"Conferida","encerrada":"Encerrada","cancelada":"Cancelada"}';
  resultados jsonb := '{"bom_revenda":"Bom para revenda","defeito":"Com defeito","incompleto":"Incompleto","produto_errado":"Não é o produto enviado","avariado_transporte":"Avariado no transporte","nao_chegou":"Não chegou"}';
  destinos jsonb := '{"estoque":"Volta para o estoque","quarentena":"Quarentena","conserto":"Conserto","descarte":"Descarte","reenviar_cliente":"Reenviar ao cliente"}';
begin
  if p_id is null then
    if not (select public.pode('devolucoes', 'criar')) then raise exception 'Sem permissão para registrar devoluções'; end if;
    if nullif(btrim(coalesce(d->>'produto', '')), '') is null then raise exception 'Informe o produto'; end if;
    if nullif(btrim(coalesce(d->>'motivo', '')), '') is null then raise exception 'Informe o motivo da devolução'; end if;
    insert into public.devolucoes (origem, pedido_numero, pedido_venda_id, cliente_nome, produto, sku, quantidade, motivo, rastreio, etapa, observacao)
    values ('manual', nullif(btrim(upper(d->>'pedido_numero')), ''),
      (select id from public.pedidos_venda where numero_externo = nullif(btrim(d->>'pedido_numero'), '')
          or (upper(btrim(d->>'pedido_numero')) ~ '^(PV|ORC)-?\d+$' and id = nullif(left(regexp_replace(d->>'pedido_numero', '\D', '', 'g'), 18), '')::bigint) order by id desc limit 1),
      nullif(btrim(upper(d->>'cliente_nome')), ''), btrim(upper(d->>'produto')), nullif(btrim(upper(d->>'sku')), ''),
      greatest(coalesce(nullif(d->>'quantidade', '')::numeric, 1), 0.001), btrim(upper(d->>'motivo')), nullif(btrim(upper(d->>'rastreio')), ''),
      coalesce(nullif(d->>'etapa', ''), 'aguardando_envio'), nullif(btrim(d->>'observacao'), ''))
    returning id into v_id;
    update public.devolucoes set produto_id = (select p.id from public.produtos p where upper(p.codigo) = devolucoes.sku order by p.id limit 1) where id = v_id and sku is not null;
    perform public.pos_venda_anotar(null, v_id, 'Devolução registrada à mão');
    return v_id;
  end if;

  if not (select public.pode('devolucoes', 'alterar')) then raise exception 'Sem permissão para alterar devoluções'; end if;
  select * into v from public.devolucoes where id = p_id for update;
  if not found then raise exception 'Devolução não encontrada'; end if;
  novo := nullif(d->>'etapa', '');
  if novo is not null and not etapas ? novo then raise exception 'Etapa inválida'; end if;
  if d ? 'resultado' and nullif(d->>'resultado', '') is not null and not resultados ? (d->>'resultado') then raise exception 'Resultado inválido'; end if;
  if d ? 'destino_produto' and nullif(d->>'destino_produto', '') is not null and not destinos ? (d->>'destino_produto') then raise exception 'Destino inválido'; end if;
  if novo = 'conferida' and coalesce(nullif(d->>'resultado', ''), v.resultado) is null then raise exception 'Para conferir, diga como o produto chegou'; end if;
  if novo = 'conferida' and coalesce(nullif(d->>'destino_produto', ''), v.destino_produto) is null then raise exception 'Para conferir, diga para onde vai o produto'; end if;

  if novo is not null and novo <> v.etapa then
    muda := muda || ('Etapa: ' || (etapas->>v.etapa) || ' → ' || (etapas->>novo));
    update public.devolucoes set etapa = novo,
      chegou_em = case when novo in ('chegou', 'conferida') then coalesce(chegou_em, now()) else chegou_em end,
      recebida_por_nome = case when novo in ('chegou', 'conferida') then coalesce(recebida_por_nome, public.pos_venda_eu()) else recebida_por_nome end,
      conferida_em = case when novo = 'conferida' then now() else conferida_em end,
      conferida_por_nome = case when novo = 'conferida' then public.pos_venda_eu() else conferida_por_nome end
     where id = p_id;
  end if;
  if d ? 'resultado' and nullif(d->>'resultado', '') is distinct from v.resultado then
    muda := muda || ('Como chegou: ' || coalesce(resultados->>(d->>'resultado'), '—'));
    update public.devolucoes set resultado = nullif(d->>'resultado', '') where id = p_id;
  end if;
  if d ? 'destino_produto' and nullif(d->>'destino_produto', '') is distinct from v.destino_produto then
    muda := muda || ('Destino: ' || coalesce(destinos->>(d->>'destino_produto'), '—'));
    update public.devolucoes set destino_produto = nullif(d->>'destino_produto', '') where id = p_id;
  end if;
  if d ? 'observacao' and nullif(btrim(d->>'observacao'), '') is distinct from v.observacao then
    update public.devolucoes set observacao = nullif(btrim(d->>'observacao'), '') where id = p_id;
  end if;
  if v.origem = 'manual' and d ? 'rastreio' and nullif(btrim(upper(d->>'rastreio')), '') is distinct from v.rastreio then
    muda := muda || ('Rastreio: ' || coalesce(nullif(btrim(upper(d->>'rastreio')), ''), '—'));
    update public.devolucoes set rastreio = nullif(btrim(upper(d->>'rastreio')), '') where id = p_id;
  end if;
  if array_length(muda, 1) > 0 then perform public.pos_venda_anotar(null, p_id, array_to_string(muda, ' · ')); end if;
  if nullif(btrim(coalesce(d->>'nota', '')), '') is not null then perform public.pos_venda_anotar(null, p_id, btrim(d->>'nota')); end if;
  return p_id;
end $$;
revoke execute on function public.devolucao_salvar(bigint, jsonb) from public, anon;
grant execute on function public.devolucao_salvar(bigint, jsonb) to authenticated;

-- ---------- Busca automática a cada 5 minutos ----------
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-pos-venda') then
    perform cron.schedule('nox-pos-venda', '2-59/5 * * * *', $c$select public.integracao_disparar('pos-venda', '{"acao":"sync"}'::jsonb)$c$);
  end if;
end $$;

-- ---------- Dashboard / contador do menu: reclamações, devoluções e mensagens pós-venda ----------
do $$
declare def text; ancora text := '  mc := coalesce(public.menu_contadores(), ''{}'');';
begin
  def := pg_get_functiondef('public.minha_mesa'::regproc);
  if position('''k'',''recl''' in def) = 0 and position(ancora in def) > 0 then
    def := replace(def, ancora, $novo$  if (select public.pode('mensagens_ml', 'alterar')) then
    select count(*), min(ultima_msg_em) into n, t from public.ml_conversas where aguardando;
    if n > 0 then cart := cart || jsonb_build_object('k','msgpv','tit','Mensagens pós-venda do ML','n',n,'sub','compradores esperando resposta','href','pages/comercial/mensagens-ml.html','ic','vendas','cor','laranja','urg',true); end if;
    if t is not null and t < now() - interval '4 hours' then
      atr := atr || jsonb_build_object('tit', n || ' mensagem(ns) pós-venda do ML sem resposta', 'sub', 'Atendimento · a mais antiga é de ' || to_char(t at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'),
        'tempo', extract(epoch from now() - t)::bigint, 'href', 'pages/comercial/mensagens-ml.html');
    end if;
  end if;
  if (select public.pode('reclamacoes', 'alterar')) then
    select count(*), min(prazo) filter (where precisa_acao) into n, t from public.reclamacoes where aberta and (precisa_acao or andamento = 'nova');
    if n > 0 then cart := cart || jsonb_build_object('k','recl','tit','Reclamações esperando a NOX','n',n,'sub',
      case when t is null then 'novas, sem prazo do marketplace' else 'prazo mais curto: ' || to_char(t at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') end,
      'href','pages/comercial/reclamacoes.html','ic','alerta','cor','vermelho','urg',true); end if;
    if t is not null and t < now() + interval '24 hours' then
      atr := atr || jsonb_build_object('tit', 'Reclamação com prazo vencendo', 'sub', 'Pós-venda · prazo ' || to_char(t at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'),
        'tempo', greatest(extract(epoch from now() - t)::bigint, 1), 'href', 'pages/comercial/reclamacoes.html');
    end if;
  end if;
  if (select public.pode('devolucoes', 'alterar')) then
    select count(*) filter (where etapa = 'chegou'), count(*) filter (where etapa = 'a_caminho' and volta_para_nox) into n, n2 from public.devolucoes;
    if n + n2 > 0 then cart := cart || jsonb_build_object('k','devol','tit','Devoluções','n',n + n2,'sub', n || ' chegaram para conferir · ' || n2 || ' a caminho',
      'href','pages/comercial/devolucoes.html','ic','entrada','cor', case when n > 0 then 'laranja' else 'azul' end,'urg', n > 0); end if;
  end if;

$novo$ || ancora);
    execute def;
  end if;
end $$;

select public.ligar_auditoria('devolucoes');
select public.ligar_tempo_real('reclamacoes');
select public.ligar_tempo_real('reclamacao_mensagens');
select public.ligar_tempo_real('devolucoes');
select public.ligar_tempo_real('pos_venda_historico');
