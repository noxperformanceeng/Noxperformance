# NOX Homologação Marketplaces

Projeto criado em 27/12/2026, organização noxperformanceeng, região sa-east-1:
- Homologação: nxgnrtwknhzpqpjftwup, status ACTIVE_HEALTHY.
- Produção: qijeqdfhwwruhoruvvgb — **proibido usar nesta execução**.

Criado como novo projeto vazio, não branch que clonaria configurações/funções.
Sem dados reais, tokens, usuários, storage copiado, Edge Functions implantadas ou extensões pg_cron/pg_net. A estrutura privada nox_homologacao contém 4 tabelas com RLS habilitado, sem políticas de acesso e sem privilégios para anon/authenticated/service_role. Quatro avisos informativos do advisor de RLS sem políticas são esperados durante esta fase fechada. Não liberar acesso para corrigir avisos. A trava rede_externa=false é um campo de controle do laboratório, não firewall de rede. Não houve deploy de conexão de marketplace.

## Aplicação registrada
Migração no projeto isolado: 20261227122939 / nox_homologacao_fixture_isolada. A fonte está em estrutura-isolada.sql, fora da pasta de migrations de produção. Não aplicar novamente sem verificar o histórico. O banco contém três canais fictícios, doze linhas de permissões, 48 resultados de API HTTP local (quatro cenários de falha para cada combinação), 12 aprovações de teste local, zero permissões de escrita real. Todos os estados remotos permanecem aguardando_conta_teste. Os testes não foram executados nas APIs externas. Nenhuma tabela pública nem usuário real criado.

O projeto foi criado com autorização da organização; a ferramenta não exigiu confirmação adicional de custo nesta criação. Isso não comprova ausência de cobrança futura; conferir faturamento no painel antes de manter recursos pagos.

## Próximo passo concreto
1. Mercado Livre DevCenter: conferir as permissões funcionais **Publicação e sincronização** em uma aplicação de teste separada. As integrações reais ainda apresentam escopos específicos read-only nos dois canais. Não editar grants/renovar tokens reais. O ML usa usuários de teste na própria API de produção; não existe host sandbox separado. Criar/autorizar dois vendedores de teste, e comprador de teste se necessário; validar identidade remota do token e os anúncios de teste, nunca copiar seller_id e tokens da NOX. Guardar as credenciais de teste somente em segredos do ambiente isolado, nunca no GitHub ou no chat.
2. Shopee Open Platform: consultar Test Account/Test Shop e credenciais do aplicativo sandbox, confirmar endpoints, permissões de produto, modelo/estoque, pré-venda e host de teste no portal. A documentação oficial específica dos endpoints não foi validada nesta etapa. Não autorizar loja real nem utilizar seu token para o sandbox.
3. Registrar evidência da identidade e grant por ambiente, conta e endpoint. Só depois implementar transporte isolado com allowlist independente, autenticação de operadores, releitura e teste de alterações exclusivamente em anúncios de teste. A palavra "teste" no nome ou um manifesto declarado não é suficiente para provar identidade.
4. Depois de homologação remota, manter a produção em modo observador até autorização explícita de implantação.

Documentação ML: https://developers.mercadolivre.com.br/pt_br/realizacao-de-testes ; https://developers.mercadolivre.com.br/pt_br/permissoes-funcionais .
Dashboard isolado: https://supabase.com/dashboard/project/nxgnrtwknhzpqpjftwup
