# Homologação de acesso e navegação da Central

A integração candidata utiliza o contrato real de iniciarTela()/ctx.pode do ERP, sem alterar a casca, menu, autenticação, banco ou permissões. O adaptador é independente de transporte. A demo tem perfis e contagens fictícios e nenhum dispatch de navegação. Não usar uma sessão ou token real na demo.

## Reutilização no ERP isolado

Após provisionar e confirmar uma instância de homologação com projeto e credenciais exclusivamente de teste, a tela nativa pode importar renderizarRotinaNativa, obter CTX via iniciarTela e receber as contagens já autorizadas. Verificar a identidade da conta em cada consulta; nunca usar dados da conta inacessível no navegador. Apenas em instancia isolada, fornecer criarAdaptadorRotina com a raiz RAIZ, origem location.origin e um despachante que use o contrato nativo da casca: window.top.postMessage(mensagem, origem). A mensagem é nox: abrir + URL interna. Não ativar esse despachante no site de produção nem em preview apontando para o projeto real. Sem despachante, a abertura permanece bloqueada. A aplicação atual registra uso e pode executar RPCs durante a autenticação, portanto nem mesmo carregar suas páginas nativas é um teste de leitura seguro apontando para produção.

As permissões da tela são reavaliadas antes de abrir, o subdiretório GitHub Pages é preservado e rotas externas são rejeitadas. Só perguntas ML têm filtro de conta por URL confirmado. Nos demais casos a interface solicita confirmação explícita e exige selecionar a conta na tela de destino. O adaptador não é controle de autorização do servidor, não dispara operações e não substitui a validação de conta pelo módulo transacional.

## Resultado da auditoria (consulta de cadastro, não sessão autenticada)

Há permissões de visualização e alteração distintas. Reclamações: responder/andamento requer alterar; autorizar pós-venda é uma ação separada, que não implica direito de responder. Expedição: exige leitura do módulo; a tela aceita alterar expedição ou pedidos para ações. Respostas e devoluções exigem alterar, reposição Full editar. A tela de anúncios trabalha com vínculo interno, não prova escrita na plataforma. Painéis não provam execução de ADS. Não conceder privilégios automaticamente. A decisão de quais acessos pertencem ao operador fica para validação de responsabilidades e aprovação explícita antes de qualquer alteração de cadastro.

## Testes
```sh
node --test tools/commerce-ai/rotina-nativa.test.mjs
node tools/commerce-ai/servidor-homologacao.mjs
```
Abrir http://127.0.0.1:8766/rotina-acessos.html. Simular contexto sem acesso, leitor e operador; checar que dados indisponíveis não aparecem e que todos os botões de abertura permanecem bloqueados. A demo não lê o perfil real nem dados reais, nem é prova do comportamento do ERP implantado.
