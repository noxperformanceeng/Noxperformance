# Executor seguro — homologação isolada

## Auditoria sem mutação (27/12/2026)
- main não alterada. Consulta SELECT apenas de metadados dos três canais e cadastros de conta. Não foram selecionados access_token, refresh_token, chaves internas ou segredos. Não houve refresh, alteração de grant, chamada às plataformas ou deploy.
- As três integrações estão cadastradas como ativas, com identidade externa igual ao cadastro do canal e expiração registrada futura no momento da consulta. Isso não valida a sessão remota.
- ML canais 1 e 2: escopos armazenados contêm write genérico e publish-sync read-only; não consta publish-sync read-write. Bloquear os quatro comandos até confirmar configuração/grant funcional em DevCenter e homologar conta de teste. A leitura do cadastro não prova a resposta HTTP real.
- Shopee canal 3: tabela shopee_contas não tem coluna de escopos; permissões por endpoint e status remoto da loja em férias precisam de confirmação. Nenhum teste de escrita.
- Código do ERP: _shared/ml.ts expõe mlGet e tokenValido; o segundo pode renovar credencial e gravar ml_contas. _shared/shopee.ts expõe shopeeGet/shopeePost que chamam tokenValido, potencialmente renovando e gravando shopee_contas. Não chamar nenhum deles nesta auditoria em produção. ml-anuncios/shopee-sync fazem sincronização com gravações. Não invocar.
- Funções ml-anuncios, ml-auth, ml-sync, shopee-auth, shopee-sync constam ativas no projeto; leitura de nome/versão não prova autorização por endpoint. Funções listadas com verify_jwt false não implicam ausência de controles internos: conferir autenticação específica antes de integrar nova rota.

Documentação: https://developers.mercadolivre.com.br/pt_br/permissoes-funcionais e https://developers.mercadolivre.com.br/devcenter/desenvolvimento-in-house (publicação/sincronização tem permissões funcionais próprias).

## Entrega da branch
- SQLite separado, arquivo local, transações BEGIN IMMEDIATE + índice único de pendência por alvo. Rascunho idempotente por ID e hash do conteúdo, aprovação fictícia vinculada ao hash e versão, cinco minutos de validade, tentativa registrada antes do emulador. Histórico append-only. Dados voláteis da bancada anterior não migram.
- Estado remoto emulado armazenado separadamente, aplica a ação sem copiar resultado esperado. Se cair antes/depois da aplicação, fila durável mantém em_envio; reinício só reconcilia, nunca reenvia. Rejeição, divergência e parada persistente. SQLite é banco de homologação, não o Supabase real.
- API local 127.0.0.1:8767/api/executor com comandos e origem restritos; nenhum endpoint de credenciais. Atores DEMO-OPERADOR e DEMO-APROVADOR são fixos e simulados; não é autenticação real nem aprovação de Paulo.
- Contratos em supabase/functions/_shared/nox-executor-contratos.mjs: avaliação conservadora de grant, preflight de titularidade via leitor injetado, caminhos GET fixos, construção do PUT ML inerte para item simples próprio; validação de saldo/capacidade e limites. Não aceita URL livre, não envia. Bridge TS candidata ao helper mlGet existente permanece desabilitada por código, sem rota ou deploy; a leitura Shopee está explicitamente bloqueada até existir variante sem refresh e grant por endpoint homologado. Não há transporte de escrita habilitado, nem mesmo para conta de teste. Nenhuma migração Supabase adicionada/aplicada.
- Os módulos novos não estão conectados ao menu publicado ou às credenciais; a API local tem seu próprio banco. Não utilizar arquivo SQLite real do ERP.

## Testes
```sh
node --test tools/commerce-ai/executor-fila.test.mjs
node tools/commerce-ai/servidor-executor.mjs
```
A API retorna registros fictícios em GET; POST aceita criar/aprovar/executar/reconciliar/descartar/parar somente na origem loopback, com alvo da bancada. Teste de reinício abre arquivo temporário, reserva operação, simula falha, fecha e reabre; outra conexão não pode fazer segunda tentativa.

## Próximo bloqueio operacional
Provisionar projeto isolado sem credenciais reais e contas de teste ML/Shopee. Confirmar permissões funcionais de publicação/sincronização no DevCenter Mercado Livre (não reautorizar as lojas reais sem aprovação); conferir grants de produto Shopee e endpoints oficiais. Validar vínculo vendedor/loja, status/substatus, logística e modelos de estoque e prazo. Implementar outbox e bloqueios transacionais no Postgres de teste com RLS, autenticação do operador e aprovador real, validações de conta no backend, credenciais segregadas, e worker com parada/releitura. Somente após testes do transporte e aprovação de Paulo, planejar implantação. Não é possível comprovar escritura real apenas por metadados e sem alteração nas lojas.
