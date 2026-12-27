# Bancada operacional de anúncios — etapa de homologação

Escopo: pausa, reativação, quantidade explícita e prazo nos três canais fictícios. Dados reais permanecem exclusivamente no catálogo GET. A bancada é acessível pela fila da Central e pelo catálogo real, mas não aceita IDs reais nem transfere seleção/credenciais entre as páginas. Nenhuma alteração em produção, autenticação, permissões, banco, funções ou marketplaces.

## O que é novo
- Interface de rascunho, aprovação fictícia, execução no emulador e releitura do estado separado do emulador. Ao contrário de simplesmente copiar o estado esperado, o emulador altera o próprio registro e devolve a observação correspondente.
- Alvo composto por empresa, canal, plataforma, vendedor, anúncio, variação. Validação por versão e estado antes de aprovar e de testar. Aprovação expira após cinco minutos (parâmetro conservador de teste).
- Um único intento pendente por alvo; sem repetição após timeout, sem reenviar resultados incertos e divergentes. Parada de emergência bloqueia aprovações e testes, mantendo releitura.
- Testes de timeout antes/depois da aplicação, rejeição, leitura indisponível, efeito colateral e mudança concorrente. Operação, histórico e estado são voláteis e existem só na aba. Não é outbox durável, não é autorização real e não é implementação distribuída.
- Regras iniciais conservadoras: não alterar variações por meio do pai, não usar saldo Full como saldo próprio, exigir estoque alocado (não saldo total compartilhado), não zerar estoque ML nessa fase nem repor um item pausado por falta sem fluxo de transição explícito. Não reativar por falta de estoque, férias ou bloqueio; não reduzir prazo abaixo da capacidade; não converter Shopee em pré-venda automaticamente.

## Contrato documental
Mercado Livre:
- https://developers.mercadolivre.com.br/en_us/product-identifiers/services-sync-listings — status paused/active.
- https://developers.mercadolivre.com.br/pt_br/referencias-de-dominios-produtos-e-atributos-para-autopecas/produto-sincronizacao-de-publicacoes — quantidade, efeito no status e disponibilidade.
- https://developers.mercadolivre.com.br/en_us/public-and-private-resources/products-sync-listings — MANUFACTURING_TIME, limite de 45 dias, unidade/categoria e incompatibilidade com Flex/Full.
- https://developers.mercadolivre.com.br/pt_br/gestao-de-estoque-multiorigem-user-products — estoques multiorigem e Full não equivalem ao saldo legado.
Shopee: simulação sem contrato oficial de escrita validado. Modelos/locais de estoque, status, férias, elegibilidade e limites de pré-venda exigem documentação da aplicação e teste autorizado.

## Testar
```sh
node tools/commerce-ai/servidor-homologacao.mjs
node --test tools/commerce-ai/operacoes-bancada.test.mjs
```
Abrir http://127.0.0.1:8766/operacoes-bancada.html. Selecionar DEMO-INTAKE para pausa/estoque/prazo ou DEMO-PAUSADO para reativação, escolher cenário e testar. Para timeout depois, reler sem enviar novamente. Para Full ou variante, observar bloqueio. Nenhuma URL de escrita nem credencial é fornecida pelo emulador.

## Antes da produção
Provisionar ambiente e contas de teste isolados, confirmar contrato e escopo reais dos conectores por loja, classificar todos os modelos de estoque e logística, checar identidade do vendedor e substatus. Implementar transporte exclusivamente no backend; persistir intenção, aprovação individual, guarda de concorrência e outbox idempotente; tratar limites, respostas assíncronas e reconciliação independente. A aprovação simulada nunca autoriza execução real. Somente depois homologar as operações com Caio e estudar autonomia. Preservar a preferência por aumentar prazo em falta de componente quando a reposição e a capacidade forem confirmadas; quando não forem, abrir pendência, não inventar data.
