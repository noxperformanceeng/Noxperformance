# NOX Commerce AI — etapa 1: laboratório de decisões

Área isolada de desenvolvimento. Não usa as credenciais do ERP, Supabase, APIs externas,
dados reais, menu oficial ou arquivos de produção. Nenhum executor está implementado.
Os limites numéricos são exemplos de teste, não políticas comerciais aprovadas.

## Rodar localmente

Na raiz do repositório: `python3 -m http.server 8000 --bind 127.0.0.1`.
Abra `http://127.0.0.1:8000/tools/commerce-ai/`.
Testes: `node --test tools/commerce-ai/decisoes.test.mjs`.

A interface simula três anúncios/contas fictícios. O histórico fica em memória no navegador
até recarregar a página e pode ser exportado como JSON. O seletor de papel não representa
autenticação. Não há acesso real concedido por ele.

## Núcleo proposto

- Uma decisão contém conta, anúncio, variação, tipo, antes, depois, justificativa,
  origem, data, evidência, papel exigido e histórico.
- Observador não cria decisões; simulador e supervisionado somente registram propostas.
- Validação inicial bloqueia dados antigos, vínculos não validados, decisões conflitantes,
  preço fora do intervalo configurado, orçamento inválido e ações financeiras sem custos.
- Aprovação não é execução. O arquivamento libera a fila para um novo cenário.
- O valor de margem usado pela simulação é ilustrativo, antes de ADS; em produção, integrar
  a margem real por SKU e canal, valores de frete, subsídio, tributos e todas as despesas aplicáveis.

## Próximas etapas (não implementadas)

1. Confirmar permissões e campos realmente suportados por cada marketplace (incluindo
   particularidades de logísticas, anúncios e variações). Consultar o banco em modo leitura,
   comparar dados de origem e confirmar identidade conta/CNPJ. Diagnosticar discrepâncias
   na coleta e no cálculo de visitas, sem converter dado desconhecido em zero.
2. Criar migração de fila/histórico e políticas por conta e ação, seguindo as convenções de
   módulos, RLS, funções de autorização, auditoria e tempo real do ERP. Reaproveitar a Central
   de Aprovações e os avisos existentes; não substituir o histórico atual. Tratar o registro
   de decisão como dado interno privado. Submeter o SQL à aprovação antes de aplicar.
3. Integrar um snapshot de leitura e política versionada, com relógio do servidor, identidade
   autenticada, expiração de aprovação, controle transacional de duplicidade, verificação de
   mudança de estado desde a proposta, observabilidade e botão de bloqueio.
4. Implementar adaptadores de escrita com lista explícita de ações, credenciais no servidor,
   pré-validação remota, idempotência, tratamento de falhas parciais e confirmação por releitura.
   Testar em ambiente e contas autorizados antes de liberar ações reais.
5. Alimentar o agente com decisões humanas validadas e resultados posteriores, sem tratar
   aprovação como comprovação de eficácia; comparar métricas e registrar fatores de confusão.
   Definir limites com a equipe, não copiar os números do laboratório.
6. Liberar autonomia por etapa e revogar acessos diretos somente após comprovar cobertura da
   operação, com acesso administrativo de emergência.

Não aplicar migrações, publicar na main, alterar permissões nem usar tokens de produção
durante a homologação do laboratório. Os retornos de erro e trilhas exportadas são fictícios.

## Etapa 2 — Consulta do catálogo real (somente leitura)

Abra `http://127.0.0.1:8000/tools/commerce-ai/consulta.html` no checkout local da branch.
A tela só aceita execução local e um token temporário **de usuário autenticado** do ERP, fornecido
ao formulário local pelo administrador. Não compartilhe o token em conversas, arquivos ou commits.
A chave publishable é lida do JavaScript estático existente, sem executá-lo. O token não é salvo,
nem exportado, e a página não cria sessão, faz refresh ou chama rotinas de sincronização.
O código usa GET direto ao PostgREST com a sessão do usuário; respeita as RLS existentes. Nenhuma
chave de serviço, RPC, Edge Function, mutation ou API de marketplace é usada. A aba exibe a
consulta em memória; não há ligação com o simulador de decisões. Não use o formulário de teste
em páginas publicadas. Não incluímos dados de produção no repositório.

Fontes: canais de venda, anúncios × produtos, produtos vinculados, catálogo ML, painel ML semanal
(últimos 14 dias), estoque Full e fotos Shopee (últimos 3 dias). Filtros por conta, projeções
de colunas, paginação e limite de páginas reduzem a carga. Dados truncados ou falhas são
sinalizados, não considerados completos; fonte vazia pode ser efeito das RLS. Métricas têm
granularidade explícita, estado cadastral e remoto são separados, e preços agregados não
preenchem preço de variação. Preço, estoque e situação carregam datas próprias. Não inventa
custos, prazo ou estoque físico. Esta etapa não é uma auditoria dos dados em tempo real.
Testes: `node --test tools/commerce-ai/*.test.mjs`. A execução autenticada real e o escopo efetivo
das RLS devem ser confirmados antes de liberar qualquer uso operacional. Nenhuma migração necessária.

### Proteções de qualidade após validar estrutura real
O painel distingue a semana corrente no fuso de São Paulo e a data de atualização
das métricas do ML, mesmo quando o catálogo tem leitura recente. Na Shopee, uma
foto anterior à última foto da conta não confirma a situação atual, e reduções no
contador de visitas geram pendência, sem transformar a diferença em visitas válidas.
As fontes consultadas e suas políticas RLS foram conferidas por SQL de leitura; a
sessão autenticada do frontend ainda precisa ser homologada. Não incluímos nenhum
resultado comercial real no Git.
