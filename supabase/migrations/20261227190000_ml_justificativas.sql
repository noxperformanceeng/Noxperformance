create table public.ml_ocorrencias_operacionais (
 id bigint generated always as identity primary key,
 canal_id bigint not null check(canal_id in (1,2)),
 item_id text not null,
 solicitante uuid not null references public.usuarios(id),
 pedido jsonb not null,
 justificativa jsonb not null,
 componente_id bigint not null references public.produtos(id),
 diagnostico jsonb not null,
 divergencia boolean not null,
 criado_em timestamptz not null default now(),
 estado text not null default 'aberta' check(estado in ('aberta','encerrada')),
 excecao text not null default 'pendente' check(excecao in ('pendente','aprovada','negada','nao_aplicavel')),
 aprovado_por uuid references public.usuarios(id),
 aprovado_em timestamptz,
 motivo_excecao text,
 usado_em timestamptz,
 apuracao jsonb,
 apurado_por uuid references public.usuarios(id),
 apurado_em timestamptz,
 conclusao jsonb,
 encerrado_por uuid references public.usuarios(id),
 encerrado_em timestamptz,
 check(estado<>'encerrada' or (conclusao is not null and encerrado_por is not null and encerrado_em is not null))
);
alter table public.ml_ocorrencias_operacionais enable row level security;
revoke all on public.ml_ocorrencias_operacionais from public,anon,authenticated;
grant select,insert,update on public.ml_ocorrencias_operacionais to service_role;
grant usage,select on sequence public.ml_ocorrencias_operacionais_id_seq to service_role;
create index on public.ml_ocorrencias_operacionais(canal_id,item_id,estado);
create or replace function public.ml_componentes_operacao(p_canal bigint,p_item text,p_variacoes text[])
returns jsonb language sql stable set search_path=public as $$
 with alvos as (select unnest(p_variacoes) variacao),
 vinc as (select t.variacao,a.produto_id from alvos t left join anuncios a
 on a.canal_id=p_canal and a.anuncio_id=p_item and a.variacao_id=t.variacao and a.situacao='ativo'),
 estrutura as (select v.variacao,v.produto_id,v.produto_id componente_id from vinc v where v.produto_id is not null
 union select v.variacao,v.produto_id,e.componente_id from vinc v join produto_estrutura e on e.produto_id=v.produto_id where e.ativo)
 select jsonb_build_object('vinculos',coalesce((select jsonb_agg(to_jsonb(v)) from vinc v),'[]'),
 'componentes',coalesce((select jsonb_agg(to_jsonb(c)) from (select distinct p.id,p.codigo,p.descricao,p.unidade from estrutura e join produtos p on p.id=e.componente_id where p.controla_estoque) c),'[]'),
 'relacoes',coalesce((select jsonb_agg(to_jsonb(e)) from estrutura e),'[]'));
$$;
create or replace function public.ml_componente_saldo(p_id bigint)
returns jsonb language sql stable set search_path=public as $$
 select jsonb_build_object('id',p.id,'codigo',p.codigo,'descricao',p.descricao,'unidade',p.unidade,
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
create or replace function public.ml_abrir_ocorrencia(p_canal bigint,p_item text,p_usuario uuid,p_pedido jsonb,p_justificativa jsonb,p_componente bigint,p_diagnostico jsonb,p_divergencia boolean,p_excecao boolean)
returns bigint language plpgsql set search_path=public as $$
 declare v_id bigint; v_link text;
 begin
 perform pg_advisory_xact_lock(hashtextextended(p_canal::text||':'||p_item,0));
 select id into v_id from ml_ocorrencias_operacionais where canal_id=p_canal and item_id=p_item and solicitante=p_usuario and pedido=p_pedido and componente_id=p_componente and estado='aberta' and usado_em is null order by id desc limit 1;
 if v_id is not null then return v_id; end if;
 insert into ml_ocorrencias_operacionais(canal_id,item_id,solicitante,pedido,justificativa,componente_id,diagnostico,divergencia,excecao)
 values(p_canal,p_item,p_usuario,p_pedido,p_justificativa,p_componente,p_diagnostico,p_divergencia,case when p_excecao then 'pendente' else 'nao_aplicavel' end)
 returning id into v_id;
 v_link:='pages/comercial/operacoes-ml2.html?canal='||p_canal||'&ocorrencia='||v_id;
 insert into recados(de_id,para_id,texto,link,prazo,automatico)
 select p_usuario,u.id,'Ocorrência ML #'||v_id||' · '||p_item||' · '||coalesce(p_diagnostico->>'descricao','Componente')||'. '||
 case when p_divergencia then 'Divergência/vínculo pendente: investigar antes da alteração.' else 'Falta de componente relatada: apurar a causa.' end||
 ' Disponível ERP: '||coalesce(p_diagnostico->>'disponivel','não confirmado')||'. Observação: '||(p_justificativa->>'observacao')||
 '. A aprovação excepcional de prazo NÃO encerra esta ocorrência.',v_link,(now() at time zone 'America/Sao_Paulo')::date,true
 from usuarios u where u.ativo and (u.id=p_usuario or u.perfil_id in ('admin','estoque') or (u.perfil_id='comercial' and u.nome ilike 'CAIO%'));
 return v_id;
 end $$;
create or replace function public.ml_consumir_ocorrencia(p_id bigint,p_usuario uuid,p_canal bigint,p_item text,p_pedido jsonb,p_componente bigint)
returns boolean language plpgsql set search_path=public as $$
 declare n int;
 begin
 update ml_ocorrencias_operacionais set usado_em=now()
 where id=p_id and solicitante=p_usuario and canal_id=p_canal and item_id=p_item and pedido=p_pedido and componente_id=p_componente and usado_em is null
 and (estado='encerrada' or (not divergencia) or (excecao='aprovada' and aprovado_em>now()-interval '24 hours'));
 get diagnostics n=row_count; return n=1;
 end $$;
revoke all on function public.ml_componentes_operacao(bigint,text,text[]),public.ml_componente_saldo(bigint),public.ml_abrir_ocorrencia(bigint,text,uuid,jsonb,jsonb,bigint,jsonb,boolean,boolean),public.ml_consumir_ocorrencia(bigint,uuid,bigint,text,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.ml_componentes_operacao(bigint,text,text[]),public.ml_componente_saldo(bigint),public.ml_abrir_ocorrencia(bigint,text,uuid,jsonb,jsonb,bigint,jsonb,boolean,boolean),public.ml_consumir_ocorrencia(bigint,uuid,bigint,text,jsonb,bigint) to service_role;
