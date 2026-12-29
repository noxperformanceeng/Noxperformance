// Código de barras do boleto (sem rede nem banco): linha digitável no texto ou barras desenhadas numa imagem do PDF.
const m10 = (s: string) => { let t = 0, p = 2; for (let i = s.length - 1; i >= 0; i--) { const x = Number(s[i]) * p; t += x > 9 ? x - 9 : x; p = p === 2 ? 1 : 2; } return (10 - t % 10) % 10; };
const dvGeral = (b: string) => { const c = b.slice(0, 4) + b.slice(5); let s = 0; for (let i = 0; i < 43; i++) s += Number(c[i]) * (2 + (42 - i) % 8); const d = 11 - s % 11; return d > 9 ? 1 : d; };
export type Boleto = { linha: string; valor: number; vencimento: string; codigo?: string };   // codigo: só na conta de consumo (48 números)

// 44 dígitos das barras → linha digitável de 47
const linhaDe = (b: string) => { const a = b.slice(0, 4) + b.slice(19, 24), c = b.slice(24, 34), d = b.slice(34, 44); return a + m10(a) + c + m10(c) + d + m10(d) + b[4] + b.slice(5, 19); };

// Só vale com os 4 dígitos verificadores certos, valor e vencimento
export function lerLinha(txt: string): Boleto | null {
  const l = String(txt ?? '').replace(/\D/g, ''); if (l.length !== 47) return null;
  if (m10(l.slice(0, 9)) !== Number(l[9]) || m10(l.slice(10, 20)) !== Number(l[20]) || m10(l.slice(21, 31)) !== Number(l[31])) return null;
  const b = l.slice(0, 4) + l.slice(32) + l.slice(4, 9) + l.slice(10, 20) + l.slice(21, 31);
  if (dvGeral(b) !== Number(b[4])) return null;
  const f = Number(l.slice(33, 37)), valor = Number(l.slice(37)) / 100; if (f < 1000 || !valor) return null;
  return { linha: l, valor, vencimento: new Date(Date.UTC(2025, 1, 22) + (f - 1000) * 864e5).toISOString().slice(0, 10) };   // fator reiniciado em 22/02/2025
}
export function boletosDoTexto(t: string): Boleto[] {
  const a = [...t.matchAll(/\d{5}\.?\d{5}\s*\d{5}\.?\d{6}\s*\d{5}\.?\d{6}\s*\d\s*\d{14}/g)].map(m => lerLinha(m[0])).filter(Boolean) as Boleto[];
  return [...new Map(a.map(x => [x.linha, x])).values()];
}

// Conta de consumo (água, luz e gás, telefone): 4 blocos de 11 números + dígito. Guia de imposto (segundo número 1, 5 ou 7) fica de fora.
// O código não traz o vencimento: vale a data escrita logo depois de "vencimento" na fatura ou no e-mail.
const m11 = (s: string) => { let t = 0, p = 2; for (let i = s.length - 1; i >= 0; i--) { t += Number(s[i]) * p; p = p === 9 ? 2 : p + 1; } const r = t % 11; return r < 2 ? 0 : r === 10 ? 1 : 11 - r; };
export function lerConsumo(txt: string): { codigo: string; valor: number } | null {
  const l = String(txt ?? '').replace(/\D/g, ''); if (!/^8[234][68]\d{45}$/.test(l)) return null;
  const dv = l[2] === '6' ? m10 : m11, b = [0, 12, 24, 36].map(i => l.slice(i, i + 12));
  if (b.some(x => dv(x.slice(0, 11)) !== Number(x[11]))) return null;
  const c = b.map(x => x.slice(0, 11)).join(''), valor = Number(c.slice(4, 15)) / 100;
  return dv(c.slice(0, 3) + c.slice(4)) === Number(c[3]) && valor > 0 ? { codigo: l, valor } : null;
}
export function dataDeVencimento(t: string): string | null {
  for (const m of t.matchAll(/vencimento/gi)) {
    const d = t.slice(m.index!, m.index! + 160).match(/(?<!\d)(\d{2})\/(\d{2})\/(20\d{2})(?!\d)/); if (!d) continue;
    const iso = `${d[3]}-${d[2]}-${d[1]}`, x = new Date(iso + 'T00:00:00Z'); if (!isNaN(+x) && x.toISOString().slice(0, 10) === iso) return iso;
  }
  return null;
}
export function consumosDoTexto(t: string, reserva = ''): Boleto[] {
  const a = [...t.matchAll(/(?<!\d)8[234][68]\d{8}[\s.-]*\d(?:\s*\d{11}[\s.-]*\d){3}(?!\d)/g)].map(m => lerConsumo(m[0])).filter(Boolean) as { codigo: string; valor: number }[];
  const vencimento = a.length ? dataDeVencimento(t) || dataDeVencimento(reserva) : null; if (!vencimento) return [];
  return [...new Map(a.map(x => [x.codigo, { linha: x.codigo.slice(0, 47), codigo: x.codigo, valor: x.valor, vencimento }])).values()];
}

// Barras "2 de 5 intercalado": 227 faixas claras e escuras; larga = 1, estreita = 0
const PAR: Record<string, number> = { '00110': 0, '10001': 1, '01001': 2, '11000': 3, '00101': 4, '10100': 5, '01100': 6, '00011': 7, '10010': 8, '01010': 9 };
function lerFaixa(px: Uint8Array): string | null {
  const w: number[] = []; let ini = 0;
  for (let i = 1; i <= px.length; i++) if (i === px.length || px[i] !== px[i - 1]) { w.push(i - ini); ini = i; }
  for (let i = px[0] ? 0 : 1; i + 227 <= w.length; i += 2) {
    const q = w.slice(i, i + 227), o = [...q].sort((a, b) => a - b); if (o[226] > 6 * o[0]) continue;
    const corte = (o[69] + o[182]) / 2, c = q.map(x => x > corte ? 1 : 0);
    if (c[0] || c[1] || c[2] || c[3] || !c[224] || c[225] || c[226]) continue;
    let s = '';
    for (let k = 0; k < 22; k++) {
      let a = '', b = ''; for (let j = 0; j < 5; j++) { a += c[4 + 10 * k + 2 * j]; b += c[5 + 10 * k + 2 * j]; }
      if (!(a in PAR) || !(b in PAR)) { s = ''; break; }
      s += `${PAR[a]}${PAR[b]}`;
    }
    if (s.length === 44 && dvGeral(s) === Number(s[4])) return s;
  }
  return null;
}
// Imagem do PDF: tipo 1 = preto e branco (1 bit), 2 = RGB, 3 = RGBA
export function boletoDaImagem(im: { width: number; height: number; kind: number; data: ArrayLike<number> }): Boleto | null {
  const { width: W, height: H, kind, data } = im, n = kind === 2 ? 3 : 4;
  if (!data || W < 227 || H < 5 || W > 12000) return null;
  for (const parte of [0.5, 0.25, 0.75, 0.1, 0.9]) {
    const y = Math.floor(H * parte), px = new Uint8Array(W);
    for (let x = 0; x < W; x++) px[x] = kind === 1 ? ((data[y * ((W + 7) >> 3) + (x >> 3)] >> (7 - (x & 7))) & 1 ? 0 : 1) : (data[(y * W + x) * n] + data[(y * W + x) * n + 1] + data[(y * W + x) * n + 2] < 384 ? 1 : 0);
    const s = lerFaixa(px); if (s) return lerLinha(linhaDe(s));
  }
  return null;
}

const CNPJS = ['31921290000130', '37360527000137'], NOSSAS = CNPJS.map(c => c.slice(0, 8));   // CNPJs da NOX 30 e da NOX 37 (públicos)
// Bancos e fornecedores usam o começo do CNPJ (ou do CPF) como senha do PDF: Itaú 3 números, Inter 6, BTG o CNPJ inteiro
export const senhasPossiveis = (cpf: string | null) => [...new Set([...CNPJS.flatMap(c => [3, 4, 5, 6, 8, 14].map(n => c.slice(0, n))), ...(cpf ? [3, 4, 5, 6, 11].map(n => cpf.slice(0, n)) : [])])];
export const cpfValido = (c: string) => { if (!/^\d{11}$/.test(c) || /^(\d)\1+$/.test(c)) return false; const d = (n: number) => { let s = 0; for (let i = 0; i < n; i++) s += Number(c[i]) * (n + 1 - i); const r = s * 10 % 11; return r === 10 ? 0 : r; }; return d(9) === Number(c[9]) && d(10) === Number(c[10]); };
// Número da nota dentro da chave da NF-e (44 dígitos), no nome do arquivo
// Chave escrita na nota (DANFE): quem emitiu e o número da nota
export const chavesDoTexto = (t: string) => [...new Set((t.match(/(?<!\d)\d{4}(?:\s?\d{4}){10}(?!\d)/g) || []).map(x => x.replace(/\s/g, '')))].filter(k => k.slice(20, 22) === '55' && cnpjValido(k.slice(6, 20)));
export const nfDaChave = (nome: string) => { const k = nome.match(/(?<!\d)\d{44}(?!\d)/)?.[0]; return k && k.slice(20, 22) === '55' ? String(Number(k.slice(25, 34))) : null; };
export const cnpjValido = (c: string) => { if (!/^\d{14}$/.test(c) || /^(\d)\1+$/.test(c)) return false; const d = (n: number) => { let s = 0; for (let i = 0; i < n; i++) s += Number(c[i]) * ((n - 1 - i) % 8 + 2); const r = s % 11; return r < 2 ? 0 : 11 - r; }; return d(12) === Number(c[12]) && d(13) === Number(c[13]); };
// O que o texto do boleto diz: quem recebe (CNPJs que não são da NOX), qual empresa paga e o número do documento
export function lerTexto(t: string) {
  const cn = [...new Set((t.match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?!\d)/g) || []).map(x => x.replace(/\D/g, '')).filter(cnpjValido))];
  const nossa = [...new Set(cn.map(c => NOSSAS.indexOf(c.slice(0, 8))).filter(i => i >= 0))];
  const numeros = [...new Set((t.match(/(?<![\d.,])\d{2,9}(?![\d])/g) || []).map(x => x.replace(/^0+/, '')).filter(x => x.length > 1))].slice(0, 200);
  return { cnpjs: cn.filter(c => !NOSSAS.includes(c.slice(0, 8))), empresa: nossa.length === 1 ? nossa[0] + 1 : null, numeros };
}
