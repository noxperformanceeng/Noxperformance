// Código de barras da guia/boleto: confere os dígitos verificadores e devolve o valor e o vencimento que estão dentro dele.
const m10 = (s: string) => { let t = 0, p = 2; for (let i = s.length - 1; i >= 0; i--) { const x = Number(s[i]) * p; t += x > 9 ? x - 9 : x; p = p === 2 ? 1 : 2; } return (10 - t % 10) % 10; };
const m11 = (s: string) => { let t = 0, p = 2; for (let i = s.length - 1; i >= 0; i--) { t += Number(s[i]) * p; p = p === 9 ? 2 : p + 1; } const r = t % 11; return r < 2 ? 0 : 11 - r; };
export type Barras = { linha: string; valor: number; vencimento: string | null };

export function lerBarras(txt: string): Barras | null {
  const l = String(txt ?? '').replace(/\D/g, '');
  if (l.length === 48 && l[0] === '8') {                       // guia (arrecadação): 4 blocos de 11 + dígito
    const dv = '67'.includes(l[2]) ? m10 : '89'.includes(l[2]) ? m11 : null, b = [0, 12, 24, 36].map(i => l.slice(i, i + 12));
    if (!dv || b.some(x => dv(x.slice(0, 11)) !== Number(x[11]))) return null;
    const c = b.map(x => x.slice(0, 11)).join('');
    if (dv(c.slice(0, 3) + c.slice(4)) !== Number(c[3])) return null;
    return { linha: l, valor: Number(c.slice(4, 15)) / 100, vencimento: null };
  }
  if (l.length === 47) {                                        // boleto de banco
    if (m10(l.slice(0, 9)) !== Number(l[9]) || m10(l.slice(10, 20)) !== Number(l[20]) || m10(l.slice(21, 31)) !== Number(l[31])) return null;
    const f = Number(l.slice(33, 37)), d = f ? new Date(Date.UTC(2025, 1, 22) + (f - 1000) * 864e5).toISOString().slice(0, 10) : null;   // fator reiniciado em 22/02/2025
    return { linha: l, valor: Number(l.slice(37)) / 100, vencimento: d };
  }
  return null;
}
// Todos os códigos válidos dentro do texto de um PDF
export function barrasDoTexto(t: string): Barras[] {
  const achados = [...t.matchAll(/(?:\d{11}[\s.-]*\d[\s]*){4}|\d{5}\.?\d{5}\s+\d{5}\.?\d{6}\s+\d{5}\.?\d{6}\s+\d\s+\d{14}/g)].map(m => lerBarras(m[0])).filter(Boolean) as Barras[];
  return [...new Map(achados.map(x => [x.linha, x])).values()];
}

const br = (d: string) => d.split('-').reverse().join('/'), brl = (v: number) => 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Confere a conta com o documento. valorCerto só vem quando o código do documento é válido e mostra outro valor.
export function conferirDocumento(c: { valor: number; vencimento: string; barras: string | null }, texto: string, nome: string) {
  const doTexto = barrasDoTexto(texto), daConta = lerBarras(c.barras || ''), lista = doTexto.length ? doTexto : daConta ? [daConta] : [];
  const igual = lista.find(x => Math.abs(x.valor - c.valor) < 0.005), valores = [...new Set(lista.map(x => x.valor))];
  const n = nome.match(/VENC-(\d{2})-(\d{2})/), vNome = n ? `${n[1]}/${n[2]}` : null, venc = br(c.vencimento);
  const vDoc = (igual ?? lista[0])?.vencimento, vencOk = vDoc ? vDoc === c.vencimento : texto.includes(venc) ? true : vNome ? venc.startsWith(vNome) : null;
  const onde = doTexto.length ? 'no PDF' : 'no código de barras da guia (o PDF é uma imagem)';
  if (!lista.length) return { ok: false, valorCerto: null, texto: 'Não consegui ler o valor no documento: precisa de conferência visual.' };
  if (!igual) return { ok: false, valorCerto: valores.length === 1 ? valores[0] : null, texto: `O documento mostra ${valores.map(brl).join(' ou ')} e a conta estava com ${brl(c.valor)}.` };
  if (doTexto.length && daConta && !doTexto.some(x => x.linha === daConta.linha)) return { ok: false, valorCerto: null, texto: `O valor ${brl(c.valor)} confere, mas o código de barras da conta é diferente do que está no documento.` };
  if (vencOk === false) return { ok: false, valorCerto: null, texto: `O valor ${brl(c.valor)} confere, mas o vencimento do documento é ${vDoc ? br(vDoc) : vNome} e a conta está com ${venc}.` };
  return { ok: true, valorCerto: null, texto: `Está certo: ${brl(c.valor)} ${onde}${vencOk ? ` e vencimento ${venc}` : ''}.` };
}
