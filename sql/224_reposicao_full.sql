-- =====================================================================
-- 224 · Reposição Full do Mercado Livre
--  · lê a cada 2 h (7h40 às 19h40) o estoque do Full de todos os anúncios das contas 30 e 37 (função ml-full)
--  · calcula a média de vendas, para quantos dias o Full ainda dá e quanto enviar
--    (prazo do envio até o ML liberar: 10 dias; o envio cobre esses 10 + 30 dias de venda — ajustável)
--  · tela nova "Reposição Full" (Marketplaces): o Caio registra o envio feito ao Full
--  · recado ao Caio quando o anúncio pausa, zera no Full ou fica crítico sem envio registrado;
--    sem envio em 24 h, recado para Paulo e Leila. O recado se fecha sozinho (envio registrado ou estoque reposto)
--  · anúncio que saiu do Full (vende pelo estoque próprio) só entra nos avisos se alguém marcar "Acompanhar"
--  · avisos começam DESLIGADOS (full_avisos_ligado = nao): ligar quando a tela estiver no ar
-- =====================================================================

/* ---------- Tabelas ---------- */
create table if not exists public.ml_full_estoque (
  canal_id bigint not null,
  item_id text not null,
  variacao_id text not null default '',
  inventory_id text,
  titulo text, sku text, produto_id bigint, link text, foto text, preco numeric,
  situacao text, sub_status text,
  disponivel integer not null default 0,
  indisponivel integer not null default 0,
  indisponivel_detalhe jsonb,
  vendas_30d numeric not null default 0,
  vendas_90d numeric not null default 0,
  media_dia numeric not null default 0,
  ultima_venda date,
  zerado_desde timestamptz,
  ativo boolean not null default true,        -- false = anúncio encerrado
  atualizado_em timestamptz not null default now(),
  primary key (canal_id, item_id, variacao_id)
);
alter table public.ml_full_estoque add column if not exists estoque_anuncio integer;   -- estoque total do anúncio (Full + próprio)
alter table public.ml_full_estoque add column if not exists logistica text;            -- fulfillment = no Full; outra = estoque próprio
alter table public.ml_full_estoque add column if not exists acompanhar boolean;        -- null = automático (no Full sim, fora do Full não)
alter table public.ml_full_estoque add column if not exists acompanhar_por uuid;
alter table public.ml_full_estoque add column if not exists acompanhar_em timestamptz;

-- foto diária (histórico: quantos dias ficou zerado)
create table if not exists public.ml_full_dia (
  dia date not null, canal_id bigint not null, item_id text not null, variacao_id text not null default '',
  disponivel integer, situacao text, media_dia numeric,
  primary key (dia, canal_id, item_id, variacao_id)
);

-- envios ao Full registrados na tela (estoque a caminho: conta na cobertura e segura os avisos)
create table if not exists public.ml_full_envios (
  id bigint generated always as identity primary key,
  canal_id bigint not null, item_id text not null, variacao_id text not null default '',
  quantidade integer not null check (quantidade > 0),
  enviado_em date not null default current_date,
  previsto_em date,
  disponivel_no_envio integer,
  situacao text not null default 'a_caminho' check (situacao in ('a_caminho','recebido','cancelado')),
  recebido_em timestamptz, obs text,
  criado_por uuid default auth.uid(), criado_em timestamptz not null default now()
);
create index if not exists ml_full_envios_item on public.ml_full_envios (canal_id, item_id, variacao_id) where situacao = 'a_caminho';

-- avisos mandados (um por anúncio por episódio de falta) e escalonamento para a diretoria
create table if not exists public.ml_full_alertas (
  id bigint generated always as identity primary key,
  canal_id bigint not null, item_id text not null, variacao_id text not null default '',
  nivel text not null,                      -- 'pausado' | 'acabando'
  recado_grupo uuid,
  escalado_em timestamptz,
  aberto_em timestamptz not null default now(),
  fechado_em timestamptz, fechado_motivo text
);
create unique index if not exists ml_full_alertas_aberto on public.ml_full_alertas (canal_id, item_id, variacao_id) where fechado_em is null;

alter table public.ml_full_estoque enable row level security;
alter table public.ml_full_dia enable row level security;
alter table public.ml_full_envios enable row level security;
alter table public.ml_full_alertas enable row level security;

/* ---------- Tela e permissões ---------- */
insert into public.modulos (id, grupo, nome, ordem) values ('reposicao_full', 'comercial', 'Reposição Full (Mercado Livre)', 15)
on conflict (id) do nothing;
insert into public.permissoes (perfil_id, modulo_id, nivel)
select 'comercial', 'reposicao_full', 'editar'
where not exists (select 1 from public.permissoes where perfil_id = 'comercial' and modulo_id = 'reposicao_full');

/* ---------- Políticas: quem tem a tela lê; quem edita registra envio (gravação só pelas funções) ---------- */
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ml_full_estoque' and policyname = 'ml_full_estoque_ver') then
    create policy ml_full_estoque_ver on public.ml_full_estoque for select to authenticated using ((select public.pode('reposicao_full'))); end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ml_full_dia' and policyname = 'ml_full_dia_ver') then
    create policy ml_full_dia_ver on public.ml_full_dia for select to authenticated using ((select public.pode('reposicao_full'))); end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ml_full_alertas' and policyname = 'ml_full_alertas_ver') then
    create policy ml_full_alertas_ver on public.ml_full_alertas for select to authenticated using ((select public.pode('reposicao_full'))); end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ml_full_envios' and policyname = 'ml_full_envios_ver') then
    create policy ml_full_envios_ver on public.ml_full_envios for select to authenticated using ((select public.pode('reposicao_full'))); end if;
end $$;
-- as políticas criadas na primeira versão (sem o select em volta) passam ao padrão do projeto
alter policy ml_full_estoque_ver on public.ml_full_estoque using ((select public.pode('reposicao_full')));
alter policy ml_full_dia_ver on public.ml_full_dia using ((select public.pode('reposicao_full')));
alter policy ml_full_alertas_ver on public.ml_full_alertas using ((select public.pode('reposicao_full')));
alter policy ml_full_envios_ver on public.ml_full_envios using ((select public.pode('reposicao_full')));
-- gravação direta na tabela de envios desligada: só pelas funções abaixo (com as regras)
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ml_full_envios' and policyname = 'ml_full_envios_incluir') then
    alter policy ml_full_envios_incluir on public.ml_full_envios with check (false); end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'ml_full_envios' and policyname = 'ml_full_envios_alterar') then
    alter policy ml_full_envios_alterar on public.ml_full_envios using (false); end if;
end $$;

/* ---------- Parâmetros (o Paulo ajusta quando quiser) ---------- */
insert into public.integracao_config (chave, valor) values
  ('full_prazo_dias', '10'),          -- do envio até o estoque ficar disponível no Full
  ('full_cobertura_alvo_dias', '30'), -- quanto o envio deve cobrir depois de chegar
  ('full_folga_dias', '7'),           -- "atenção" = cobertura menor que prazo + folga
  ('full_escalar_horas', '24'),       -- sem envio registrado nesse tempo → recado para Paulo e Leila
  ('full_avisos_ligado', 'nao'),      -- 'sim' liga os recados
  ('full_responsaveis', (select coalesce(string_agg(id::text, ','), '') from public.usuarios where ativo and nome ilike 'CAIO%'))
on conflict (chave) do nothing;

create or replace function public.ml_full_cfg(p_chave text, p_padrao numeric) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(valor, '')::numeric from integracao_config where chave = p_chave), p_padrao)
$$;

/* ---------- Depois de cada leitura: vendas, média, foto do dia, envios que chegaram ---------- */
create or replace function public.ml_full_recalcular() returns integer
language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  with v as (
    select p.canal_id, i.anuncio_id item_id, coalesce(i.variacao_id::text, '') variacao_id,
           sum(i.quantidade) filter (where p.data_pedido >= current_date - 30) v30,
           sum(i.quantidade) v90, max(p.data_pedido)::date ult
      from pedidos_venda_itens i join pedidos_venda p on p.id = i.pedido_id
     where p.data_pedido >= current_date - 90 and p.situacao::text <> 'cancelado' and i.anuncio_id is not null
     group by 1, 2, 3),
  -- anúncio sem variação: soma todas as vendas do anúncio
  vi as (select canal_id, item_id, sum(v30) v30, sum(v90) v90, max(ult) ult from v group by 1, 2)
  update ml_full_estoque e set
    vendas_30d = coalesce(case when e.variacao_id = '' then vi.v30 else v.v30 end, 0),
    vendas_90d = coalesce(case when e.variacao_id = '' then vi.v90 else v.v90 end, 0),
    ultima_venda = case when e.variacao_id = '' then vi.ult else v.ult end,
    -- média por dia: a maior entre 30 e 90 dias (dias zerado puxam a de 30 para baixo; não queremos subestimar)
    media_dia = round(greatest(coalesce(case when e.variacao_id = '' then vi.v30 else v.v30 end, 0) / 30.0,
                               coalesce(case when e.variacao_id = '' then vi.v90 else v.v90 end, 0) / 90.0), 3)
  from ml_full_estoque e2
  left join vi on vi.canal_id = e2.canal_id and vi.item_id = e2.item_id
  left join v on v.canal_id = e2.canal_id and v.item_id = e2.item_id and v.variacao_id = e2.variacao_id
  where e.canal_id = e2.canal_id and e.item_id = e2.item_id and e.variacao_id = e2.variacao_id;
  get diagnostics v_n = row_count;

  insert into ml_full_dia (dia, canal_id, item_id, variacao_id, disponivel, situacao, media_dia)
  select (now() at time zone 'America/Sao_Paulo')::date, canal_id, item_id, variacao_id, disponivel, situacao, media_dia
    from ml_full_estoque where ativo
  on conflict (dia, canal_id, item_id, variacao_id) do update set disponivel = excluded.disponivel, situacao = excluded.situacao, media_dia = excluded.media_dia;

  -- envio a caminho: chegou quando o disponível no Full subiu desde o registro
  update ml_full_envios n set situacao = 'recebido', recebido_em = now()
    from ml_full_estoque e
   where n.situacao = 'a_caminho' and e.canal_id = n.canal_id and e.item_id = n.item_id and e.variacao_id = n.variacao_id
     and e.disponivel > coalesce(n.disponivel_no_envio, 0);
  return v_n;
end $$;

/* ---------- Lista da tela (e base dos avisos) ----------
   status:  pausado     = sem estoque no Full e o anúncio parou de vender (pausado ou sem estoque nenhum)
            sem_full    = no Full, Full zerado, vendendo pelo estoque próprio (sem o selo Full)
            voltar_full = saiu do Full, vende pelo estoque próprio e alguém marcou "Acompanhar"
            critico     = Full acaba antes de um envio feito hoje chegar (cobertura < prazo)
            atencao     = cobertura < prazo + folga (programar o envio)
            ok · fora_full (só informação) · sem_giro (Full zerado e nenhuma venda em 90 dias) */
create or replace function public.reposicao_full_lista()
returns table (canal_id bigint, conta text, item_id text, variacao_id text, titulo text, sku text, produto_id bigint, link text, foto text,
  situacao_ml text, logistica text, estoque_anuncio integer, disponivel integer, indisponivel integer, a_caminho integer, envio_previsto date,
  vendas_30d numeric, vendas_90d numeric, media_semana numeric, cobertura_dias numeric, cobertura_com_envio numeric,
  acompanhar boolean, acompanhado boolean, status text, prioridade integer, sugestao_envio integer,
  zerado_desde timestamptz, dias_zerado numeric, vendas_perdidas numeric, ultima_venda date, atualizado_em timestamptz)
language sql stable security definer set search_path = public as $$
  with c as (select ml_full_cfg('full_prazo_dias', 10) p, ml_full_cfg('full_cobertura_alvo_dias', 30) a, ml_full_cfg('full_folga_dias', 7) f),
  env as (select n.canal_id, n.item_id, n.variacao_id, sum(n.quantidade)::int q, max(coalesce(n.previsto_em, n.enviado_em + (select p from c)::int)) prev
            from ml_full_envios n where n.situacao = 'a_caminho' group by 1, 2, 3),
  b as (
    select e.*, coalesce(env.q, 0) ac, env.prev,
           case when e.media_dia > 0 then round(e.disponivel / e.media_dia, 1) end cob,
           case when e.media_dia > 0 then round((e.disponivel + coalesce(env.q, 0)) / e.media_dia, 1) end cobe,
           coalesce(e.acompanhar, coalesce(e.logistica, '') = 'fulfillment') acomp
      from ml_full_estoque e left join env using (canal_id, item_id, variacao_id)
     where e.ativo),
  s as (
    select b.*, case
      when b.disponivel <= 0 and b.vendas_90d > 0 and (b.situacao <> 'active' or coalesce(b.estoque_anuncio, 0) <= 0) then 'pausado'
      when b.disponivel <= 0 and b.vendas_90d = 0 then 'sem_giro'
      when b.disponivel <= 0 and coalesce(b.logistica, '') <> 'fulfillment' then case when b.acomp then 'voltar_full' else 'fora_full' end
      when b.disponivel <= 0 then 'sem_full'
      when b.media_dia > 0 and b.cob < c.p then 'critico'
      when b.media_dia > 0 and b.cob < c.p + c.f then 'atencao'
      else 'ok' end st
    from b cross join c)
  select s.canal_id, coalesce(cv.nome, 'ML ' || s.canal_id), s.item_id, s.variacao_id, s.titulo, s.sku, s.produto_id, s.link, s.foto,
         s.situacao, s.logistica, s.estoque_anuncio, s.disponivel, s.indisponivel, s.ac, s.prev, s.vendas_30d, s.vendas_90d, round(s.media_dia * 7, 1),
         s.cob, s.cobe, s.acompanhar, s.acomp, s.st,
         case s.st when 'pausado' then 1 when 'sem_full' then 2 when 'voltar_full' then 3 when 'critico' then 4 when 'atencao' then 5
                   when 'ok' then 6 when 'fora_full' then 7 else 8 end,
         greatest(0, ceil(s.media_dia * (c.p + c.a)) - s.disponivel - s.ac)::int,
         s.zerado_desde,
         case when s.zerado_desde is not null then round(extract(epoch from now() - s.zerado_desde) / 86400, 1) end,
         case when s.st = 'pausado' and s.zerado_desde is not null then round(s.media_dia * extract(epoch from now() - s.zerado_desde) / 86400, 1) end,
         s.ultima_venda, s.atualizado_em
    from s cross join c left join canais_venda cv on cv.id = s.canal_id
   where (select public.pode('reposicao_full')) or auth.uid() is null   -- tela (com permissão) ou rotina do servidor
$$;

/* ---------- Avisos (recados) ---------- */
create or replace function public.ml_full_avisar_executar() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_de uuid; r record; v_grupo uuid; v_novos int := 0; v_esc int := 0; v_fech int := 0; v_txt text;
  v_prazo numeric := ml_full_cfg('full_prazo_dias', 10); v_horas numeric := ml_full_cfg('full_escalar_horas', 24);
  v_resp uuid[] := (select coalesce(array_agg(x::uuid), '{}') from unnest(string_to_array((select valor from integracao_config where chave = 'full_responsaveis'), ',')) x where x <> '');
begin
  select id into v_de from usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  if v_de is null then return jsonb_build_object('erro', 'sem admin'); end if;
  if coalesce(array_length(v_resp, 1), 0) = 0 then v_resp := array[v_de]; end if;

  -- precisa de aviso: pausado (perdendo venda) ou acabando/zerado no Full, sem envio registrado,
  -- e acompanhado (pausado só sai se alguém desmarcou o acompanhamento)
  create temp table _s on commit drop as
  select s.*, case when s.status = 'pausado' then 'pausado' else 'acabando' end nivel,
         (s.a_caminho = 0 and ((s.status = 'pausado' and coalesce(s.acompanhar, true))
                               or (s.status in ('sem_full', 'critico', 'voltar_full') and s.acompanhado))) precisa
    from reposicao_full_lista() s;

  -- 1) fecha o que se resolveu
  for r in select a.*, s.a_caminho, s.disponivel, s.status from ml_full_alertas a left join _s s using (canal_id, item_id, variacao_id)
            where a.fechado_em is null and not coalesce(s.precisa, false) loop
    v_txt := case when coalesce(r.a_caminho, 0) > 0 then 'Envio ao Full registrado' when r.disponivel is null then 'Anúncio encerrado'
                  when r.status in ('fora_full', 'ok', 'atencao') and r.disponivel <= 0 then 'Deixou de ser acompanhado'
                  else 'Estoque reposto no Full' end;
    update ml_full_alertas set fechado_em = now(), fechado_motivo = v_txt where id = r.id;
    update recados set feito_em = now(), resposta = coalesce(resposta, v_txt) where grupo = r.recado_grupo and feito_em is null;
    v_fech := v_fech + 1;
  end loop;

  -- 2) novos avisos (ou piorou: estava acabando e agora o anúncio pausou)
  for r in select s.*, a.id alerta_id from _s s
             left join ml_full_alertas a on a.canal_id = s.canal_id and a.item_id = s.item_id and a.variacao_id = s.variacao_id and a.fechado_em is null
            where s.precisa and (a.id is null or (a.nivel = 'acabando' and s.nivel = 'pausado'))
            order by s.prioridade, s.media_semana desc loop
    v_grupo := gen_random_uuid();
    v_txt := case r.status
      when 'pausado' then 'ANÚNCIO PARADO SEM ESTOQUE · ' || r.conta || ' · ' || left(r.titulo, 70) || coalesce(' (SKU ' || r.sku || ')', '')
           || ': parado' || coalesce(' desde ' || to_char(r.zerado_desde at time zone 'America/Sao_Paulo', 'DD/MM'), '')
           || ', vende cerca de ' || replace(r.media_semana::text, '.', ',') || ' por semana. '
      when 'sem_full' then 'FULL ZERADO · ' || r.conta || ' · ' || left(r.titulo, 70) || coalesce(' (SKU ' || r.sku || ')', '')
           || ': acabou o estoque no Full e está vendendo pelo estoque próprio, sem o selo Full (vende menos). Vende cerca de '
           || replace(r.media_semana::text, '.', ',') || ' por semana. '
      when 'voltar_full' then 'VOLTAR PARA O FULL · ' || r.conta || ' · ' || left(r.titulo, 70) || coalesce(' (SKU ' || r.sku || ')', '')
           || ': está vendendo pelo estoque próprio, cerca de ' || replace(r.media_semana::text, '.', ',') || ' por semana, e foi marcado para voltar ao Full. '
      else 'FULL ACABANDO · ' || r.conta || ' · ' || left(r.titulo, 70) || coalesce(' (SKU ' || r.sku || ')', '')
           || ': ' || r.disponivel || ' un. no Full, dá para uns ' || floor(r.cobertura_dias)::int || ' dias e o envio leva ' || v_prazo::int || '. '
      end
      || 'Envie ' || greatest(r.sugestao_envio, 1) || ' un. ao Full e registre o envio na tela Reposição Full (este recado se fecha sozinho).';
    insert into recados (de_id, para_id, texto, link, prazo, grupo)
    select v_de, u, v_txt, 'pages/comercial/reposicao-full.html?item=' || r.item_id, current_date, v_grupo from unnest(v_resp) u;
    if r.alerta_id is null then
      insert into ml_full_alertas (canal_id, item_id, variacao_id, nivel, recado_grupo) values (r.canal_id, r.item_id, r.variacao_id, r.nivel, v_grupo);
    else
      update recados set feito_em = now(), resposta = coalesce(resposta, 'Substituído: o anúncio parou')
       where grupo = (select recado_grupo from ml_full_alertas where id = r.alerta_id) and feito_em is null;
      update ml_full_alertas set nivel = 'pausado', recado_grupo = v_grupo, aberto_em = now(), escalado_em = null where id = r.alerta_id;
    end if;
    v_novos := v_novos + 1;
  end loop;

  -- 3) escalonamento: sem envio registrado depois de X horas → donos do sistema (Paulo e Leila)
  for r in select a.id, s.* from ml_full_alertas a join _s s using (canal_id, item_id, variacao_id)
            where a.fechado_em is null and a.escalado_em is null and s.precisa and a.aberto_em < now() - make_interval(hours => v_horas::int) loop
    insert into recados (de_id, para_id, texto, link, prazo, grupo)
    select v_de, d.usuario_id,
           'SEM AÇÃO HÁ ' || v_horas::int || ' H · ' || r.conta || ' · ' || left(r.titulo, 70) || coalesce(' (SKU ' || r.sku || ')', '') || ': '
           || case r.status when 'pausado' then 'anúncio parado sem estoque' || coalesce(' há ' || floor(r.dias_zerado)::int || ' dia(s)', '')
                            when 'sem_full' then 'Full zerado (vendendo sem o selo Full)'
                            when 'voltar_full' then 'marcado para voltar ao Full'
                            else 'Full acabando (' || r.disponivel || ' un.)' end
           || ' e ninguém registrou envio. Sugestão: ' || greatest(r.sugestao_envio, 1) || ' un.',
           'pages/comercial/reposicao-full.html?item=' || r.item_id, current_date, gen_random_uuid()
      from donos_sistema d join usuarios u on u.id = d.usuario_id and u.ativo;
    update ml_full_alertas set escalado_em = now() where id = r.id;
    v_esc := v_esc + 1;
  end loop;

  return jsonb_build_object('novos', v_novos, 'escalados', v_esc, 'fechados', v_fech);
end $$;

-- chave geral: só avisa com full_avisos_ligado = 'sim'
create or replace function public.ml_full_avisar() returns jsonb
language sql security definer set search_path = public as $$
  select case when (select valor from integracao_config where chave = 'full_avisos_ligado') = 'sim'
              then ml_full_avisar_executar() else '{"desligado":true}'::jsonb end
$$;

/* ---------- Ações da tela ---------- */
create or replace function public.ml_full_registrar_envio(p_canal bigint, p_item text, p_variacao text, p_qtd integer, p_previsto date default null, p_obs text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if not public.pode('reposicao_full', 'editar') then raise exception 'Sem permissão para registrar envio ao Full'; end if;
  if coalesce(p_qtd, 0) <= 0 then raise exception 'Informe a quantidade enviada'; end if;
  if not exists (select 1 from ml_full_estoque where canal_id = p_canal and item_id = p_item and variacao_id = coalesce(p_variacao, '')) then
    raise exception 'Anúncio não encontrado na lista do Full'; end if;
  insert into ml_full_envios (canal_id, item_id, variacao_id, quantidade, previsto_em, obs, disponivel_no_envio, criado_por)
  values (p_canal, p_item, coalesce(p_variacao, ''), p_qtd,
          coalesce(p_previsto, current_date + ml_full_cfg('full_prazo_dias', 10)::int), upper(nullif(trim(p_obs), '')),
          (select disponivel from ml_full_estoque where canal_id = p_canal and item_id = p_item and variacao_id = coalesce(p_variacao, '')), auth.uid())
  returning id into v_id;
  perform public.ml_full_avisar();   -- fecha o recado na hora
  return v_id;
end $$;

create or replace function public.ml_full_cancelar_envio(p_id bigint, p_motivo text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.pode('reposicao_full', 'editar') then raise exception 'Sem permissão'; end if;
  if nullif(trim(p_motivo), '') is null then raise exception 'Informe o motivo do cancelamento'; end if;
  update ml_full_envios set situacao = 'cancelado', obs = trim(coalesce(obs || ' · ', '') || 'CANCELADO: ' || upper(trim(p_motivo)))
   where id = p_id and situacao = 'a_caminho';
  if not found then raise exception 'Envio não encontrado ou já recebido'; end if;
  perform public.ml_full_avisar();   -- volta a avisar se ainda faltar estoque
end $$;

-- acompanhar: true = entra nos avisos; false = não avisa; null = automático (no Full sim, fora do Full não)
create or replace function public.ml_full_acompanhar(p_canal bigint, p_item text, p_variacao text, p_acompanhar boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.pode('reposicao_full', 'editar') then raise exception 'Sem permissão'; end if;
  update ml_full_estoque set acompanhar = p_acompanhar, acompanhar_por = auth.uid(), acompanhar_em = now()
   where canal_id = p_canal and item_id = p_item and variacao_id = coalesce(p_variacao, '');
  if not found then raise exception 'Anúncio não encontrado na lista do Full'; end if;
  perform public.ml_full_avisar();
end $$;

/* ---------- Acesso às funções ---------- */
revoke all on function public.ml_full_cfg(text, numeric) from public, anon, authenticated;
revoke all on function public.ml_full_recalcular() from public, anon, authenticated;
revoke all on function public.ml_full_avisar() from public, anon, authenticated;
revoke all on function public.ml_full_avisar_executar() from public, anon, authenticated;
revoke all on function public.reposicao_full_lista() from public, anon;
revoke all on function public.ml_full_registrar_envio(bigint, text, text, integer, date, text) from public, anon;
revoke all on function public.ml_full_cancelar_envio(bigint, text) from public, anon;
revoke all on function public.ml_full_acompanhar(bigint, text, text, boolean) from public, anon;
grant execute on function public.reposicao_full_lista(), public.ml_full_registrar_envio(bigint, text, text, integer, date, text),
  public.ml_full_cancelar_envio(bigint, text), public.ml_full_acompanhar(bigint, text, text, boolean) to authenticated;
grant execute on function public.ml_full_cfg(text, numeric), public.ml_full_recalcular(), public.ml_full_avisar(),
  public.ml_full_avisar_executar(), public.reposicao_full_lista() to service_role;
-- versões de teste da primeira montagem (substituídas por reposicao_full_lista; ficam sem acesso até poderem ser apagadas)
do $$ begin
  if to_regprocedure('public.ml_full_situacao()') is not null then revoke all on function public.ml_full_situacao() from public, anon, authenticated; end if;
  if to_regprocedure('public.ml_full_painel()') is not null then revoke all on function public.ml_full_painel() from public, anon, authenticated; end if;
end $$;

/* ---------- Leitura automática a cada 2 h (7h40 às 19h40 de Brasília) ---------- */
select cron.schedule('nox-ml-full', '40 10-22/2 * * *', $$select public.integracao_disparar('ml-full', '{"acao":"coletar"}'::jsonb)$$);

select public.ligar_auditoria('ml_full_envios');
select public.ligar_auditoria('ml_full_alertas');
select public.ligar_tempo_real('ml_full_estoque');
select public.ligar_tempo_real('ml_full_envios');
select public.ligar_tempo_real('ml_full_alertas');
