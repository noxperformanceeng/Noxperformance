-- =====================================================================
-- 237 · Selo FULL na busca de anúncios das Perguntas do Mercado Livre
--  · quem responde as perguntas (Caio, Kleyton) passa a ver quais anúncios têm estoque no Full,
--    sem precisar de acesso à tela Reposição Full
--  · só leitura: devolve o código do anúncio e quantas unidades estão disponíveis no Full (soma das variações)
--  · nada é gravado e nenhuma tabela muda
-- =====================================================================

create or replace function public.ml_full_selos()
returns table (item_id text, disponivel integer)
language sql stable security definer
set search_path = public
as $$
  select e.item_id, sum(e.disponivel)::integer
    from public.ml_full_estoque e
   where e.ativo and e.disponivel > 0
     and (public.pode('perguntas_ml') or public.pode('reposicao_full'))
   group by e.item_id;
$$;

revoke execute on function public.ml_full_selos() from public, anon;
grant execute on function public.ml_full_selos() to authenticated;
