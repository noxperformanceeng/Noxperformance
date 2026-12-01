/* Foto de produto com fundo branco — feito no próprio navegador (grátis, a foto não sai do computador).
   Recorta a peça, põe fundo branco, centraliza num quadrado de 1200 px e devolve um JPG.
   Na 1ª vez o navegador baixa o recortador (~90 MB, da staticimgly.com); depois fica guardado.
   Biblioteca: @imgly/background-removal 1.4.5 (empacotada em vendor/remover-fundo-1.4.5.min.mjs). */
const FUNDO_BASE = new URL('vendor/', document.currentScript.src).href;
let _removerFundo;

async function fotoFundoBranco(arquivo, aoProgresso) {
  _removerFundo = _removerFundo || import(FUNDO_BASE + 'remover-fundo-1.4.5.min.mjs').then(m => m.removeBackground);
  const remover = await _removerFundo;
  const recorte = await remover(arquivo, {
    model: 'medium', output: { format: 'image/png' },
    progress: (chave, atual, total) => aoProgresso && aoProgresso(chave.startsWith('fetch') ? 'baixando' : 'recortando', total ? atual / total : 0)
  });
  aoProgresso && aoProgresso('montando', 1);
  const img = await createImageBitmap(recorte);
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const cx = c.getContext('2d'); cx.drawImage(img, 0, 0);
  const W = c.width, H = c.height, dados = cx.getImageData(0, 0, W, H), d = dados.data;
  // 1) transparência "meio termo" vira 0 ou 100% (some a sujeira fraca do fundo, borda continua suave)
  for (let i = 3; i < d.length; i += 4) d[i] = d[i] < 90 ? 0 : d[i] > 200 ? 255 : Math.round((d[i] - 90) / 110 * 255);
  // 2) tira os pontinhos soltos: numa grade reduzida, fica só a peça (manchas grandes) e o que estiver colado nela
  const G = Math.max(1, Math.ceil(Math.max(W, H) / 400)), gw = Math.ceil(W / G), gh = Math.ceil(H / G);
  const m = new Uint8Array(gw * gh), rot = new Int32Array(gw * gh), area = [0];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3]) m[((y / G) | 0) * gw + ((x / G) | 0)] = 1;
  for (let s = 0; s < m.length; s++) if (m[s] && !rot[s]) {
    const r = area.length, pilha = [s]; rot[s] = r; let n = 0;
    while (pilha.length) { const k = pilha.pop(), kx = k % gw, ky = (k / gw) | 0; n++;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = kx + dx, ny = ky + dy, j = ny * gw + nx;
        if (nx >= 0 && ny >= 0 && nx < gw && ny < gh && m[j] && !rot[j]) { rot[j] = r; pilha.push(j); } } }
    area.push(n);
  }
  const maior = Math.max(0, ...area), fica = area.map(n => n >= maior * 0.05);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4 + 3; if (!d[i]) continue;
    if (!fica[rot[((y / G) | 0) * gw + ((x / G) | 0)]]) { d[i] = 0; continue; }
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) throw new Error('Não achei a peça na foto. Tire outra com a peça bem visível.');
  cx.putImageData(dados, 0, 0);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, L = 1200, util = L * 0.86;
  const esc = Math.min(util / bw, util / bh), w = Math.round(bw * esc), h = Math.round(bh * esc);
  const s = document.createElement('canvas'); s.width = s.height = L;
  const sx = s.getContext('2d'); sx.fillStyle = '#fff'; sx.fillRect(0, 0, L, L);
  sx.imageSmoothingQuality = 'high'; sx.drawImage(c, x0, y0, bw, bh, Math.round((L - w) / 2), Math.round((L - h) / 2), w, h);
  const blob = await new Promise(r => s.toBlob(r, 'image/jpeg', 0.92));
  const nome = (arquivo.name || 'foto').replace(/\.[^.]+$/, '') + '-fundo-branco.jpg';
  return new File([blob], nome, { type: 'image/jpeg' });
}

/* Janela: processa, mostra antes × depois e devolve o arquivo novo (ou null se a pessoa ficar com o original) */
function oferecerFundoBranco(arquivo) {
  return new Promise(resolve => {
    const m = abrirModal(`<h2>Remover fundo</h2>
      <div id="fbMsg" class="sub" style="margin:6px 0 12px">Preparando o recortador… (na 1ª vez pode levar 1 a 2 minutos)</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <div><div class="sub">Antes</div><img id="fbAntes" style="width:100%;height:190px;object-fit:contain;border:1px solid var(--linha);border-radius:8px;background:#f4f4f4"></div>
        <div><div class="sub">Depois</div><div id="fbDepois" style="width:100%;height:190px;border:1px solid var(--linha);border-radius:8px;background:#fff;display:flex;align-items:center;justify-content:center;color:var(--texto-suave);font-size:12px">…</div></div>
      </div>
      <div class="acoes" style="margin-top:14px"><button class="btn" id="fbManter">Manter original</button><button class="btn primario" id="fbUsar" disabled>Usar esta</button></div>`);
    m.querySelector('.modal').style.maxWidth = '560px';
    const $m = s => m.querySelector(s), urlAntes = URL.createObjectURL(arquivo);
    $m('#fbAntes').src = urlAntes;
    let novo = null, fim = false;
    const fechar = v => { if (fim) return; fim = true; m.remove(); URL.revokeObjectURL(urlAntes); resolve(v); };
    $m('#fbManter').onclick = () => fechar(null);
    $m('#fbUsar').onclick = () => fechar(novo);
    new MutationObserver((_, o) => { if (!m.isConnected) { o.disconnect(); fechar(null); } }).observe(document.body, { childList: true });
    const textos = { baixando: 'Baixando o recortador (só na 1ª vez)', recortando: 'Recortando a peça', montando: 'Colocando o fundo branco' };
    fotoFundoBranco(arquivo, (etapa, f) => { if (!fim) $m('#fbMsg').textContent = `${textos[etapa]}${f && etapa === 'baixando' ? ` · ${Math.round(f * 100)}%` : '…'}`; })
      .then(f => {
        if (fim) return; novo = f;
        $m('#fbDepois').innerHTML = `<img src="${URL.createObjectURL(f)}" style="max-width:100%;max-height:100%;object-fit:contain">`;
        $m('#fbMsg').textContent = 'Confira o recorte. Se cortou parte da peça, fique com o original.';
        $m('#fbUsar').disabled = false;
      })
      .catch(e => { if (!fim) { $m('#fbMsg').textContent = 'Não deu para remover o fundo: ' + (e.message || e); $m('#fbDepois').textContent = '—'; } });
  });
}
