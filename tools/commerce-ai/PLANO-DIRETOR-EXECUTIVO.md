# Diretor executivo NOX — etapa 10

## Finalidade

Uma fila executiva curta, orientada a exceção: receber resultados dos
especialistas, separar trabalho operacional de decisão da direção e tornar
visíveis os bloqueios. Não é um executor, LLM autônomo, rotina agendada,
substituto do ERP ou aprovação geral de mudanças. Não presume que o
operador, uma aprovação anterior ou o próprio agente esteja correto.

## Entradas e regras

| Entrada | Tratamento |
| --- | --- |
| Operação / decisões | Calendário: retomada prevista vencida vai à direção para confirmação; sem liberar bloqueios. Propostas operacionais reservadas ao diretor só entram com evidência recente e contexto consistente, sem conflito crítico de auditoria no canal. |
| Observador e memória | Divergências vão a aprendizado/marketplace, não são prova de erro; decisões encerradas não revisadas ficam com especialistas. Não converte aprovação em regra nem resultado hipotético em resultado real. |
| Inteligência comercial | Sinais de crescimento, conversão e ADS viram investigação. Preserva bloqueios e não soma potencial de vendas ou lucro. |
| Rentabilidade | Custo global de referência nunca libera preço; toda proposta financeira do laboratório volta para revalidação especializada. |
| Custos industriais | Evidências/candidatos precisam revisão; nunca são custo homologado. |
| Auditoria | Pendências normais ficam na área; críticas atrasadas ou reincidentes no diário local são escaladas por área/empresa/conta. Incerteza não é normalidade. |

A síntese de consulta real recebe os objetos retornados pelos módulos
existentes no navegador. Apenas GET da leitura original, não chama APIs
adicionais nem copia resultados à memória simulada. Não há fila autenticada
ou tempos de tratamento reais: **nenhuma decisão operacional real é
autorizada ou encaminhada**. A página do laboratório recebe a memória
operacional, calendário, observações e fila de auditoria locais; comercial,
rentabilidade e industrial aparecem como não consultados quando ausentes.
Não mistura dados reais e fictícios. Quebras por conta/empresa são preservadas
quando a fonte as informa; empresa desconhecida permanece não especificada.
Contagens por regra/frente podem se sobrepor; triagem básica do observador
não duplica auditoria quando esta já está disponível.

## Fila de direção

P1: impasse crítico ou retomada pendente. P2: proposta operacional fictícia
reservada ao diretor. Limites preliminares: máximo de três cartões por vez,
com número adicional visível; SLA da auditoria + 24 h de atraso ou duas
ocorrências para escalar; evidência de proposta até 24 h. Ordenação por
prioridade e chave estável, sem ranking artificial de impacto financeiro.

Cada cartão tem situação, pergunta, recomendação e alternativa, com
botões fictícios de priorizar investigação ou devolver à área (justificativa
obrigatória na devolução). Não autoriza mudança de preço, ADS, promoção,
estoque, prazo, anúncio nem encerramento de exceção/tarefa. O registro de
orientação não é despacho nem execução de tarefa. Encerrar tarefa e
confirmar retomada continuam nos módulos respectivos, conforme guardas.

O diário local SQLite é append-only, com identificador idempotente. Antes
de gravar, o servidor recalcula a fila sob transação, valida escolha e
assinatura da evidência, recusa item obsoleto ou já respondido. Orientações
iguais suprimem o cartão por 24 h, sem remover o problema; evidência alterada
ou impasse persistente volta à fila. Papel local é fictício, não login real.
A interface de exemplo é somente leitura e não grava diretrizes.

## Uso e limites

- Abra `diretor-demo.html` pelo servidor de laboratório. Veja exemplo
  fictício ou alimente memória e auditoria pelos módulos existentes.
- Abra `consulta.html` para síntese real, com diagnósticos opcionais.
  Nenhum resultado real é persistido ou transmitido pelo coordenador.
- Não há integração de escrita, notificação, execução automática, CI/deploy,
  migração no Supabase ou autorização real. A etapa foi testada localmente
  por testes automatizados, sem sessão autenticada de produção.

## Próxima homologação

1. Aprovar limites, escalonamentos, autoridade por tipo de ação/valor,
   prazo de resposta e periodicidade; até então, não usar os limites em produção.
2. Definir titulares e substitutos por CNPJ com identidade autenticada,
   acesso mínimo, RLS, revisão da qualidade das fontes e evidência de resultado.
3. Ambiente isolado de homologação: conectar dados reais minimizados em
   leitura, validar calendários (incluindo férias Shopee), recorrência,
   histórico, custos por CNPJ e logs, sem executar operações.
4. Conectar fila de tarefas existente onde autorizado, com outbox,
   confirmação idempotente, revalidação dos especialistas imediatamente
   antes da execução e modo de parada geral. Notificações externas só
   após aprovação. Para Paulo, resumo objetivo de exceções com decisão
   recomendada, alternativa, impacto quando demonstrado e prazo; sem
   alertas rotineiros nem urgência inventada.
