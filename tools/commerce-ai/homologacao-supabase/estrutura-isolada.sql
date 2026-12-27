-- Somente projeto NOX Homologação Marketplaces. NÃO inserir no diretório de migrações de produção.
-- O operador deve conferir o project ref na ferramenta antes da aplicação.
create schema nox_homologacao;
revoke all on schema nox_homologacao from public, anon, authenticated, service_role;
create table nox_homologacao.ambiente (
  id boolean primary key default true check (id),
  modo text not null check (modo='homologacao_ficticia'),
  rede_externa boolean not null default false check (rede_externa=false),
  criado_em timestamptz not null default now()
);
create table nox_homologacao.contas_fixture (
  canal smallint primary key check (canal between 1 and 3),
  empresa smallint not null,
  plataforma text not null,
  identificador text not null unique check (identificador ~ '^DEMO-[A-Z0-9-]+$'),
  check ((canal=1 and empresa=1 and plataforma='mercado_livre') or
         (canal=2 and empresa=2 and plataforma='mercado_livre') or
         (canal=3 and empresa=2 and plataforma='shopee'))
);
create table nox_homologacao.permissoes_fixture (
  canal smallint not null references nox_homologacao.contas_fixture(canal),
  operacao text not null check (operacao in ('pausar','reativar','estoque','prazo')),
  estado_local text not null default 'pendente' check (estado_local in ('pendente','aprovada_local','falhou_local')),
  estado_remoto text not null default 'aguardando_conta_teste' check (estado_remoto='aguardando_conta_teste'),
  escrita_real boolean not null default false check (escrita_real=false),
  primary key(canal,operacao)
);
create table nox_homologacao.resultados_fixture (
  id bigint generated always as identity primary key,
  canal smallint not null,
  operacao text not null,
  cenario text not null check (cenario in ('autenticacao','permissao_negada','limite','indisponibilidade','releitura','erro_funcional')),
  resultado text not null check (resultado in ('aprovado_local','falhou_local')),
  criado_em timestamptz not null default now(),
  foreign key(canal,operacao) references nox_homologacao.permissoes_fixture(canal,operacao)
);
create index resultados_fixture_operacao_idx on nox_homologacao.resultados_fixture(canal,operacao);
alter table nox_homologacao.ambiente enable row level security;
alter table nox_homologacao.contas_fixture enable row level security;
alter table nox_homologacao.permissoes_fixture enable row level security;
alter table nox_homologacao.resultados_fixture enable row level security;
revoke all on all tables in schema nox_homologacao from public, anon, authenticated, service_role;
revoke all on all sequences in schema nox_homologacao from public, anon, authenticated, service_role;
insert into nox_homologacao.ambiente(modo) values ('homologacao_ficticia');
insert into nox_homologacao.contas_fixture(canal,empresa,plataforma,identificador) values
 (1,1,'mercado_livre','DEMO-ML1'),(2,2,'mercado_livre','DEMO-ML2'),(3,2,'shopee','DEMO-SH');
insert into nox_homologacao.permissoes_fixture(canal,operacao)
 select c.canal,o.operacao from nox_homologacao.contas_fixture c cross join (values ('pausar'),('reativar'),('estoque'),('prazo')) as o(operacao);
