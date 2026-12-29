// Leitura da fatura da EDP (sem rede nem banco): texto do e-mail, código Pix e boleto do PDF.
export const digitos = (t: unknown) => String(t ?? '').replace(/\D/g, '');
const MESES = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];

export function textoDoHtml(h: string) {
  return h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/[|\s\u00a0]+/g, ' ').trim();
}

export function crcPix(t: string) {   // CRC-16/CCITT do padrão Pix
  let c = 0xffff;
  for (const b of new TextEncoder().encode(t)) { c ^= b << 8; for (let i = 0; i < 8; i++) c = (c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1) & 0xffff; }
  return c.toString(16).toUpperCase().padStart(4, '0');
}
export function lerPix(p: string) {   // campos "id + tamanho + valor"
  const campos = (s: string) => { const o: Record<string, string> = {}; let i = 0;
    while (i + 4 <= s.length) { const n = Number(s.slice(i + 2, i + 4)); if (!Number.isInteger(n) || i + 4 + n > s.length) return null; o[s.slice(i, i + 2)] = s.slice(i + 4, i + 4 + n); i += 4 + n; }
    return i === s.length ? o : null; };
  const c = campos(p); if (!c || crcPix(p.slice(0, -4)) !== p.slice(-4)) return null;
  return { chave: campos(c['26'] || '')?.['01'] || '', valor: Number(c['54'] || NaN), nome: c['59'] || '' };
}

export function lerFatura(corpo: string) {
  const t = textoDoHtml(corpo);
  const m = t.match(/\b([A-Z]{3})\/(20\d\d)\s+(\d[\d.\-]{8,25}\d)\b/), n = t.match(/(\d{2})\/(\d{2})\/(20\d\d)\s+[\d.]+\s*kWh\s+(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i);
  const im = m ? MESES.indexOf(m[1]) : -1;
  if (!m || !n || im < 0) return null;
  return { mes: `${String(im + 1).padStart(2, '0')}/${m[2]}`, instalacao: digitos(m[3]), vencimento: `${n[3]}-${n[2]}-${n[1]}`, valor: Number(n[4].replace(/\./g, '').replace(',', '.')),
    pix: t.match(/000201\d{2}.{40,400}?6304[0-9A-F]{4}/)?.[0] || null };
}

// Linha digitável no PDF: só vale se o valor do boleto for o da fatura
export function lerBoleto(texto: string, valor: number) {
  for (const x of texto.matchAll(/(\d{5})\.?(\d{5})\s+(\d{5})\.?(\d{6})\s+(\d{5})\.?(\d{6})\s+(\d)\s+(\d{14})/g)) {
    const l = x.slice(1).join(''); if (Number(l.slice(-10)) === Math.round(valor * 100)) return l;
  }
  return null;
}

// O que impede o lançamento (vazio = tudo certo)
export function conferir(f: NonNullable<ReturnType<typeof lerFatura>>, cfg: { instalacao: string | null; pix_chave: string | null }) {
  if (!cfg.instalacao || !cfg.pix_chave) return 'o leitor está sem a instalação ou a chave Pix da EDP cadastradas';
  if (f.instalacao !== digitos(cfg.instalacao)) return 'a instalação da fatura não é a do galpão';
  const p = f.pix ? lerPix(f.pix) : null;
  if (!p) return 'o código Pix do e-mail não veio ou está incompleto';
  if (p.chave !== cfg.pix_chave) return 'ATENÇÃO, a chave Pix não é a que a EDP sempre usou (pode ser golpe)';
  if (Math.abs(p.valor - f.valor) > 0.001) return 'o valor do Pix é diferente do valor da fatura';
  return null;
}
