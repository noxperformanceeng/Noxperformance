-- Permissão restrita ao servidor; nenhuma alteração de saldo ou cadastro.
grant execute on function public.estoque_reservas_itens() to service_role;
create or replace function public.ml_componentes_operacao(p_canal bigint,p_item text,p_variacoes text[])
returns jsonb language sql stable set search_path=public as $$
 with alvos as (select unnest(p_variacoes) variacao),
 vinc as (select t.variacao,a.produto_id from alvos t left join anuncios a
 on a.canal_id=p_canal and a.anuncio_id=p_item and a.variacao_id=t.variacao and a.situacao='ativo'),
 estrutura as (select v.variacao,v.produto_id,v.produto_id componente_id from vinc v where v.produto_id is not null
 union select v.variacao,v.produto_id,e.componente_id from vinc v join produto_estrutura e on e.produto_id=v.produto_id where e.ativo)
 select jsonb_build_object('vinculos',coalesce((select jsonb_agg(to_jsonb(v)) from vinc v),'[]'),
 'componentes',coalesce((select jsonb_agg(to_jsonb(c)) from (select distinct p.id,p.codigo,p.descricao,p.unidade from estrutura e join produtos p on p.id=e.componente_id where p.controla_estoque and p.situacao='ativo') c),'[]'),
 'relacoes',coalesce((select jsonb_agg(to_jsonb(e)) from estrutura e),'[]'));
$$;
create or replace function public.ml_componente_saldo(p_id bigint)
returns jsonb language sql stable set search_path=public as $$
 select jsonb_build_object('id',p.id,'codigo',p.codigo,'descricao',p.descricao,'unidade',p.unidade,'situacao',p.situacao,
 'fisico',coalesce(f.q,0),'reservado',coalesce(r.q,0),'fora_local',coalesce(o.q,0),
 'disponivel',coalesce(f.q,0)-coalesce(r.q,0)-coalesce(o.q,0),
 'almoxarifado',coalesce(l.q,0),'movimentos',coalesce(f.n,0),'consultado_em',now())
 from produtos p
 left join lateral(select sum(quantidade) q,count(*) n from estoque_movimentos where produto_id=p.id) f on true
 left join lateral(select sum(quantidade) q from estoque_reservas_itens() where produto_id=p.id) r on true
 left join lateral(select sum(quantidade-quantidade_resolvida) q from estoque_fora_local where produto_id=p.id and situacao='aberto') o on true
 left join lateral(select sum(m.quantidade) q from estoque_movimentos m join locais_estoque l on l.id=m.local_id where m.produto_id=p.id and l.area='almoxarifado' and l.situacao='ativo') l on true
 where p.id=p_id and p.controla_estoque;
$$;
-- Preserva os endpoints internos e não amplia permissões de usuários comuns.
revoke all on function public.ml_componentes_operacao(bigint,text,text[]),public.ml_componente_saldo(bigint) from public,anon,authenticated;
grant execute on function public.ml_componentes_operacao(bigint,text,text[]),public.ml_componente_saldo(bigint) to service_role;
