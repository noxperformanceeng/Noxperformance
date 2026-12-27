# Agente de auditoria e qualidade de dados — etapa 9

## Objetivo e isolamento

Transformar inconsistências em uma fila de tratamento por área, com evidência,
prioridade, prazo, histórico, nova verificação e reabertura. Modo observador:
a consulta real apenas lê; a fila persistente usa cenários fictícios e SQLite
local. Nenhuma escrita no Supabase, notificação, alteração de anúncios ou
criação de recados no ERP. Nenhuma rotina agendada em produção.

## Cobertura inicial

| Área funcional proposta | Verificações |
| --- | --- |
| Cadastro / Engenharia | Identidade conta/CNPJ, vínculo anúncio/variação × produto, SKU, produto inativo, duplicidade |
| Marketplace | Revisão cadastral, evidência de preço |
| TI / Integrações | Sincronização, métricas ausentes/anômalas, disponibilidade e filas antigas de eventos do ML |
| Custos / Engenharia + Financeiro | Referência de custo ausente, inválida ou antiga, custo não validado por empresa |
| Compras / Almoxarifado | Evidência insuficiente de origem industrial |
| Financeiro / Contabilidade | Classificação e revisão de encargos, pendências declaradas nas competências fiscais |

Cada regra tem chave estável por entidade e escopo (empresa, canal, anúncio,
variação, produto, fonte ou competência, conforme aplicável). Categorias
podem se sobrepor: total de pendências não equivale a total de produtos.
Encargos e fontes globais não são artificialmente atribuídos a um CNPJ.
Prioridades P1/P2/P3 e prazos corridos de 24/72/168 horas, referência de
custo com 90 dias e fila de eventos com 2 horas são propostas a homologar.
Não identificam causa-raiz, prejuízo financeiro ou dívida fiscal.

## Operação no laboratório

1. Abra `auditoria-demo.html` (servidor local do laboratório).
2. Rode uma varredura fictícia com pendências. Cada falha gera encaminhamento
   simulado para uma área funcional; varredura repetida não duplica a tarefa.
3. Inicie tratamento e solicite verificação com justificativa.
4. Rode o cenário parcial: falta de dados não encerra a tarefa.
5. Rode o cenário corrigido: apenas uma pendência em verificação, com resultado
   explícito OK no mesmo escopo, pode ser encerrada.
6. Rode novamente o cenário com falhas: uma recorrência reabre a pendência.

O diário SQLite local é append-only, registra versões, identificadores de
requisição e protege contra reenvios e concorrência. Não é autenticação
multiusuário, armazenamento de produção nem prova de identidade de quem
atuou. A interface de leitura real não grava tarefas neste diário.

## Consulta real

A auditoria básica reaproveita a leitura de anúncios. As opções adicionais
de custo e industrial expandem a cobertura quando escolhidas. A opção
auditoria complementar consulta encargos (identidade/classificação/revisão),
competências fiscais dos últimos 180 dias por empresa e eventos ML
não processados há mais de duas horas. Eventos são limitados à conta ML
com correspondência inequívoca de canal e usuário remoto; sem payloads
ou credenciais. Usa GET autenticado, paginação limitada e filtros explícitos.
Fonte vazia, indisponível ou escopo não comprovado não prova normalidade;
a ausência de pendência não certifica toda a base. O modo férias e demais
exceções operacionais continuam sob regras próprias: anomalias não autorizam
reativação, preço, anúncios ou ADS.

Os dados reais ficam na consulta local, sem persistência ou encaminhamento;
o adaptador adicional foi exercitado por testes mock, não por teste
end-to-end numa sessão autenticada real. Colunas e agregados foram
inspecionados em leitura no Supabase, sem alteração. Não é auditoria integral
do ERP: estoque, compras, produção, fiscal e finanças exigem ampliação de
cobertura e validação de semântica, permissões e histórico.

## Antes de ligar no ERP

- Homologar regras, severidades, SLA, férias e critérios de resolução com
  evidência verificável; nenhuma prática individual vira verdade automática.
- Confirmar papéis, titulares/substitutos ativos e permissões por CNPJ.
  O ERP já tem estruturas de recados, destinatários e checklist
  (`recados`, `recados_tarefas`, `usuarios`); verificar contratos,
  RLS e fluxo existente antes de integrar. Nenhum usuário real é
  associado automaticamente nesta etapa.
- Implementar serviço isolado com identidade autenticada, registro de
  regra/versão/evidência, chave idempotente e outbox transacional para
  notificação, rechecagem com leitura consistente e escalonamento após
  prazo, somente após aprovação expressa. Não excluir históricos.
- Homologar em ambiente separado com dados minimizados e permissões mínimas.
  Apresentar a Paulo apenas críticos, atrasados, reincidências e decisões
  que exijam sua intervenção; agrupar os demais por área.
