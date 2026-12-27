# Observador independente — contrato de integração e avaliação

**Não implantado.** Nenhum código do ERP oficial, banco de produção ou loja é alterado nesta etapa.

## Duas trilhas, sem modelo de imitação

1. O motor independente recebe snapshot datado, identidade conta/CNPJ/anúncio/variação/SKU, fontes, qualidade, versão das regras, calendário, custos e capacidade. Não recebe a escolha, justificativa, revisões humanas ou frequência das ações enquanto formula recomendações. Pode recomendar não agir ou abster-se. A versão congelada deve preceder a exposição da sugestão ao operador.
2. A captura da decisão humana registra intenção (inclusive manter, recusar, tentativa bloqueada), justificativa, contexto, identidade autenticada no servidor e correlação com a recomendação congelada. Nem Caio, nem Paulo, nem o agente são rótulos de verdade. Nenhuma frequência, aprovação ou coincidência aumenta sozinha a autoridade de uma regra.
3. Divergência abre investigação; concordância não demonstra acerto. Resultado confirmado e julgamento técnico posterior ficam separados. Orientações da memória são hipóteses contextualizadas, não regras de treinamento. Um resultado melhor em uma janela não autoriza alterações automáticas.
4. Desempenho comercial e risco, não proximidade com as escolhas do Caio, são o objetivo. O motor deve explicitar alternativa conservadora, evidência disponível e o que falta.

## Captura futura no ERP (a validar)

- Inventariar, no código e no banco, pontos de decisão e de execução para pausa, reativação, estoque, prazo, ADS, preço, promoção e decisão de manter. Verificar quais hoje são feitos diretamente nos marketplaces; sem log confiável, não atribuir autoria pelo estado observado.
- Reaproveitar eventos de auditoria já existentes se completos; caso contrário, projetar evento server-side no mesmo fluxo de autorização. Depois de homologar, registrar um evento privado append-only de intenção com ID idempotente, hora do servidor, usuário autenticado, empresa/conta autorizada e snapshot **anterior**. Não capturar teclado, tela, senha ou conversa privada.
- Registrar transição separada: bloqueada, aprovada, rejeitada, enviada, falhou, confirmada por releitura ou revertida. Identificar quem tomou a decisão e quem executou; jamais tratar intenção ou aprovação como venda, alteração confirmada ou fato causal.
- A coleta real não deve fazer chamadas de escrita nas lojas nem mudar permissões. Se não houver trilha existente, será preciso implementar uma integração revisada em ambiente de homologação; obter a autorização de Paulo antes de qualquer alteração de produção.
- O laboratório implementa apenas o contrato de intenção fictícia, captura automática ao submeter a intenção, geração independente e persistência com idempotência. O piloto real precisa de autenticação, RLS, permissão por conta, retenção, e isolamento de CNPJs. A triagem real existente apenas lê as fontes já sincronizadas e processa localmente os problemas de qualidade; não identifica ações de Caio.

## Critérios para superar a operação atual

Registrar uma linha de base por conta, produto, tipo de decisão e período de 4–8 semanas comparável, com dados auditados. Usar contribuição líquida incremental (receita menos custos variáveis, tributos/tarifas, frete, publicidade, devoluções e cancelamentos) como objetivo primário, conforme metodologia financeira validada. Enquanto custos não estiverem completos, não afirmar aumento de lucro nem liberar otimizações de preço, ADS ou promoção. Acompanhar faturamento, pedidos, conversão e estoque, sem deixar deteriorar reputação, atrasos, cancelamentos, reclamações ou margem. Taxa de divergência e taxa de abstenção são diagnóstico do motor, não pontuação de competência.

Antes de liberar ações, desenhar comparações prospectivas com atribuição prévia de grupos comparáveis e controle de alterações simultâneas, sazonalidade, férias, estoque e retorno de anúncios. Evitar duas estratégias concorrendo no mesmo anúncio e contaminação entre contas. Definir amostra, duração, métricas, limites de perda, reversão e revisão humana antes do piloto. Não inventar uma economia contrafactual se a recomendação não foi executada; observação em modo sombra indica hipóteses, não superioridade causal. Medir contribuição por unidade de exposição/janela e total, com volume e guardrails comparáveis; registrar incerteza e resultados desfavoráveis. Sem evidência suficiente, a decisão é continuar em observador.

## Resumo executivo futuro

Somente exceções acionáveis: problema, evidência, impacto estimável (ou desconhecido), alternativa recomendada, risco, aprovação necessária. Consolidar por conta, sem repetir ocorrências. Sem ranking pessoal de Caio; avaliar processos e resultados. Paulo recebe apenas decisões que exigem sua atenção, não listas diárias de métricas brutas.

Limites do motor atual: janela demonstrativa de 28–56 dias, ACOS de referência de 2,5% conforme guia interno relatado, mínimos ilustrativos de 500 visitas e 10 vendas. Não são limites operacionais aprovados; não fazem cálculo de ganho nem estimam causalidade. Regras determinísticas auditáveis, nenhum LLM treinado ou modelo de imitação. A consulta real atual ainda não fornece toda a janela, custos ou calendário validado; prioridades reais são de integridade dos dados.
