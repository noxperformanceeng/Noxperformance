# Central de Operações dos Marketplaces — prioridade de desenvolvimento

Objetivo: Caio operar as duas contas Mercado Livre e a conta Shopee exclusivamente pelo ERP, sem depender da interface externa para tarefas comuns. O agente aprende com decisões e resultados, não as toma como verdade. A central precede nova ampliação da autonomia.

## Entrega 1 — homologação isolada
- Rota prevista no ERP: `pages/comercial/central-marketplaces.html`; entrada pelo laboratório (`tools/commerce-ai/index.html`).
- Três contas fictícias segregadas por empresa, canal e anúncio. Não são CNPJs reais.
- Pausa, reativação, prazo, estoque, preço, ADS e promoção: solicitações encaminhadas à política de autonomia existente, com revisão, expiração, aprovações por papel fictício, invalidadores e simulação sem execução. ADS continua bloqueado até homologação financeira. Estoque/prazo/preço e demais operações podem ser recusadas pelas regras atuais.
- Rascunho local para criação/edição de anúncio (título, descrição, SKU, categoria interna, preço, estoque, prazo). Não publica, não atualiza e não representa a validação de categoria ou atributos do marketplace.
- Pendências de cobertura (anexo de mensagem, pós-venda não coberto, Full, permissão API), com encaminhamento por área fictícia, revisão/arquivamento e trilha local. Não envia notificações nem encerra ocorrências externas.
- Histórico SQLite append-only por operação, concorrência otimista, idempotência pelo identificador e sem acesso externo. As prévias são intenções internas, não payloads validados para API. Nenhuma chave, token, URL de escrita ou executor foi adicionado.
- Consulta de dados reais existente é separada, somente leitura, e não libera escrita nem mistura observação real com as simulações. Não introduz mudanças no menu autenticado ou na tabela de módulos do ERP; integração dessas permissões requer homologação própria.
- Executar `node tools/commerce-ai/servidor-memoria.mjs` (Node 22.13+ com SQLite ou Node 24), entrar em http://127.0.0.1:8765/pages/comercial/central-marketplaces.html. Em ambiente diferente de localhost a interface fica inativa. Conceder níveis fictícios na aba de autonomia antes de solicitar.

## Ordem revisada
1. Inventário por tarefa: pedidos/expedição, perguntas, mensagens, chat, pós-venda, anúncios, Full, ADS, promoções, catálogo/publicação, situações administrativas. Confirmar com Caio uma amostra de dias normais e exceções; comparar comportamento, não copiar julgamento.
2. Integrar catálogo em leitura por conta real e variação com permissões segregadas; corrigir vínculo/SKU, frescor, férias e estoque/capacidade. Não gerar propostas de preço sem custos por CNPJ.
3. Homologar contratos e escopos de escrita das APIs para pause/reative, prazo, estoque, variações, preço, descrição/categoria/fotos e criação; distinguir modelos de anúncio e estoque, logística e limitações do canal. Verificar o retorno real com reconciliação e impedir repetição; começar por ações de proteção e deixar publicação/preços sujeitos a aprovação.
4. Completar anexos, pós-venda, Full e fluxos de suporte; confirmar limites oficiais para cada conta. O que não tiver API suportada fica em fila excepcional de administrador identificada, não em automação de navegador oculta.
5. ADS/promoções: orçamento, margem, atribuição, período de avaliação e frequência de alterações. Nunca liberar por ROAS isoladamente.
6. Validar navegação autenticada e permissões ERP, filas, integração com captura e aprendizado, logs de ação humana/agente, identidade exclusiva, revisões independentes e trilha de resultado. Testar em homologação segregada. Nada de migrar banco, alterar credenciais ou retirar acessos reais durante desenvolvimento.
7. Piloto com Caio: listar todas as tarefas, testar cada uma de ponta a ponta em ambiente autorizado, medir cobertura e falhas, manter contingência de administrador. Só remover acessos após aprovação expressa de Paulo e comprovação de cobertura; manter acesso de emergência do proprietário.

## Critério para retirada do acesso
Todas as tarefas ordinárias verificadas no ERP, exceções raras e identificadas, permissões reais e contas verificadas, reconciliação de cada comando, alertas e auditoria, aprovação e reversão/compensação quando suportada, piloto e plano de contingência. A primeira entrega não satisfaz esse critério.

## Meta operacional revisada
99,9% das ocorrências da rotina de Caio concluídas e reconciliadas integralmente pelo ERP, além de cobertura de todos os fluxos críticos. O percentual deve ser medido por ocorrência e conta, não presumido pela existência de interfaces ou mocks. Matriz inicial, lacunas e critério de aceite: `PLANO-COBERTURA-OPERACIONAL.md`.
