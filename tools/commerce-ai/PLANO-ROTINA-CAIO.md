# Prioridade: Caio operar pelo ERP

Decisão de Paulo: pausar a frente de composição/custos até a Central de Operações estar homologada para a rotina de marketplaces. Reaproveitar futuramente desenhos técnicos e dados do ERP. Nenhuma alteração no banco, permissões, funções, main, contas ou anúncios.

## Entrega da etapa

- Fila de trabalho por canal/CNPJ com os módulos nativos existentes; 11 famílias de rotas verificadas no código do ERP. A ordem começa pela reclamação que exige ação e atendimento, depois logística e anúncios/painéis.
- 11 contagens GET nas três contas (perguntas UNANSWERED, conversas aguardando, reclamações que atendem ao filtro de espera da tela, devoluções na etapa chegou). Consulta o mínimo de campos; exige sessão autorizada e valida a correspondência canal/empresa/plataforma. Contagem ausente não é zero, e a sessão pode enxergar subconjuntos pela RLS. Não há comprovação de atualização remota.
- Adaptador de atalhos nativos usa a permissão de leitura do contexto real do ERP. Somente perguntas têm filtro de conta confirmado pela URL; nas outras telas o operador deve confirmar a conta antes de executar qualquer tarefa. Chat pós-venda restrito não equivale a acesso integral ao chat.
- Não abrir telas transacionais a partir do laboratório: elas podem usar o projeto real, executar ações ou disparar sincronizações. O adaptador está preparado para integração nativa em homologação isolada, mas não foi instalado no menu nem ligado ao ERP publicado.
- O servidor de homologação aceita apenas GET. Não contém proxy, formulário de escrita, token persistido ou cópia de dados reais.

## Como testar
```sh
node tools/commerce-ai/servidor-homologacao.mjs
node --test tools/commerce-ai/rotina-marketplaces.test.mjs
```
Abrir http://127.0.0.1:8766/rotina-marketplaces.html e, somente com uma sessão de leitura autorizada e chave publishable, consultar a fila. As rotas aparecem identificadas, ainda bloqueadas. A consulta não executa funções ou altera dados.

## Próximas entregas — uma frente por vez
1. Homologar o perfil real de Caio e uma instância isolada sem credenciais de escrita das lojas reais. Instalar a rota nativa, usando iniciarTela(), ctx.pode e a navegação interna já existente; verificar direitos de ação individualmente, sem ampliá-los automaticamente. Testar as tarefas diárias já existentes.
2. Homologar anexos e resoluções de pós-venda não suportadas; pausa/reativação, estoque e prazo em contas de teste. Validar por conta, variação, canal, aprovação, estado remoto e reconciliação.
3. Completar edição/criação de anúncio, Full, promoções e ADS conforme permissões reais das APIs; mapear exceções inevitáveis (administrativas ou de suporte). Preço/custo só depois, conforme decisão de Paulo.
4. Medir todas as ocorrências reais, não somente testes, inclusive quando foi necessário usar a plataforma ou contingência. Retirar os acessos diretos somente após cobertura demonstrada, reconciliação, plano de contingência e autorização explícita.

Modo férias da Shopee: vendas reduzidas não demonstram falhas do operador; reclamações e atendimento continuam na fila. Não acionar retomada automática.

A meta de 99,9% ainda não foi medida. O levantamento de código não prova que os módulos estão implantados ou que as contas têm permissões suficientes.
