-- Somente ambiente isolado, executar após passar homologacao-api.test.mjs.
-- Nunca utilizar para promover escrita real.
with gravados as (
 insert into nox_homologacao.resultados_fixture(canal,operacao,cenario,resultado)
 select p.canal,p.operacao,s.cenario,'aprovado_local'
 from nox_homologacao.permissoes_fixture p
 cross join (values ('autenticacao'),('permissao_negada'),('limite'),('indisponibilidade')) as s(cenario)
 where not exists (
  select 1 from nox_homologacao.resultados_fixture r
  where r.canal=p.canal and r.operacao=p.operacao and r.cenario=s.cenario and r.resultado='aprovado_local'
 )
 returning canal,operacao
)
update nox_homologacao.permissoes_fixture p set estado_local='aprovada_local'
where (select count(distinct r.cenario) from nox_homologacao.resultados_fixture r
       where r.canal=p.canal and r.operacao=p.operacao and r.resultado='aprovado_local')>=4
   or (select count(*) from gravados g where g.canal=p.canal and g.operacao=p.operacao)=4;
