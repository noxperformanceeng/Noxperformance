# NOX Commerce AI — etapa 1: laboratório de decisões

Área isolada de desenvolvimento. Não usa as credenciais do ERP, Supabase, APIs externas,
dados reais, menu oficial ou arquivos de produção. Nenhum executor está implementado.
Os limites numéricos são exemplos de teste, não políticas comerciais aprovadas.

## Rodar localmente

Na raiz do repositório, com Node.js 24 ou superior: `node tools/commerce-ai/servidor-memoria.mjs`.
Abra `http://127.0.0.1:8765/tools/commerce-ai/`.
Testes: `node --test tools/commerce-ai/*.test.mjs`.

A interface simula três anúncios/contas fictícios. O histórico é persistido em SQLite local, fora do repositório, e pode ser exportado como JSON. O seletor de papel não representa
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

## Etapa 3 — Exceções e calendário operacional
No laboratório, o papel fictício **diretor** registra férias/modo férias, feriados,
paralisações e atrasos de produção, com motivo e datas civis de São Paulo. A abrangência
pode ser toda a operação, uma conta de venda ou um SKU. O término previsto não libera
ações automaticamente: quando vencido, permanece em retomada pendente até confirmação.
Uma programação futura pode ser cancelada com justificativa. Eventos encerrados ficam
no histórico da sessão e no JSON de teste. Nenhum evento comercial real é cadastrado nesta branch.

Durante uma exceção vigente, o simulador bloqueia alteração de preço, promoção,
reativação, aumento de estoque ou ADS e redução de prazo. Apenas propostas protetivas
(pausa, redução de estoque/ADS, extensão de prazo) podem passar à aprovação do diretor,
desde que também respeitem as validações anteriores. Os limites são provisórios, não
autorização para execução. Exceções sobrepostas são cumulativas; SKU desconhecido
com exceção SKU vigente é tratado como contexto insuficiente. A aprovação reavalia
o calendário: se tiver mudado, rejeite a proposta antiga e elabore outra.

Caso uma proposta de preço/ADS/promoção informe uma janela de análise, o motor impede
usar períodos afetados por exceções como base da otimização. A confirmação de retomada
não apaga o histórico anterior, inclusive o dia civil do retorno. Decisões protetivas
manuais sem janela continuam possíveis. O painel mostra se uma janela cruza exceções.
A análise não presume que as métricas de uma conta normal sejam completas ou corretas.

O calendário é somente memória local e não está ligado ao painel de dados reais nem
às contas reais. A próxima integração deve centralizar eventos e trilha com autorização
do servidor, associar os escopos às chaves reais do ERP, exigir calendário confiável na
validação antes de executar e avaliar a recuperação das métricas. Não há executor nem
alterações no Supabase nesta etapa.


## Memória operacional e aprendizado — laboratório persistente

- O diário em SQLite (`~/.nox-commerce-ai/laboratorio.sqlite`) retém decisões, exceções, revisões e comparações após reiniciar. Cada registro é anexado; alteração ou exclusão por operações normais do diário é bloqueada. O arquivo local não é inviolável; faça backup sob controle da equipe.
- A versão da memória impede sobrescrever alterações de outra janela. O servidor aceita somente demonstrações, no loopback; não é um serviço autenticado multiusuário.
- Finalize a decisão por rejeição ou arquivamento sem execução. O diretor fictício registra uma orientação validada, corrigida ou descartada e justificativa. A revisão mais recente governa a recuperação, sem apagar anteriores.
- O painel recupera até cinco orientações pelo mesmo canal + SKU + ação. Nenhuma orientação altera políticas ou habilita uma ação. Uma aprovação humana não prova eficácia.
- Uma comparação **hipotética** pode ser registrada após arquivamento/revisão, com janelas de duração igual, amostras, fonte e limitações. Exceções bloqueiam comparabilidade. Não há execução real, validação causal, treinamento de modelo ou ingestão de dados comerciais neste laboratório.
- O modo estático não registra memória. O painel separado de leitura real continua sem conexão com a memória e pode ser aberto pelo servidor Python descrito na etapa de leitura; não copie dados reais para este laboratório.

Projeto de centralização (não aplicado): [MODELO-MEMORIA-SUPABASE.md](./MODELO-MEMORIA-SUPABASE.md).

## Etapa 5 — Observador independente e captura de intenções

A tela do laboratório abre no modo observador por padrão. Ao enviar uma intenção
(inclusive manter, ou uma tentativa que não seria aprovada), o servidor local
gera a recomendação com dados artificiais e regras versionadas **sem receber a
intenção humana no motor**; só depois compara. Não cria proposta operacional
no modo observador. Em modo supervisionado ou simulador, a mesma captura antecede
a validação da proposta existente. O diário `observacoes` no SQLite é append-only,
separado do diário das decisões, com ID idempotente e versão de memória conferida.
A interface lista até 100 recentes (mostra as dez últimas); não captura o Caio real.

A análise independente pode propor manter, investigar cadastro, atualização,
calendário, conversão, ADS ou capacidade; sinaliza risco de estoque confirmado.
Não define novos preços, verbas ou promoções. Férias, amostra insuficiente,
métricas inválidas e ausência de custos impedem conclusões correspondentes.
A concordância não é acerto; a divergência não é erro. Sem resultados reais não
há prova de superioridade nem aprendizado automático de políticas.

A consulta real separada agora resume prioridades por conta, com contagens de
pendências cadastrais, sincronização e métricas, até cinco exemplos por conta.
As contagens podem se sobrepor; a consulta não foi executada nesta etapa e não
envia dados para o diário. O histórico curto atual não habilita recomendações
financeiras. Nenhum endpoint novo é exposto fora do loopback.
Veja [PLANO-CAPTURA-E-VALIDACAO.md](./PLANO-CAPTURA-E-VALIDACAO.md) para contrato
da futura captura autenticada e critérios objetivos de avaliação (margem e risco).

## Etapa 6 — inteligência comercial em modo observador

Abra `comercial-demo.html` a partir do laboratório para ver seis cenários fictícios.
Na consulta local real, a opção adicional (desmarcada por padrão) "Incluir inteligência
comercial" lê oito semanas **fechadas** do Mercado Livre, em dois blocos de quatro por
conta, e 56 dias fechados de ADS por conta Shopee. Mantém o limite de páginas, filtros
explícitos, GET e token autenticado temporário, sem serviço privilegiado. Falhas ou
truncamento bloqueiam a análise daquela conta; ausência de linhas não vira zero.
A estrutura de `ml_anuncio_semana` e `shopee_ads_dia` foi conferida por consulta
somente de metadados no Supabase; RLS habilitada e SELECT do papel authenticated
constatados, mas escopo efetivo e métricas ainda precisam de homologação com sessões
autorizadas. Não foram lidos dados comerciais reais para esta etapa.

- Crescimento: queda de tráfego com queda de unidades e taxa relativamente estável;
  demanda em evolução sem aumento equivalente de visitas. Investigar visibilidade,
  disponibilidade e capacidade, sem presumir causa.
- Conversão: comparar unidades vendidas por visita (não conversão única de comprador).
  Detectar taxa em queda ou ausência de unidades em amostra suficiente. O cenário
  aritmético de unidades à taxa anterior é hipotético; não é previsão ou faturamento.
- ADS: identificar gasto sem receita atribuída, ACOS acima da referência, eficiência que
  justifica investigar expansão. Diferença para ACOS de referência não é economia;
  atribuição não implica incrementalidade. Sem custo/margem homologados, nenhum
  orçamento, alteração de preço, promoção ou ganho de lucro recomendado.
- A Shopee tem ADS diário em nível de conta. Exigir 56 dias únicos, atualizados após
  fechamento e válidos; não repartir gasto/receita por item. O significado de receita
  atribuída precisa ser confirmado. Não calcular conversão nem crescimento de itens
  a partir de contadores acumulados (férias/reset/anomalia). Confirmar calendário
  da Shopee, inclusive o modo férias relatado por Paulo.
- O histórico ML é por anúncio; agrupa variações uma única vez, bloqueia vínculo,
  estado, semana ausente/duplicada/negativa/parcial ou histórico não ativo. A data de
  atualização posterior ao fechamento é um critério conservador a homologar com a
  sincronização real: pode bloquear dados válidos se a coleta não funcionar assim.
  Exceção conhecida na janela ou presente bloqueia o grupo. Calendário não validado
  deixa sinais exclusivamente provisórios, não recomendações operacionais.
- Até três prioridades por frente e por conta, ordenadas por severidade e magnitude
  descritiva dentro da frente. Não somar sinais como potencial financeiro ou consolidar
  CNPJs. Sem sinal não significa desempenho ótimo.

Limites ilustrativos e versionados em `POLITICA_COMERCIAL`: 500 visitas por janela,
10 unidades de referência, variação relativa de 20%, 0,5 unidade por 100 visitas
de diferença mínima na taxa, R$50 de gasto ADS, referência interna ACOS 2% / tolerância
2,5% e ROAS 30. Não são políticas de execução aprovadas; não há integração de escrita,
LLM, treinamento ou promessa de aumento de faturamento. A consulta real permanece
somente na aba local, sem enviar ou persistir resultados no laboratório.

## Etapa 7 — agente de rentabilidade e precificação

Em `rentabilidade-demo.html`, calcule o mesmo SKU em duas empresas fictícias
com custos e despesas distintos, normal ou promoção, preço e margem-alvo
editáveis. O núcleo `rentabilidade.mjs` calcula contribuição projetada,
equilíbrio, preço para a meta e limite de ADS por unidade, exclusivamente
com componentes, identidade e vigência validados. Faixas de tarifa são
tratadas separadamente; ausência de custo, imposto ou taxa não vira zero.
O contrato separado de realizado recebe linhas conciliadas e não agrega
CNPJs ou duplicatas. Tudo é não executável. Os valores da demonstração e
limites são artificiais, não taxas reais, cálculos fiscais nem políticas aprovadas.

Na consulta real local, marque a opção adicional de cobertura de custos. O
sistema identifica empresa e regime cadastrado, referências positivas datadas,
ausências e indisponibilidade por linha de anúncio. Nenhum preço é liberado
com base no custo global de referência. As consultas usam GET autenticado,
filtro explícito dos IDs existentes, sem guardar resultados no laboratório.
As fontes reais foram conferidas em leitura de metadados; o adaptador foi
testado com respostas fictícias, não com sessão autenticada de produção.
Ver [PLANO-CUSTOS-E-PRECIFICACAO.md](./PLANO-CUSTOS-E-PRECIFICACAO.md).

## Etapa 8 — formação automática de custos industriais

Abra `custos-industriais-demo.html` no servidor local. Simula um intake com
submontagem, tubo consumido em mm e comprado em m, perdas de rendimento,
mão de obra, energia variável, serviço terceirizado e embalagem. Alterna entre
duas empresas fictícias: fabricação e transferência documentada.
`custos-industriais.mjs` calcula candidato por empresa e SKU com composição
recursiva e fontes revisadas, valida duplicatas, ciclos, opcionais, unidade,
perdas, conciliação e operações. Perfil candidato sempre fica não validado
para preço; a aprovação exige futura integração de revisão no servidor.
Não representa cálculo de estoque/CMV real nem custo de absorção.

Na consulta local, informe opcionalmente ID interno de produto vinculado
para diagnóstico de estrutura e recebimentos. O adaptador reúne candidatos
com dupla evidência de empresa (NF de entrada + pedido), não presume que
produto/estoque/ordem pertença a um CNPJ sem vínculo documentado. Escopo
limitado e somente GET. A estrutura e vínculos foram investigados por leitura
de metadados e consulta agregada; o fluxo autenticado foi testado apenas com
dados fictícios. Não há leitura de folha de pagamento ou escrita em produção.
Veja [PLANO-CUSTO-INDUSTRIAL.md](./PLANO-CUSTO-INDUSTRIAL.md).

## Etapa 9 — auditoria e qualidade de dados

`auditoria.mjs` identifica inconsistências e lacunas de evidência por escopo
e agrupa falhas por área funcional. A consulta real pode incluir diagnóstico
adicional de encargos, competências fiscais e eventos antigos do ML, somente
GET e sem persistir resultados ou enviar tarefas. Em `auditoria-demo.html`,
a fila fictícia persistente no laboratório encaminha por área, deduplica,
acompanha prazos, registra tratamento, exige nova leitura para encerrar
e reabre recorrências. Não há vinculação a funcionários, comunicação ou
integração de escrita. Veja [PLANO-AUDITORIA-QUALIDADE.md](./PLANO-AUDITORIA-QUALIDADE.md).

## Etapa 10 — diretor executivo

`diretor.mjs` coordena os resultados de leitura dos agentes existentes:
operação, observador, memória, inteligência comercial, rentabilidade,
custos industriais e auditoria. A consulta real inclui uma síntese no
navegador, sem persistência; a página `diretor-demo.html` agrupa impasses
fictícios, mantém até três decisões visíveis e permite registrar orientação
simulada de priorização/devolução no diário SQLite local. Contexto alterado
invalida orientação anterior, de modo que uma resposta não encerra tarefas
nem libera ações. Propostas financeiras voltam aos especialistas, e dados
faltantes não são tratados como aprovação. Nenhuma notificação real.
Veja [PLANO-DIRETOR-EXECUTIVO.md](./PLANO-DIRETOR-EXECUTIVO.md).

## Etapa 11 — ambiente de homologação observadora

Inicie `node tools/commerce-ai/servidor-homologacao.mjs` e abra
`http://127.0.0.1:8766/`. Servidor separado, exclusivamente GET, sem acesso
à memória fictícia nem à escrita em produção. A página usa sessão autorizada
temporária do ERP e chave publishable, exige escopo exato dos três canais,
consulta especialidades em modo observador, mostra cobertura e bloqueios e
permite avaliar achados de forma independente na memória da aba. Não há
login ou coleta recorrente automática nem persistência de dados e avaliações
reais. A leitura SQL de amostra real foi testada; o fluxo REST foi testado
com mocks e requer sessão real na homologação. Veja
[PLANO-HOMOLOGACAO-OBSERVADORA.md](./PLANO-HOMOLOGACAO-OBSERVADORA.md).

## Etapa 12 — homologação contínua

`rodar-homologacao-continua.mjs` oferece init/once/daemon/report/findings/
review/purge locais com papel dedicado `nox_observer_readonly`, atestado
vigente de escopo e privilégios, token de vida curta, coleta GET limitada
uma vez ao dia (daemon após 8h São Paulo) e histórico SQLite cifrado,
retenção de 90 dias, resumo móvel de 28 dias e pareceres independentes.
A identidade real, emissão/renovação do token e instalação do agendamento
não foram realizadas. Não habilita escrita ou autonomia. Veja
[PLANO-HOMOLOGACAO-CONTINUA.md](./PLANO-HOMOLOGACAO-CONTINUA.md).

## Etapa 13 — controle de autonomia

`autonomia.mjs` adiciona política por empresa/conta/agente/ação, cinco
níveis, negação por padrão, aprovação fictícia por papel, proteção
condicionada, limites iniciais, parada global/por conta e revalidação
de toda solicitação. `autonomia-demo.html` no servidor de laboratório
usa diário SQLite append-only, recusa repetição, invalida autorizações
vencidas ou modificadas e simula sem executar. Nenhuma ação real, nenhum
grant, nenhum executor ou autenticação de produção. Os módulos antigos
permanecem simulações; a porta deverá ser obrigatória na futura execução.
Veja [PLANO-CONTROLE-AUTONOMIA.md](./PLANO-CONTROLE-AUTONOMIA.md).

## Gestão de composição, vínculos e recados (homologação)
- Consulta real (servidor GET em 8766): `/disponibilidade.html` inclui revisão de anúncio/variação e multiplicador, candidatos por SKU entre fichas ativas visíveis e alertas sobre dados incompletos; nenhuma associação automática.
- Laboratório local (servidor SQLite em 8765): `/tools/commerce-ai/kits-demo.html` executa o ciclo rascunho → revisão Engenharia → vínculo Comercial → falta fictícia → recado simulado → previsão → reavaliação → reposição observada. Papéis fictícios, sem autenticação ERP, envio ou API de escrita. A memória persistente não recebe os dados da consulta real.
- Consulte `PLANO-KITS-E-RECADOS.md` para condições de liberação.

## PCP inteligente
`http://127.0.0.1:8766/pcp.html` — simulador e consulta observadora dos últimos 56 dias completos, demanda bruta por CNPJ, estruturas, consumo registrado, saldo global, mínimo, lead time, compras e OP. Risco e prévia de pendência sem ação/recado real. Consulte `PLANO-PCP-INTELIGENTE.md` para limites e portões de homologação.

## Parametrização inteligente industrial
`http://127.0.0.1:8766/parametrizacao.html` — histórico de 180 dias, ciclos conciliados por fornecedor/CNPJ, consumo físico e parâmetros candidatos para revisão. Consulte `PLANO-PARAMETRIZACAO-INDUSTRIAL.md`. Somente leitura.
Triagem das planilhas legadas, opcional e local: `python analisar-planilhas-kits.py arquivo.xlsx` (requer openpyxl). A opção `--codigos` retorna candidatos para cruzamento autorizado, não associa componentes aos kits. Sem upload ou alteração do arquivo.

## Fichas técnicas digitais
`http://127.0.0.1:8766/fichas-revisao.html` abre lote privado de propostas JSON e exporta histórico de revisão local, sem gravação no ERP. Para gerar propostas a partir das duas planilhas, use `fichas-digitais.py` e snapshot cadastral autorizado. Veja `PLANO-FICHAS-DIGITAIS.md`. Planilhas originais, snapshot e lote real ficam privados e não são versionados no GitHub.

## Validação inteligente das fichas
`http://127.0.0.1:8766/validacao-fichas.html` — carregue o lote privado de fichas para cruzar evidências, identificar candidatos, filtrar pendências por equipe e exportar prévias agrupadas de recados. Nenhuma aprovação, gravação ou envio; consulte `PLANO-VALIDACAO-FICHAS.md`.

## Engenharia de produto
`http://127.0.0.1:8766/engenharia.html` — revisão técnica observadora, rastreamento reverso de componentes e fichas, impactos por evidência e propostas de encaminhamento aos especialistas, pareceres locais exportáveis. Consulte `PLANO-ENGENHARIA-PRODUTO.md`. Sem edição da estrutura ou recados reais.

## Desenvolvimento e lançamentos
`http://127.0.0.1:8766/lancamentos.html` — carteira local versionada, etapas e evidências, dependências, próximas pendências, custos e preços por empresa, anúncios por conta, encaminhamentos simulados e importação/exportação. Veja `PLANO-LANCAMENTOS.md` e `PLANO-IMPLANTACAO-PRIORIDADES.md` antes de promover qualquer parte para uso real.

## Duas frentes de implantação
- `http://127.0.0.1:8766/composicao-custos.html` — central de composição e custos unitários por empresa, referências privadas, recálculo direto, revisão de dependências e histórico local. Veja `PLANO-CENTRAL-COMPOSICAO-CUSTOS.md`.
- `http://127.0.0.1:8766/cobertura-marketplaces.html` — matriz por conta, testes versus ocorrências, cobertura declarada e laboratório de lacunas com contas fictícias. Veja `PLANO-COBERTURA-OPERACIONAL.md`. Nenhuma API de escrita nova.
