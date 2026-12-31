// Demonstrativo de pagamento em PDF. É documento da NOX: não usa marca, cor nem formato do banco e diz isso no alto
import { PDFDocument, StandardFonts, rgb } from 'npm:pdf-lib@1.17.1';
import { mascarar } from './leitura.ts';

// Razão social como está na conta do banco (o nome no sistema traz o regime de imposto, que não interessa ao fornecedor)
const RAZAO: Record<string, string> = { '31921290000130': 'NOX PEÇAS E ACESSÓRIOS LTDA', '37360527000137': 'NOX PEÇAS INDÚSTRIA E COMÉRCIOS LTDA' };
const reais = (v: number) => 'R$ ' + Number(v).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dia = (d: string) => d.split('-').reverse().join('/');
const fuso = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', ...o });
// A fonte padrão do PDF só tem as letras do português: troca o resto
const limpo = (t: unknown) => String(t ?? '').replace(/[–—]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '').replace(/\s+/g, ' ').trim();

export async function demonstrativo(x: any): Promise<Uint8Array> {
  const pdf = await PDFDocument.create(), pg = pdf.addPage([595, 842]), f = await pdf.embedFont(StandardFonts.Helvetica), n = await pdf.embedFont(StandardFonts.HelveticaBold);
  pdf.setTitle('Demonstrativo de pagamento'); pdf.setAuthor('NOX Performance Engineering');
  const escuro = rgb(.12, .13, .15), cinza = rgb(.42, .44, .48), L = 56, R = 539; let y = 780;
  const linhas = (t: string, fonte: any, tam: number, larg: number) => { const s: string[] = []; let a = '';
    for (const p of limpo(t).split(' ')) { const c = a ? a + ' ' + p : p; if (fonte.widthOfTextAtSize(c, tam) > larg && a) { s.push(a); a = p; } else a = c; } if (a) s.push(a); return s; };
  const texto = (t: string, fonte: any, tam: number, cor = escuro, salto = tam * 1.4, dx = L, larg = R - L) => { for (const l of linhas(t, fonte, tam, larg)) { pg.drawText(l, { x: dx, y, size: tam, font: fonte, color: cor }); y -= salto; } };
  const secao = (t: string) => { y -= 12; pg.drawText(t, { x: L, y, size: 11, font: n, color: escuro }); y -= 8; pg.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: .7, color: rgb(.82, .83, .85) }); y -= 18; };
  const campo = (rot: string, v: unknown) => { const t = limpo(v); if (!t) return; pg.drawText(limpo(rot), { x: L, y, size: 10, font: f, color: cinza }); texto(t, f, 10.5, escuro, 15, 210, R - 210); y -= 3; };

  texto('NOX Performance Engineering', n, 11, cinza); y -= 8;
  texto('Demonstrativo de pagamento', n, 20, escuro, 26);
  const banco = /ita[uú]/i.test(x.banco) ? 'Banco Itaú' : /inter/i.test(x.banco) ? 'Banco Inter' : limpo(x.banco);
  texto(`Documento emitido pela NOX com os dados do extrato do ${banco}. Não é o comprovante emitido pelo banco.`, f, 10, cinza); y -= 26;
  texto(reais(x.valor_banco), n, 26, escuro, 30);
  const o = x.origem || {}, rec = x.recebedor || {}, quando = x.data_hora ? new Date(x.data_hora) : null, pix = /pix/i.test(o.type || '') || /\bPIX\b/i.test(x.descricao || ''), boleto = /BOLETO/i.test(x.descricao || '');
  secao('Pagamento');
  campo('Forma', boleto ? 'Boleto' : pix ? 'Pix' : /fatura/i.test(x.descricao || '') ? 'Pagamento de fatura' : 'Transferência ou débito em conta');
  campo('Data no extrato', dia(x.data));
  if (quando) campo('Realizado em', `${fuso({ day: '2-digit', month: '2-digit', year: 'numeric' }).format(quando)} às ${fuso({ hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(quando)} (horário de Brasília)`);
  if (/^E[0-9A-Za-z]{31}$/.test(o.identifier || '')) campo('Código da transação Pix', o.identifier);
  secao('Quem pagou');
  campo('Empresa', RAZAO[String(x.pagador_doc).replace(/\D/g, '')] || 'NOX Performance Engineering'); campo('CNPJ', mascarar(x.pagador_doc)); campo('Conta', [banco, x.agencia && `agência ${x.agencia}`, x.conta && `conta ${x.conta}`].filter(Boolean).join(', '));
  secao('Quem recebeu');
  campo('Nome', rec.name); if (!rec.name) campo('Descrição no extrato', x.descricao); campo('CPF ou CNPJ', mascarar(rec.document)); if (rec.institution) campo('Instituição', rec.institution);
  secao('Referente a');
  if (x.fornecedor) campo('Fornecedor', x.fornecedor);
  campo('Documento', x.referencia + (x.parcelas > 1 && x.parcela ? `, parcela ${x.parcela} de ${x.parcelas}` : ''));
  if (x.contas_juntas > 1) campo('Valor desta conta', `${reais(x.valor_conta)} (este pagamento quitou ${x.contas_juntas} contas)`);
  y = 60; texto(`Gerado automaticamente pelo sistema de gestão da NOX em ${fuso({ dateStyle: 'short', timeStyle: 'short' }).format(new Date())}. Registro do extrato: ${x.id_operacao || x.linha_id}.`, f, 8, cinza);
  return await pdf.save();
}
