/* =====================================================================
   ERP NOX · auth.js — login, logout e checagem de acesso
   ===================================================================== */

// Endereço da raiz do sistema (funciona no GitHub Pages e local)
const RAIZ = new URL('../../', document.currentScript.src).href;

// Dentro de uma aba da barra de telas (iframe) as trocas de página vão para a janela principal
const EMBUTIDO = (() => { try { return window.self !== window.top && window.top.location.origin === location.origin; } catch { return false; } })();
function irTopo(url) { (EMBUTIDO ? window.top : window).location.href = url; }

// Carrega quem está logado + telas liberadas. Sem login → volta para o login.
async function carregarSessao() {
  const { data: { session } } = await db.auth.getSession();
  if (!session) { irTopo(RAIZ + 'index.html'); return null; }

  // Saiu por 1 hora parado (computador dormiu, aba esquecida) → login de novo
  if (inativoDemais()) { await sairPorInatividade(); return null; }

  // Verificação em duas etapas (SQL 195): sem o código do dia, tenta a marca do aparelho; senão, tela do código
  const { data: df } = await db.rpc('dois_fatores_status');
  if (df?.exigido && !df?.liberado && !(await lembrarAparelho(session.user.id))) { irTopo(RAIZ + 'verificacao.html'); return null; }
  vigiarInatividade();

  const [{ data: usuario }, { data: perms, error }] = await Promise.all([
    db.from('usuarios').select('id, nome, email, perfil_id, ativo, perfis(nome)').eq('id', session.user.id).maybeSingle(),
    db.rpc('minhas_permissoes')
  ]);

  if (error) console.error(error);
  if (usuario && !usuario.ativo) {
    await db.auth.signOut();
    alert('Seu acesso está desativado. Fale com o administrador.');
    irTopo(RAIZ + 'index.html');
    return null;
  }

  const niveis = {};
  (perms || []).forEach(p => { niveis[p.modulo_id] = p.nivel; });

  return {
    usuario: usuario || { id: session.user.id, email: session.user.email, nome: session.user.email },
    admin: usuario?.perfil_id === 'admin',
    niveis,
    // níveis: ver < criar < alterar < editar (tudo, inclusive inativar). 'editar' pedido = pode gravar algo; 'total' = tudo
    pode: (modulo, nivel = 'ver') => {
      const R = { ver: 1, criar: 2, alterar: 3, editar: 4, total: 4 }, tem = R[niveis[modulo]] || 0;
      return nivel === 'editar' ? tem >= 2 : tem >= Math.max(R[nivel] || 1, 1);
    }
  };
}

// ---------- Verificação em duas etapas: marca do aparelho (vale só no dia em que o código foi acertado) ----------
const chaveAparelho = uid => 'nox_aparelho_' + uid;
async function lembrarAparelho(uid) {
  let marca = null; try { marca = localStorage.getItem(chaveAparelho(uid)); } catch {}
  if (!marca) return false;
  const { data } = await db.rpc('dois_fatores_lembrar', { p_aparelho: marca });
  return data === true;
}

// ---------- Saída automática depois de 1 hora sem usar o sistema ----------
// A última atividade fica no navegador (compartilhada entre a casca e as telas abertas nas abas).
const INATIVO_MIN = 60, CHAVE_ATIV = 'nox_ultima_atividade';
const ultimaAtividade = () => { try { return Number(localStorage.getItem(CHAVE_ATIV)) || 0; } catch { return 0; } };
const marcarAtividade = () => { try { localStorage.setItem(CHAVE_ATIV, String(Date.now())); } catch {} };
const inativoDemais = () => { const u = ultimaAtividade(); return u > 0 && Date.now() - u > INATIVO_MIN * 60000; };
async function sairPorInatividade() {
  try { localStorage.removeItem(CHAVE_ATIV); sessionStorage.removeItem('nox_entrada'); } catch {}
  await db.auth.signOut();
  irTopo(RAIZ + 'index.html?inativo=1');
}
let vigiando = false;
function vigiarInatividade() {
  if (vigiando) return; vigiando = true;
  marcarAtividade();
  let ult = 0;
  const ativo = () => { const t = Date.now(); if (t - ult > 20000) { ult = t; marcarAtividade(); } };
  ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'wheel'].forEach(ev => addEventListener(ev, ativo, { passive: true, capture: true }));
  if (!EMBUTIDO) { setInterval(() => { if (inativoDemais()) sairPorInatividade(); }, 60000); registrarUso(); }   // a casca confere a cada minuto
}

// ---------- Tempo de uso (SQL 242): a casca registra a entrada e, a cada 5 min em uso, mais 5 minutos ----------
const CHAVE_ENTRADA = 'nox_entrada';
function registrarUso() {
  const enviar = (min, ent) => db.rpc('uso_registrar', { p_minutos: min, p_entrada: ent }).then(() => {}, () => {});
  let nova = false; try { nova = !sessionStorage.getItem(CHAVE_ENTRADA); sessionStorage.setItem(CHAVE_ENTRADA, '1'); } catch {}
  if (nova) enviar(0, true);   // recarregar a página (versão nova) não conta como outra entrada
  setInterval(() => { if (Date.now() - ultimaAtividade() < 5 * 60000) enviar(5, false); }, 5 * 60000);
}

async function sair() {
  try { localStorage.removeItem(CHAVE_ATIV); sessionStorage.removeItem('nox_entrada'); } catch {}
  await db.auth.signOut();
  irTopo(RAIZ + 'index.html');
}
