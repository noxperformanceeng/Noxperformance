/* Ordem de recebimento: documento INTERNO do pedido de compra para o almoxarifado (pedido do Paulo, 14/12/2026).
   Sem preços (valores em R$ das observações internas saem mascarados), com a instrução de onde deixar / para quem
   em destaque e colunas para anotar a conferência. Nunca vai ao fornecedor (o PDF do fornecedor continua em Pedidos de compra).
   Uso: abrirOrdemRecebimento({ numero, empresa, fornecedor, data_pedido, entrega, comprador, instrucao, observacoes,
          internas, sem_nf, nf, itens: [{ codigo, descricao, unidade, quantidade, recebido, para }] }) */
const orCarregar = src => new Promise((ok, err) => { if (document.querySelector(`script[src="${src}"]`)) return ok();
  const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = err; document.head.appendChild(s); });
const orDia = v => v ? String(v).slice(0, 10).split('-').reverse().join('/') : '';
const orQtd = v => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const orSemValor = t => String(t || '').replace(/R\$\s*-?[\d.]+(,\d+)?/g, 'R$ •••');

async function pdfOrdemRecebimento(d) {
  await orCarregar('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
  await orCarregar('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js');
  const { jsPDF } = window.jspdf, doc = new jsPDF({ unit: 'mm', format: 'a4' });
  try {
    const b = await (await fetch(RAIZ + 'assets/img/logo-nox-pdf.jpg')).blob();
    const url = await new Promise((ok, erro) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = erro; fr.readAsDataURL(b); });
    doc.addImage(url, 'JPEG', 144, 9, 52, 52 * 196 / 900);
  } catch {}
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.text('ORDEM DE RECEBIMENTO ' + d.numero, 14, 16);
  doc.setFontSize(8); doc.setTextColor(170, 30, 30); doc.text('USO INTERNO DO ALMOXARIFADO · NÃO ENVIAR AO FORNECEDOR', 14, 21); doc.setTextColor(0);
  doc.setFontSize(9); doc.setFont('helvetica', 'normal');
  doc.text([`${d.empresa || 'Nox Performance Engineering'}`, `Fornecedor: ${d.fornecedor || ''}`,
    `Data do pedido: ${orDia(d.data_pedido)}    Entrega prevista: ${orDia(d.entrega) || 'a combinar'}${d.comprador ? '    Comprador: ' + d.comprador : ''}`,
    d.nf ? `NF: ${d.nf}` : ''].filter(Boolean), 14, 28);
  let y = 47;
  // instrução de onde deixar / para quem: em destaque
  if (d.instrucao) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    const t = doc.splitTextToSize(d.instrucao, 172), h = 9 + t.length * 5;
    doc.setFillColor(255, 243, 205); doc.setDrawColor(230, 180, 60); doc.roundedRect(14, y, 182, h, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text('INSTRUÇÃO PARA O ALMOXARIFADO', 18, y + 6);
    doc.setFontSize(11); doc.text(t, 18, y + 11.5); doc.setFont('helvetica', 'normal'); y += h + 5;
  }
  if (d.sem_nf) { doc.setFontSize(9); doc.setFont('helvetica', 'bold'); doc.text('OC SEM NF: o fornecedor não emite nota (' + (d.sem_nf || '') + ')', 14, y); doc.setFont('helvetica', 'normal'); y += 6; }
  const dir = { halign: 'right' };
  doc.autoTable({ startY: y, head: [['#', 'Código', 'Descrição', 'Un', 'Pedido', 'Já recebido', 'A receber', 'Chegou (anotar)', 'OK']],
    body: (d.itens || []).map((i, k) => [k + 1, i.codigo || '', i.descricao + (i.para ? `\nPara: ${i.para}` : ''), i.unidade || '', orQtd(i.quantidade), orQtd(i.recebido),
      orQtd(Math.max(0, Number(i.quantidade || 0) - Number(i.recebido || 0))), '', '']),
    styles: { fontSize: 9, cellPadding: 2, valign: 'middle' }, headStyles: { fillColor: [40, 40, 40] },
    columnStyles: { 0: { cellWidth: 7 }, 4: dir, 5: dir, 6: dir, 7: { cellWidth: 26 }, 8: { cellWidth: 10 } } });
  y = doc.lastAutoTable.finalY + 6;
  const bloco = (tit, txt) => { if (!txt) return; doc.setFontSize(9); doc.setFont('helvetica', 'bold'); doc.text(tit, 14, y); doc.setFont('helvetica', 'normal');
    const t = doc.splitTextToSize(orSemValor(txt), 180); doc.text(t, 14, y + 5); y += 8 + t.length * 4; };
  bloco('Observações internas', d.internas);
  bloco('Observações do pedido', d.observacoes);
  y += 4; doc.setFontSize(9);
  doc.text('Conferido por: ______________________________    Data: ____/____/______    Volumes: ______', 14, y);
  return doc.output('blob');
}

async function abrirOrdemRecebimento(d) {
  let blob;
  try { blob = await pdfOrdemRecebimento(d); } catch { return aviso('Não carregou o gerador de PDF (internet?)', true); }
  const url = URL.createObjectURL(blob), nome = `${d.numero} - ORDEM DE RECEBIMENTO.pdf`;
  const m = abrirModal(`<h2>${esc(d.numero)} · ordem de recebimento (interna, sem preços)</h2>
    <iframe src="${url}" title="Ordem de recebimento ${esc(d.numero)}" style="width:100%;height:72vh;border:1px solid var(--borda);border-radius:8px;background:#fff"></iframe>
    <div class="acoes"><button class="btn" id="orF">Fechar</button><a class="btn" href="${url}" download="${esc(nome)}">Baixar PDF</a><button class="btn primario" id="orI">Imprimir</button></div>`);
  const md = m.querySelector('.modal'); if (md) { md.style.width = 'min(960px, 96vw)'; md.style.maxWidth = '96vw'; }
  m.querySelector('#orF').onclick = () => { m.remove(); URL.revokeObjectURL(url); };
  m.querySelector('#orI').onclick = () => { try { m.querySelector('iframe').contentWindow.print(); } catch { window.open(url); } };
}
