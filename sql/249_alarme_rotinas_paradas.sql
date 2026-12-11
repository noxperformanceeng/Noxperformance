-- =====================================================================
-- 249 · Alarme de rotina parada (Mercado Pago, extrato do Itaú, agendamentos)
--
-- Por quê: em 25/11 a conciliação do Mercado Pago parou e ninguém percebeu por
-- duas semanas; em 09/12 o extrato do Itaú 37 parou de entrar. As duas falhas
-- eram silenciosas.
--
-- O que muda: todo dia às 9h15 (depois da conciliação das 9h) o sistema confere:
--   · extrato do Itaú: a última busca deu erro ou não roda há mais de 5 horas;
--   · Mercado Pago: chegaram movimentos nos últimos 3 dias, mas nada foi
--     conciliado nos últimos 2 dias;
--   · agendamentos automáticos (nox-…) que falharam nas últimas 24 horas.
-- Se achar algo, manda UM recado para o Paulo e para a Danielle dizendo o que
-- parou (o recado se atualiza a cada dia). Quando tudo volta ao normal, o recado
-- se fecha sozinho. Não mexe em nenhum lançamento, só avisa.
--
-- Para desfazer: desligar o agendamento "nox-alarme-rotinas".
-- =====================================================================

create or replace function public.rotinas_alarme()
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_itens text[] := '{}'; c record; v_txt text; v_de uuid; u uuid;
        v_link text := 'pages/config/integracoes.html?alarme=1';
begin
  -- extrato do Itaú
  for c in select e.nome, i.ultimo_status, i.ultima_busca from public.itau_api i join public.empresas e on e.id = i.empresa_id
            where i.situacao = 'ativo' and (coalesce(i.ultimo_status, '') not like 'OK%' or i.ultima_busca is null or i.ultima_busca < now() - interval '5 hours') loop
    v_itens := v_itens || ('Extrato do Itaú (' || c.nome || '): '
      || case when c.ultima_busca is null or c.ultima_busca < now() - interval '5 hours'
              then 'não busca desde ' || coalesce(to_char(c.ultima_busca at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'), 'nunca')
              else left(c.ultimo_status, 200) end);
  end loop;
  -- Mercado Pago: movimento novo sem nenhuma conciliação
  for c in select cb.descricao from public.contas_bancarias cb
            where cb.tipo = 'pagamentos' and cb.situacao = 'ativo'
              and exists (select 1 from public.extrato_lancamentos e where e.conta_bancaria_id = cb.id and e.criado_em > now() - interval '3 days')
              and not exists (select 1 from public.extrato_lancamentos e where e.conta_bancaria_id = cb.id and e.conciliado_em > now() - interval '2 days') loop
    v_itens := v_itens || (c.descricao || ': chegaram movimentos, mas nada foi conciliado nos últimos 2 dias');
  end loop;
  -- agendamentos que falharam
  for c in select j.jobname, count(*) n, max(left(d.return_message, 150)) msg
             from cron.job_run_details d join cron.job j on j.jobid = d.jobid
            where j.jobname like 'nox-%' and d.status = 'failed' and d.start_time > now() - interval '24 hours'
            group by j.jobname order by j.jobname loop
    v_itens := v_itens || ('Agendamento ' || c.jobname || ': falhou ' || c.n || ' vez(es) nas últimas 24 h (' || coalesce(c.msg, '') || ')');
  end loop;

  select id into v_de from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1;
  for u in select x.id from (
             (select id from public.usuarios where ativo and perfil_id = 'admin' order by criado_em limit 1)
             union
             (select id from public.usuarios where ativo and perfil_id = 'financeiro' order by (nome ilike 'daniel%') desc, criado_em limit 1)) x loop
    if array_length(v_itens, 1) > 0 then
      v_txt := 'ATENÇÃO — rotina automática parada (' || to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') || E'):\n· '
        || array_to_string(v_itens, E'\n· ')
        || E'\n\nEnquanto isso não for resolvido, a conciliação dessas contas fica atrasada. Avise o Paulo/Claude. '
        || 'Este recado se atualiza todo dia às 9h15 e se fecha sozinho quando tudo voltar ao normal.';
      update public.recados set texto = v_txt, prazo = current_date where para_id = u and feito_em is null and link = v_link;
      if not found then
        insert into public.recados (de_id, para_id, texto, link, prazo) values (coalesce(v_de, u), u, v_txt, v_link, current_date);
      end if;
    else
      update public.recados set feito_em = now(), texto = texto || E'\n\nNormalizado em ' || to_char(current_date, 'DD/MM') || '.'
       where para_id = u and feito_em is null and link = v_link;
    end if;
  end loop;
  return jsonb_build_object('problemas', to_jsonb(v_itens));
end $$;
revoke execute on function public.rotinas_alarme() from public, anon, authenticated;

select cron.schedule('nox-alarme-rotinas', '15 12 * * *', $c$select public.rotinas_alarme()$c$)
 where not exists (select 1 from cron.job where jobname = 'nox-alarme-rotinas');
