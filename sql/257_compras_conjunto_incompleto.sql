-- =====================================================================
-- 257 · Compra de peça de conjunto sem as outras peças (ex.: tampa do GTI sem a caixa)
--  · Quando a OC tem uma peça que só existe num conjunto (caixa, base, tampa… de um defletor DF-xxx),
--    o sistema confere as outras peças obrigatórias daquele conjunto (Produtos › Componentes do conjunto).
--  · Peça que falta na OC só é cobrada se o estoque + o que já está em outros pedidos abertos não cobrir
--    a quantidade necessária (ex.: comprando 30 tampas do GTI, precisa de 30 caixas).
--  · Aparece nas pendências do pedido como "Conjunto incompleto". Para quem compra, TRAVA o envio para
--    aprovação (inclua a peça ou ajuste a quantidade); para a diretoria (administrador) é só aviso.
--  · Peças usadas em vários conjuntos (suportes, prolongador) não disparam a conferência sozinhas.
--  · Sem drop. Para desfazer: voltar o pc_pendencias da 246 (a função nova fica sem uso).
-- =====================================================================

-- p_itens: [{produto_id, quantidade}] (a tela manda os itens ainda não salvos); p_pedido: OC que não conta como "já pedido"
create or replace function public.pc_conjuntos_faltando(p_itens jsonb, p_pedido bigint default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not (select public.pode('compras')) then raise exception 'Sem permissão'; end if;
  with it as (
    select (x->>'produto_id')::bigint produto_id, sum(coalesce((x->>'quantidade')::numeric, 0)) q
      from jsonb_array_elements(coalesce(p_itens, '[]')) x
     where nullif(x->>'produto_id', '') is not null and coalesce((x->>'quantidade')::numeric, 0) > 0
     group by 1),
  est as (
    select e.produto_id conj, e.componente_id comp, e.quantidade eq
      from public.produto_estrutura e join public.produtos pc on pc.id = e.produto_id
     where e.ativo and not coalesce(e.opcional, false) and e.quantidade > 0 and pc.situacao = 'ativo'),
  excl as (select comp from est group by comp having count(distinct conj) = 1),   -- peça exclusiva de um conjunto
  cj as (
    select est.conj, max(it.q / est.eq) n
      from est join it on it.produto_id = est.comp join excl on excl.comp = est.comp group by est.conj),
  falta as (
    select cj.conj, est.comp, ceil(cj.n * est.eq) precisa, greatest(public.estoque_saldo(est.comp), 0) saldo,
           coalesce((select sum(i.quantidade - i.quantidade_recebida) from public.pedidos_compra_itens i
                       join public.pedidos_compra p on p.id = i.pedido_id
                      where i.produto_id = est.comp and i.servico_id is null and p.id is distinct from p_pedido
                        and p.situacao in ('em_aprovacao', 'aprovado', 'enviado', 'recebido_parcial')
                        and i.quantidade > i.quantidade_recebida), 0) pedido,
           coalesce((select it.q from it where it.produto_id = est.comp), 0) nesta
      from cj join est on est.conj = cj.conj)
  select coalesce(jsonb_agg(jsonb_build_object(
           'conjunto', pc.codigo, 'conjunto_nome', pc.descricao, 'produto_id', c.id, 'codigo', c.codigo, 'descricao', c.descricao,
           'precisa', f.precisa, 'nesta_oc', f.nesta, 'estoque', f.saldo, 'em_pedido', f.pedido,
           'faltam', f.precisa - f.nesta - f.saldo - f.pedido) order by pc.codigo, c.codigo), '[]')
    into v
    from falta f join public.produtos pc on pc.id = f.conj join public.produtos c on c.id = f.comp
   where f.nesta + f.saldo + f.pedido < f.precisa;
  return v;
end $$;
revoke execute on function public.pc_conjuntos_faltando(jsonb, bigint) from public, anon;
grant execute on function public.pc_conjuntos_faltando(jsonb, bigint) to authenticated;

-- pendência nova no pedido (mesmo padrão: pc_pendencias é remendado, não reescrito)
do $$
declare d text; n text;
begin
  d := pg_get_functiondef('public.pc_pendencias(bigint)'::regprocedure);
  if position('conjunto_incompleto' in d) > 0 then return; end if;
  n := replace(d, $x$  ) z where (select public.pode('compras'))$x$,
$x$    union all
    select jsonb_build_object('id', 'conjunto_incompleto', 'bloqueia', not public.eh_admin(), 'texto',
           'Conjunto incompleto (peça que só serve junto com outra): ' || string_agg(
             (f->>'conjunto') || ' ' || (f->>'conjunto_nome') || ' → falta ' || (f->>'faltam') || ' × ' || (f->>'codigo') || ' ' || (f->>'descricao')
             || ' (precisa ' || (f->>'precisa') || ', nesta OC ' || (f->>'nesta_oc') || ', estoque ' || (f->>'estoque') || ', em outros pedidos ' || (f->>'em_pedido') || ')', '; ')
           || '. Inclua a peça ou ajuste a quantidade.')
      from public.pedidos_compra p
     cross join lateral jsonb_array_elements(public.pc_conjuntos_faltando(
           (select jsonb_agg(jsonb_build_object('produto_id', i.produto_id, 'quantidade', i.quantidade))
              from public.pedidos_compra_itens i where i.pedido_id = p.id and i.servico_id is null and i.produto_id is not null), p.id)) f
     where p.id = p_id and p.situacao in ('rascunho', 'recusado', 'em_aprovacao')
    having count(*) > 0
  ) z where (select public.pode('compras'))$x$);
  if n = d then raise exception 'pc_pendencias: trecho final não encontrado'; end if;
  execute n;
end $$;
