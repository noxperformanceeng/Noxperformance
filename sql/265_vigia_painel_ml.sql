-- 265 · Vigia do Painel do Mercado Livre
--  Todo dia às 5h10 (depois da leitura das 4h) confere se os anúncios de cada conta foram lidos hoje.
--  Se menos de 70% foram, manda UM recado ao Paulo; quando a leitura volta, o recado se fecha sozinho.
create or replace function public.ml_painel_vigia() returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_paulo uuid := (select id from usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1);
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_seg date := date_trunc('week', (now() at time zone 'America/Sao_Paulo'))::date;
  v_ruim text; v_ini text := 'PAINEL DO MERCADO LIVRE SEM ATUALIZAR';
begin
  if v_paulo is null then return jsonb_build_object('erro', 'sem admin'); end if;
  select string_agg(coalesce(v.nome, 'conta ' || x.canal_id) || ' (' || x.lidos || ' de ' || x.esperado || ' anúncios lidos hoje)', '; ' order by x.canal_id) into v_ruim
    from (select c.canal_id,
                 (select count(*) from ml_anuncio_semana s where s.canal_id = c.canal_id and s.semana = v_seg
                     and (s.atualizado_em at time zone 'America/Sao_Paulo')::date = v_hoje) lidos,
                 (select count(*) from ml_anuncio_semana s where s.canal_id = c.canal_id and s.semana = v_seg - 7) esperado
            from ml_contas c) x left join canais_venda v on v.id = x.canal_id
   where x.lidos < x.esperado * 0.7;
  if v_ruim is null then
    update recados set feito_em = now(), resposta = coalesce(resposta, 'A leitura voltou ao normal') where para_id = v_paulo and feito_em is null and texto like v_ini || '%';
    return jsonb_build_object('ok', true);
  end if;
  if not exists (select 1 from recados where para_id = v_paulo and feito_em is null and texto like v_ini || '%') then
    insert into recados (de_id, para_id, texto, link, prazo, grupo)
    values (v_paulo, v_paulo, v_ini || ': ' || v_ruim || '. Os números da semana estão incompletos: não decida ADS nem preço por eles até a leitura voltar. Peça ao Claude para verificar (este recado se fecha sozinho).',
            'pages/comercial/painel-ml.html', v_hoje, gen_random_uuid());
  end if;
  return jsonb_build_object('ok', false, 'contas', v_ruim);
end $$;
revoke all on function public.ml_painel_vigia() from public, anon, authenticated;
select cron.schedule('nox-ml-painel-vigia', '10 8 * * *', 'select public.ml_painel_vigia()');
