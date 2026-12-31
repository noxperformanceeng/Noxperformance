-- =====================================================================
-- 279 · Perguntas do ML: resposta automática também com link (decisão do Paulo em 31/12/2026)
--  · Até aqui, resposta com link sempre esperava a equipe. Agora pode ir sozinha quando o link é seguro:
--      - no máximo 2 links, todos de anúncios da NOX ATIVOS (link que não dá para conferir, como página de
--        catálogo /up/MLBU…, continua com a equipe);
--      - o anúncio do link é "parente" do anúncio da pergunta (título parecido: mesma peça em outra cor/versão,
--        ou o kit completo do mesmo carro) — link para outro carro continua com a equipe;
--      - FULL sempre que possível: se o link não está no Full mas existe o mesmo anúncio no Full com estoque,
--        não vai sozinha (a equipe troca pelo do Full).
--  · Vale para os assuntos simples (outros, medida/material, garantia, instalação): "não vendemos o defletor
--    separado, o kit é este", "temos na cor prata: link", "tem com entrada 2,5?". Compatibilidade continua com a
--    equipe (fase 2).
--  · Pergunta de quem quer comprar ("gostaria de comprar o defletor") não é mais barrada; continua barrada a de
--    quem já comprou (pós-venda: "comprei", "acabei de comprar", "meu pedido").
--  · Aplicada às perguntas de 19/11 a 30/12: 41 de 439 (9%) teriam ido sozinhas (antes 27), 13 delas com link.
--    A equipe enviou 37 sem mudar; nas outras 4, três só tiraram a saudação e uma trocou o link do abafador 2,5".
--    A válvula prata (equipe trocou pelo anúncio do Full) esta regra já segura.
-- =====================================================================

-- Os links da sugestão podem ir sozinhos?
create or replace function public.ml_pergunta_links_ok(q public.ml_perguntas) returns boolean
language plpgsql stable security definer set search_path = public, extensions as $$   -- extensions: similarity (pg_trgm)
declare v_urls text[]; v_url text; v_mlb text; v_tit text; v_tit_perg text; v_ids text[] := '{}';
begin
  select array_agg(m[1]) into v_urls from regexp_matches(coalesce(q.sugestao, ''), '(https?://[^\s|,)]+)', 'g') m;
  if v_urls is null then return true; end if;                       -- sem link
  select titulo into v_tit_perg from ml_itens where item_id = q.item_id;
  foreach v_url in array v_urls loop
    v_mlb := 'MLB' || (regexp_match(v_url, 'MLB-?(\d{6,})'))[1];
    if v_mlb is null then return false; end if;                     -- link que não dá para conferir
    if not v_mlb = any (v_ids) then v_ids := v_ids || v_mlb; end if;
    select titulo into v_tit from ml_itens where item_id = v_mlb and situacao = 'active';
    if v_tit is null then return false; end if;                     -- anúncio inativo ou que não é da NOX
    if v_mlb <> q.item_id and similarity(v_tit, coalesce(v_tit_perg, '')) < 0.5 then return false; end if;
    -- Full sempre que possível
    if not exists (select 1 from ml_full_estoque f where f.item_id = v_mlb and f.ativo and f.disponivel > 0)
       and exists (select 1 from ml_full_estoque f join ml_itens j on j.item_id = f.item_id
                    where f.ativo and f.disponivel > 0 and j.situacao = 'active' and f.item_id <> v_mlb
                      and similarity(j.titulo, v_tit) >= 0.85) then
      return false;
    end if;
  end loop;
  return coalesce(array_length(v_ids, 1), 0) <= 2;
end $$;
revoke execute on function public.ml_pergunta_links_ok(public.ml_perguntas) from public, anon, authenticated;

-- Regras da resposta automática (substitui a da 273)
create or replace function public.ml_pergunta_auto_pode(q public.ml_perguntas) returns boolean
language sql stable security definer set search_path = public as $$
  select q.sugestao is not null and q.sugestao_erro is null
     and q.sugestao_confianca = 'alta' and q.sugestao_alerta is null
     and coalesce(q.assunto, 'outro') in ('outro', 'garantia', 'instalacao', 'medida_material')
     and length(q.sugestao) <= 700
     -- link só de anúncio ativo da NOX, parente do anúncio da pergunta, preferindo o Full (ml_pergunta_links_ok)
     and q.sugestao !~* 'www\.' and public.ml_pergunta_links_ok(q)
     -- resposta negativa perde venda se estiver errada: sempre passa pela equipe. Exceção: "não vendemos o defletor
     -- separado, só o kit completo" (regra da casa)
     and regexp_replace(q.sugestao, '(infelizmente,? )?n[aã]o vendemos [^.!?]*separad[^.!?]*', '', 'gi')
         !~* '(n[aã]o (temos|tem |tenho|serve|atende|é compat|e compat|possu|trabalhamos|fabricamos|vendemos|fazemos)|infelizmente|incompat|indispon)'
     -- pergunta de compatibilidade, preço ou pós-venda, mesmo que a IA tenha classificado como outro assunto
     and q.texto !~* '(serv[ei]|compat|meu carro|adapt|desconto|pre[cç]o|valor|parcel|pix|frete|prazo|chega|entreg|estoque|defeito|quebr|vaz|devol|troca|reclam|atras|n[aã]o chegou|rastrei|comprei|j[aá] compr|acabei de compr|minha compra|meu pedido|nota fiscal|\mnf\M)'
$$;
revoke execute on function public.ml_pergunta_auto_pode(public.ml_perguntas) from public, anon, authenticated;
