/* NF do recebimento de compra (SQL 232): mostra as NFs da SEFAZ que podem ser do pedido ("é esta?")
   e vincula — escolhendo uma da lista, anexando o XML ou o PDF/foto da NF.
   Usado na tela Recebimento (almoxarifado, sem valores) e no Contas a pagar › NF pendentes (financeiro).
   Uso: nfListaHtml(lista, { valores, nome }) · abrirVinculoNF({ chegada_id, pedido_id, numero, fornecedor, valores }, aoConcluir) */
const nfDia = v => v ? String(v).slice(0, 10).split('-').reverse().join('/') : '';
const nfReais = v => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const nfQtd = v => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const nfArq = n => String(n || 'arquivo').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80);

function nfListaHtml(lista, { valores = false, nome = 'nfEsc' } = {}) {
  if (!lista.length) return '';
  return lista.map(n => `<label class="nf-cand" style="display:flex;gap:10px;align-items:flex-start;padding:8px;border:1px solid var(--linha);border-radius:10px;margin:0 0 6px;cursor:pointer">
      <input type="radio" name="${nome}" value="${n.id}" style="width:20px;height:20px;margin-top:2px">
      <span style="flex:1;min-width:0"><b>NF ${esc(n.numero || '')}${n.serie ? '-' + esc(n.serie) : ''}</b> · ${esc(n.emitente || '')} · emitida ${nfDia(n.emissao)}
        ${valores && n.valor != null ? ` · <b>${nfReais(n.valor)}</b>` : ''}${n.bate_valor && valores ? ' <span class="tg ok">valor confere</span>' : ''}
        ${n.outro_pedido ? ' <span class="tg alerta">já ligada a outro pedido deste fornecedor</span>' : ''}${n.documento === 'resumo' ? ' <span class="tg neutro" title="A SEFAZ mandou só o resumo; os itens chegam depois">só resumo</span>' : ''}
        ${(n.itens || []).length ? `<br><small class="sub2">${n.itens.slice(0, 8).map(i => `${nfQtd(i.quantidade)} ${esc(i.unidade || '')} ${esc(i.descricao || '')}`).join(' · ')}${n.itens.length > 8 ? ` · +${n.itens.length - 8} item(ns)` : ''}</small>` : ''}</span>
    </label>`).join('');
}

async function abrirVinculoNF(x, aoConcluir) {
  const { data: lista, error } = await db.rpc('almox_nf_candidatas', { p_pedido: x.pedido_id });
  if (error) return aviso('Não carregou as NFs: ' + error.message, true);
  const m = abrirModal(`<h2>NF do ${esc(x.numero)} · ${esc(x.fornecedor || '')}</h2>
    <p class="sub" style="margin:0 0 8px">Escolha a NF que chegou da SEFAZ, ou anexe o XML / o PDF (ou foto) da NF. Ao vincular, o material entra no estoque e vai para o financeiro lançar.</p>
    ${(lista || []).length ? `<div class="secao" style="margin:4px 0">NFs que podem ser deste pedido</div>${nfListaHtml(lista, { valores: x.valores })}
        <div class="acoes" style="margin-top:4px"><button class="btn primario" id="vnOk">Vincular a NF marcada</button></div>`
      : '<div class="aviso-box">Nenhuma NF deste fornecedor apareceu na SEFAZ ainda. O sistema busca de novo a cada 2 horas.</div>'}
    <div class="sub-ed" style="margin-top:10px"><div class="secao">Não está na lista? Anexe a NF</div>
      <div class="grade-campos">
        <div class="campo l2"><label>XML da NF <span class="sub">(o melhor: traz tudo)</span></label><input type="file" id="vnXml" accept=".xml,text/xml,application/xml"></div>
        <div class="campo l2"><label>Ou PDF / foto da NF</label><input type="file" id="vnPdf" accept=".pdf,image/*"></div>
        <div class="campo"><label>Nº da NF <span class="sub">(com PDF/foto)</span></label><input id="vnNum" inputmode="numeric"></div>
        <div class="campo l3"><label>Chave de acesso <span class="sub">(44 números, se der para ler)</span></label><input id="vnCh" inputmode="numeric"></div>
      </div>
      <div class="acoes"><button class="btn" id="vnX">Voltar</button><button class="btn primario" id="vnAnx">Anexar e vincular</button></div></div>`);
  const q = s => m.querySelector(s);
  const fim = txt => { aviso(txt); m.remove(); aoConcluir && aoConcluir(); };
  q('#vnX').onclick = () => m.remove();
  if (q('#vnOk')) q('#vnOk').onclick = async () => {
    const id = Number(m.querySelector('input[name="nfEsc"]:checked')?.value);
    if (!id) return aviso('Marque a NF', true);
    q('#vnOk').disabled = true;
    const { error: e } = await db.rpc('almox_vincular_nf', { p_chegada: x.chegada_id, p_nfe: id });
    if (e) { q('#vnOk').disabled = false; return aviso('Não vinculou: ' + e.message, true); }
    fim('NF vinculada · estoque atualizado · foi para o financeiro lançar');
  };
  q('#vnAnx').onclick = async () => {
    const xml = q('#vnXml').files[0], pdf = q('#vnPdf').files[0];
    if (!xml && !pdf) return aviso('Escolha o XML ou o PDF/foto da NF', true);
    q('#vnAnx').disabled = true;
    try {
      if (xml) {
        const { error: e } = await db.rpc('almox_vincular_xml', { p_chegada: x.chegada_id, p_xml: await xml.text() });
        if (e) throw e;
        return fim('XML anexado e NF vinculada · estoque atualizado · foi para o financeiro lançar');
      }
      const numero = q('#vnNum').value.trim();
      if (!numero) throw new Error('Informe o número da NF');
      if (pdf.size > 20 * 1024 * 1024) throw new Error('Arquivo maior que 20 MB');
      const caminho = `pedidos/${x.pedido_id}/nf-${Date.now()}-${nfArq(pdf.name)}`;
      const up = await db.storage.from('compras').upload(caminho, pdf, { contentType: pdf.type || 'application/octet-stream', upsert: false });
      if (up.error) throw up.error;
      const { error: e } = await db.rpc('almox_vincular_pdf', { p_chegada: x.chegada_id, p_numero: numero, p_chave: q('#vnCh').value, p_caminho: caminho,
        p_nome: pdf.name, p_mime: pdf.type || null, p_tamanho: pdf.size });
      if (e) throw e;
      fim(`NF ${numero} anexada · estoque atualizado · foi para o financeiro lançar`);
    } catch (e) { q('#vnAnx').disabled = false; aviso('Não anexou: ' + (e.message || e), true); }
  };
}
