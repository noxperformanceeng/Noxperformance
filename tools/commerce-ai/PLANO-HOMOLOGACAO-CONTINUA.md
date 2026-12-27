# Homologação contínua observadora — etapa 12

## Isolamento e status

A rotina local é separada da demonstração fictícia e do servidor de
homologação manual. Não contém executor, chamadas a marketplaces, login
de administrador, escrita no ERP, webhook, notificações ou alteração de
políticas Supabase. **Não foi criada a identidade real nem instalado o
agendamento em produção.** A execução real permanece bloqueada até a
homologação da identidade e do escopo. A rotina foi exercitada com mocks,
incluindo acesso de leitura, repetição, recusa de credenciais comuns,
histórico e pareceres. Não é validação de RLS real.

## Identidade exclusiva — requisito, não concessão

A integração contínua aceita apenas JWT vigente com papel PostgreSQL
`nox_observer_readonly`, emissor do projeto NOX existente, subject exclusivo,
validade restante de pelo menos três minutos e de até uma hora. O JWT
deve ser emitido por infraestrutura confiável autorizada pela NOX; a
assinatura é verificada pelo Supabase a cada chamada REST, não pela
checagem de claims local. Um JWT comum `authenticated`, `anon`,
`service_role`, secret key ou token de outro subject não é aceito. Nunca
forneça chave de assinatura, refresh token ou senha a este programa.

Antes de habilitar: em ambiente de homologação isolado, o administrador
deve criar e testar a identidade de serviço não privilegiada e o mecanismo
de emissão/renovação; garantir que o papel de Data API tenha apenas SELECT
nas colunas necessárias, sem login direto, BYPASSRLS, DDL, grants de escrita,
herança ou possibilidade de assumir papéis privilegiados. Verificar grants
diretos, por PUBLIC e por membros; acesso a funções/RPC (inclusive SECURITY
DEFINER), schemas, segredos, views e políticas RLS de cada tabela. Confirmar
se o JWT realmente assume o papel dedicado no PostgREST; não usar
user_metadata como autorização. Aprovar o escopo exato de cada canal e
CNPJ e as regras de revogação, expirabilidade e manutenção. Se alguma
garantia faltar, não ativar. Não há SQL de provisionamento ou migração
automática versionado para evitar execução acidental em produção.

Referências oficiais a verificar na homologação:
https://supabase.com/docs/guides/auth/jwts e
https://supabase.com/docs/guides/api/securing-your-api .
Um atestado local não demonstra por si que as permissões continuam
válidas; deve ser emitido por administrador após verificações e revisto
quando alterar grants, políticas ou identidade. Limite inicial de 7 dias.
Manter o token com vigência curta e revogar imediatamente em caso de incidente.

## Operação local (depois das verificações)

Com Node 24 (testado; requer node:sqlite) na branch de laboratório:

```sh
node tools/commerce-ai/rodar-homologacao-continua.mjs init
```

Cria somente `~/.nox-homologacao-continua/` (700) e chave aleatória
`historico.key` (600); não cria usuário, credencial ou recurso remoto.
O administrador prepara os arquivos abaixo no mesmo diretório protegido
(600, propriedade do usuário local, sem symlink). A chave publishable é
pública; não colocar secrets no repositório.

`manifesto.json` — exemplo fictício (substituir todos os dados):
```json
{
  "projeto": "https://qijeqdfhwwruhoruvvgb.supabase.co",
  "papel": "nox_observer_readonly",
  "sub": "00000000-0000-0000-0000-000000000000",
  "chavePublica": "sb_publishable_EXEMPLO",
  "escopo": [
    {"canal":"11","empresa":"101","plataforma":"mercado_livre"},
    {"canal":"22","empresa":"202","plataforma":"mercado_livre"},
    {"canal":"33","empresa":"202","plataforma":"shopee"}
  ],
  "atestado": {
    "verificadoEm":"DATA_ISO_DE_VERIFICACAO",
    "validoAte":"DATA_ISO_DE_EXPIRACAO",
    "referencia":"Referência do registro de revisão independente",
    "somenteSelect":false,
    "rlsPorEscopo":false,
    "semRolesPrivilegiados":false,
    "semRpcDeEscrita":false,
    "semAcessoSegredos":false,
    "revogacaoEExpiracao":false
  }
}
```
O exemplo deve permanecer inválido até a revisão real. Atestado não é
autorização autônoma e não deve ser alterado para true sem verificação.
`sessao.jwt` deve conter somente o token dedicado atualizado pelo provedor
aprovado pela NOX, por substituição atômica de arquivo com modo 600.
O provedor e a renovação não estão implementados. O processo nunca usa
credencial de usuário comum como fallback; token ausente ou vencido
registra uma rodada bloqueada sem acessar o ERP.

```sh
node tools/commerce-ai/rodar-homologacao-continua.mjs once
node tools/commerce-ai/rodar-homologacao-continua.mjs daemon
node tools/commerce-ai/rodar-homologacao-continua.mjs report
```

`once` roda explicitamente no dia civil atual; `daemon` é um processo
local em primeiro plano, iniciado explicitamente pelo administrador.
Verifica a cada minuto após 8h São Paulo e tenta uma rodada por dia,
não agenda GitHub Actions, Supabase Cron nem serviço no sistema. Se a
máquina estiver desligada ou o processo parado, não coleta; não reprocessa
dias anteriores nem repete uma coleta falha automaticamente. O registro
durável de início impede duplicação mesmo após reinício; se interrompido,
fica como iniciada (não inferir conclusão). Uma rodada falha é tratada
no dia seguinte, sem relógio de recuperação agressivo. Use Ctrl+C
para parar e cancelar leitura em andamento. Limites existentes de duração,
GET e escopo continuam. A preconsulta verifica os três pares canal/empresa
e plataforma antes dos anúncios. Não é um snapshot transacional.

## Histórico local e revisão periódica

Diário separado em SQLite, AES-256-GCM por payload com IV aleatório e AAD
ligado ao tipo e ID do registro; verificador da chave e detecção de
adulteração do payload. Identificador estável de achado por HMAC. Datas,
status e IDs opacos são metadados do SQLite. Não grava JWT, tokens,
credenciais de marketplace, snapshots brutos ou outras tabelas. Persiste
resumo, cobertura, bloqueios e até 150 achados de cada tipo (auditoria e
comercial), com título/evidência limitados e escopo interno criptografado.
Há informações de negócio protegidas: não copie o banco ou chave para
Git, Dropbox, Drive nem outros serviços. Não compartilhe saídas do
comando findings sem necessidade.

Retenção lógica de 90 dias por data de início, remoção de pareceres
associados, secure_delete no SQLite; aplica ao abrir/rodar e comando purge.
Não garante eliminação física de backups/snapshots/SSD. Chave fica
separada do SQLite, com modo 600; protege banco isolado, **não** protege
contra acesso ao próprio usuário/máquina ou perda da chave. Use disco
criptografado e proteção de backups; não regenerar chave para banco existente.
Mudança de identidade/escopo recusa reaproveitar diário, exige novo
ambiente aprovado. Nenhuma integração do histórico à memória fictícia.

Relatório móvel de 28 dias: rodadas observadas/bloqueadas/falhas/iniciadas,
dias sem rodada, última coleta, ocorrências repetidas entre duas amostras,
pareceres procedentes/improcedentes/inconclusivos por módulo. Uma observação
com restrições não é cobertura integral. Ausência de achado na amostra
não significa correção; repetição não significa causa ou efeito.
O mínimo preliminar de 20 pareceres é só um indicador de trabalho de
revisão, não tamanho estatístico suficiente, acurácia, ganho financeiro
ou promoção de autonomia. Não confundir avaliação com seleção aleatória.

`findings AAAA-MM-DD` exibe os achados locais para revisão independente.
`review AAAA-MM-DD` lê JSON via stdin com `achado` (ID opaco da rodada),
`resultado` (procedente/improcedente/inconclusiva), `referencia` e
`justificativa`. Nunca coloque dados pessoais, senhas ou valores sensíveis
injustificados. Parecer não autenticado além do usuário local, único por
achado/rodada, preservado até expiração; não altera resultado original
nem vira regra. A avaliação de Caio é apenas um sinal, não verdade de
referência. Ainda não há captura de decisões reais, controle causal ou
medição do resultado de ações executadas.

## Passo de ativação futuro

Validar identidade de leitura exclusiva, renovação segura, políticas
e cobertura da sessão real antes de iniciar o daemon. Executar uma rodada
manual assistida, revisar escopo e segurança, e somente então aprovar
período contínuo. Nenhuma decisão comercial é autorizada nesta etapa.
