-- =====================================================================
-- 251 · Anúncios do Mercado Livre: lista completa atualizada todo dia
-- Por quê: a lista completa dos anúncios (função ml-anuncios) só tinha sido lida à mão, a última vez em 27/11/2026.
--   Anúncio criado depois disso não aparecia em "Indicar outro anúncio" (Perguntas do Mercado Livre).
-- O que muda:
--   - Todo dia às 5h45 (Brasília) o sistema lê os anúncios ativos das contas 30 e 37 (só leitura no ML).
--     Anúncio novo entra; pausado ou encerrado fica inativo na tela Anúncios (regra que já existia na função).
--   - Às 6h15, anúncio que ficou inativo deixa de ser oferecido na busca das Perguntas.
--     Se voltar a ficar ativo no ML, a leitura do dia seguinte o traz de volta.
-- Desfazer: cron.unschedule('nox-ml-catalogo') e cron.unschedule('nox-ml-catalogo-pausados').
-- =====================================================================
create or replace function public.ml_itens_marcar_pausados()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n integer;
begin
  update public.ml_itens i set situacao = 'paused', atualizado_em = now()
  where i.situacao = 'active'
    and exists (select 1 from public.anuncios a where a.canal_id = i.canal_id and a.anuncio_id = i.item_id)
    and not exists (select 1 from public.anuncios a where a.canal_id = i.canal_id and a.anuncio_id = i.item_id and a.situacao = 'ativo');
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.ml_itens_marcar_pausados() from public, anon, authenticated;

do $$ begin
  if not exists (select 1 from cron.job where jobname = 'nox-ml-catalogo') then
    perform cron.schedule('nox-ml-catalogo', '45 8 * * *', $c$select public.integracao_disparar('ml-anuncios', '{"acao":"catalogo"}'::jsonb)$c$);
  end if;
  if not exists (select 1 from cron.job where jobname = 'nox-ml-catalogo-pausados') then
    perform cron.schedule('nox-ml-catalogo-pausados', '15 9 * * *', 'select public.ml_itens_marcar_pausados()');
  end if;
end $$;
