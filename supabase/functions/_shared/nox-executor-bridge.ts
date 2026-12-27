// Integração candidata com o helper real do ERP. Não é uma Edge Function e não
// tem rota HTTP. Só poderá ser ligada em projeto/contas de homologação isolados.
// Não chama tokenValido (que pode alterar credenciais e o banco real).
import { mlGet } from './ml.ts';
import { preflightML } from './nox-executor-contratos.mjs';

const LEITURA_EXTERNA_HABILITADA = false;
type Alvo = { canal: number; empresa: number; plataforma: string; vendedor: string; anuncio: string; variacao: string };
type Registro = { canal: number; empresa: number; plataforma: string; identidadeIgual: boolean; canalAtivo: boolean; integracaoAtiva: boolean; tokenVigente: boolean; escopos?: string };
type CredencialTeste = { canal_id: number; ml_user_id: number; expira_em: string; access_token: string };

export async function preflightMercadoLivreIsolado(alvo: Alvo, registro: Registro, credencial: CredencialTeste) {
  // Trava de compilação: uma preview da branch não pode atingir as contas reais.
  if (!LEITURA_EXTERNA_HABILITADA) return { ok: false, motivo: 'leitura_externa_desabilitada', executavel: false };
  if (credencial.canal_id !== alvo.canal || String(credencial.ml_user_id) !== alvo.vendedor ||
      !credencial.access_token || !Number.isFinite(Date.parse(credencial.expira_em)) || Date.parse(credencial.expira_em) < Date.now() + 120_000)
    return { ok: false, motivo: 'credencial_de_teste_invalida_ou_expirada', executavel: false };
  return preflightML({ alvo, registro, ler: (path: string) => mlGet(credencial.access_token, path) });
}

// shopeeGet/shopeePost atuais invocam tokenValido; isso pode renovar token e
// gravar shopee_contas. Não reutilizar no modo observador. O grant de produto
// e um leitor assinado sem refresh precisam de homologação de loja de teste.
export function preflightShopeeIsolado() {
  return { ok: false, motivo: 'grant_e_leitor_sem_refresh_pendentes', executavel: false };
}
