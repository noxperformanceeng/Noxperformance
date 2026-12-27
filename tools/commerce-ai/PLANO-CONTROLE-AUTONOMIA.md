# Controle de autonomia — etapa 13 (laboratório)

## Escopo

A nova porta `autonomia.mjs` avalia permissões e condições com **negação
por padrão**, sem executor, credenciais, rede, APIs de marketplaces,
alterações em produção, autorização real ou integração de escrita.
A interface local `autonomia-demo.html` usa somente identidades fictícias.
O diário SQLite do laboratório é separado dos dados reais e da homologação
contínua. O calendário e a auditoria fictícios existentes são relidos no
servidor sob a mesma transação. Todas as rotinas antigas continuam
simulações sem execução; a nova porta não intercepta seus fluxos
ilustrativos, e deverá ser obrigatória e única antes de existir qualquer
executor ou fluxo real. Nenhum grant real foi concedido.

## Níveis propostos (limites ilustrativos)

| Nível | Capacidade |
| --- | --- |
| N0 Observação | Leitura autorizada, sem proposta ou alteração. |
| N1 Recomendação | Emitir orientação não executável. |
| N2 Rotina interna | Simular pendência interna, sem notificar ninguém. |
| N3 Supervisionada | Simular proposta aprovada por papel(s) exigido(s). |
| N4 Proteção condicionada | Somente proteção previamente autorizada e com condição comprovada; nunca autorização irrestrita. |

A permissão é concedida por **empresa + canal + agente + ação**, com nível
máximo da matriz. O pedido é por anúncio/variação exatos e do conjunto
fictício. Não existe grant global implícito nem transferência de permissão
entre empresas, canais ou agentes. Apenas diretor fictício muda nível,
cenário e retoma. Mudança de política, cenário ou parada invalida todas as
solicitações abertas (decisão conservadora para homologar). Nenhum agente
promove a si próprio. Níveis e limites ainda não são política aprovada
da empresa; a produção segue sem escrita.

| Ação | Quem propõe | Nível mínimo / máximo | Aprovação e condição |
| --- | --- | --- | --- |
| Consultar | Especialista | N0 / N4 | Sem aprovação no laboratório. |
| Recomendar | Especialista | N1 / N4 | Sem aprovação; não executa. |
| Criar pendência | Áreas funcionais | N2 / N4 | Simulação interna, até 10 por conta/dia. |
| Pausar anúncio | Operação | N3 / N4 | Operador em N3; N4 só risco comprovado e ausência de exceção operacional. |
| Alterar prazo | Operação | N3 / N4 | N4 só aumento até 2 dias e prazo seguro confirmado. |
| Alterar estoque | Operação | N3 / N4 | N4 só redução protetiva, jamais acima do saldo físico. |
| Reativar | Operação | N3 / N3 | Diretor e capacidade/estoque confirmados; sem exceção. |
| Alterar preço | Rentabilidade | N3 / N3 | Financeiro + diretor, margem/perfil por CNPJ validados e intervalo de 7 dias. |
| Promoção | Rentabilidade | N3 / N3 | Financeiro + diretor; perfil próprio de promoção. |
| ADS | Comercial | N3 / N3 | Financeiro + diretor previstos; bloqueado até orçamento e atribuição/contribuição incremental homologados. |

Qualquer ação não cadastrada (resposta automática, cancelamento de pedido,
transferência financeira etc.) bloqueada. Durante férias/feriados/paralisação,
somente proposta protetiva permitida pelas regras operacionais, com
operador + diretor e revalidação; preço, promoção, reativação e aumento
de exposição são bloqueados. A exceção nunca libera a operação por conta
própria. As regras de decisão e de rentabilidade anteriores são chamadas
para validar propostas. O preço do exemplo usa perfil financeiro
**explicitamente fictício**, por CNPJ, com taxas e cálculos artificiais;
não há custo real homologado. ADS fica bloqueado mesmo com nível concedido.

## Caminho de revisão

1. O agente apresenta pedido com escopo, ação, valor e justificativa.
2. A porta verifica nível, matriz, estado do calendário, cadastro, capacidade,
   dados recentes, auditoria crítica e validação especializada. Uma falha
   impede a proposta; não pede aprovação para contornar evidência ausente.
3. Solicitação elegível guarda assinatura do contexto e revisão da política,
   papéis exigidos, validade de 30 minutos e estado. Não duplica solicitação
   aberta para o mesmo anúncio/variação. Um papel não aprova duas vezes.
   Controle financeiro exige dois papéis distintos **simulados**, não
   autenticação de duas pessoas reais.
4. Na resposta, reavalia escopo, regra, contexto, validade e papéis. Em caso
   de mudança, registra invalidação em vez de aprovar. Rejeição humana
   encerra a solicitação; não muda anúncio.
5. Antes da simulação final, revalida novamente. Só registra
   `simulada_sem_execucao`; `executada=false`, `executavel=false`.
   Não há token/capability de escrita, fila externa, operação remota ou
   confirmação de efeito. Repetição equivalente diária é bloqueada,
   e alterações simuladas de preço/promoção exigem intervalo de 7 dias.

A proteção N4 tem limite inicial de 3 simulações por conta/dia e 5 no
conjunto, dia civil de São Paulo. N3 não é substituto para contornar
bloqueio por risco ou dado inválido; exige papel humano. Os limites de
proteção e de pendências consideram apenas finalizações no laboratório,
não histórico real. A aprovação vence mesmo sem edição do contexto.

## Parada de emergência, rastreabilidade e uso

Parada global ou por empresa/canal interrompe recomendações, tarefas e
propostas naquela abrangência; consultas observadoras podem continuar.
Qualquer papel humano fictício pode parar; apenas diretor pode confirmar
retomada explícita, com justificativa. Remover parada global não remove
as paradas de contas. Uma retomada nunca restaura permissões ou aprovações
antigas; nova solicitação é exigida. A memória persistente local usa
transação, versão otimista e chave idempotente de requisição. Histórico
append-only de permissões, solicitações e respostas/invalidações; recusas
de comandos válidos são registradas com hash da entrada, motivos de
recusa e ID, sem guardar seus payloads. Falhas de transporte/versão
ou requisições malformadas não são o diário de recusas. Não é sistema
de autenticação, integridade inviolável ou controle de acesso de produção.

Abra a página `autonomia-demo.html` pelo servidor de laboratório
(`node tools/commerce-ai/servidor-memoria.mjs`, local porta 8765).
Selecione conta, papel diretor, agente/ação e nível; informe justificativa;
conceda permissão. Registre cenário fictício se desejar. Solicite como
agente, aprove com papel requerido ou rejeite; revalide e simule.
Use botão de parada e repita para verificar bloqueios. Os resultados
ficam no SQLite fictício local. Não conecte a página a uma sessão real.
O estado do diretor executivo continua separado; futura integração
deverá mostrar somente solicitações elegíveis de diretoria.

## Antes de ativar

- Homologar critérios e limites por operação, condições de estoque/capacidade,
  cooldown real, cálculo, calendário de cada conta e risco de falhas.
  Revisão independente não equivale a autonomia concedida.
- Projetar autenticação dos atores, RBAC/RLS por CNPJ, segregação efetiva
  de pessoas, política versionada e assinada, trilha auditável e credencial
  de execução mínima diferente da observadora. Não confiar em papéis
  vindos do cliente ou na identidade manual.
- Integrar dados reais e resultados de homologação contínua. Testar
  conflito entre regras, filas, quotas e competição de agentes por alvo.
  Revalidar estado real imediatamente antes de qualquer ação, sob reserva
  transacional do orçamento/limite, com idempotência por comando, confirmação
  remota, verificação de resultado, tratamento de resultado incerto
  e plano de recuperação. Uma parada deverá bloquear todos os executores.
- Testar em ambiente separado, com nenhuma escrita real até aprovação
  explícita. Não liberar N4 automaticamente por decurso de tempo, número
  de pareceres ou concordância com um funcionário. Aprovação prévia de
  política por direção e validação de evidência obrigatórias; finanças
  permanecem supervisionadas.
