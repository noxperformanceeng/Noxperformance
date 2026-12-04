-- =====================================================================
-- 238 · Reposição Full: lembrete de 24 h vai para o Caio, não para Paulo e Leila
--  · pedido do Paulo em 03/12/2026: os avisos de Full são decisão do Caio (responsável pelo Full)
--  · quando passa 24 h sem envio registrado, o lembrete ("LEMBRETE · SEM ENVIO HÁ 24 H") vai de novo
--    para quem está em full_responsaveis (Caio), e não mais para os donos do sistema
--  · o lembrete usa o mesmo grupo do recado original: fecha sozinho quando o envio é registrado ou o estoque volta
--  · limpeza: fecha os recados "SEM AÇÃO HÁ" do Full que estavam abertos para Paulo e Leila
--  · nenhuma tabela muda; aplicado no banco em 03/12/2026
-- =====================================================================

CREATE OR REPLACE FUNCTION public.ml_full_avisar_executar()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_de uuid; r record; v_grupo uuid; v_novos int := 0; v_esc int := 0; v_fech int := 0; v_txt text;
  v_prazo numeric := ml_full_cfg('full_prazo_dias', 10); v_horas numeric := ml_full_cfg('full_escalar_horas', 24);
  v_resp uuid[] := (select coalesce(array_agg(x::uuid), '{}') from unnest(string_to_array((select valor from integracao_config where chave = 'full_responsaveis'), ',')) x where x <> '');
begin
  select id into v_de from usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  if v_de is null then return jsonb_build_object('erro', 'sem admin'); end if;
  if coalesce(array_length(v_resp, 1), 0) = 0 then v_resp := array[v_de]; end if;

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

  -- 3) lembrete: sem envio registrado depois de X horas → de novo para o responsável do Full (Caio), não para os donos
  --    (mesmo grupo do recado original: fecha sozinho junto com ele)
  for r in select a.id alerta_id, a.recado_grupo, s.* from ml_full_alertas a join _s s using (canal_id, item_id, variacao_id)
            where a.fechado_em is null and a.escalado_em is null and s.precisa and a.aberto_em < now() - make_interval(hours => v_horas::int) loop
    insert into recados (de_id, para_id, texto, link, prazo, grupo)
    select v_de, u,
           'LEMBRETE · SEM ENVIO HÁ ' || v_horas::int || ' H · ' || r.conta || ' · ' || left(r.titulo, 70) || coalesce(' (SKU ' || r.sku || ')', '') || ': '
           || case r.status when 'pausado' then 'anúncio parado sem estoque' || coalesce(' há ' || floor(r.dias_zerado)::int || ' dia(s)', '')
                            when 'sem_full' then 'Full zerado (vendendo sem o selo Full)'
                            when 'voltar_full' then 'marcado para voltar ao Full'
                            else 'Full acabando (' || r.disponivel || ' un.)' end
           || ' e ainda não há envio registrado. Sugestão: ' || greatest(r.sugestao_envio, 1) || ' un. Registre o envio na tela Reposição Full (este recado se fecha sozinho).',
           'pages/comercial/reposicao-full.html?item=' || r.item_id, current_date, r.recado_grupo
      from unnest(v_resp) u;
    update ml_full_alertas set escalado_em = now() where id = r.alerta_id;
    v_esc := v_esc + 1;
  end loop;

  return jsonb_build_object('novos', v_novos, 'lembretes', v_esc, 'fechados', v_fech);
end $function$;

-- limpeza: recados "SEM AÇÃO HÁ" do Full que foram para Paulo e Leila
update recados set feito_em = now(), resposta = coalesce(resposta, 'Aviso do Full agora vai só para o Caio (responsável)')
 where feito_em is null and texto like 'SEM AÇÃO HÁ %' and link like 'pages/comercial/reposicao-full.html%'
   and para_id in (select usuario_id from donos_sistema);
