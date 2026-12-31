// Lê o texto do comprovante em PDF do Itaú (sem rede nem banco)
export type Comprovante = { tipo: 'pix' | 'boleto' | 'outro'; codigo: string | null; valor: number; pago_em: string; documento: string | null };
const data = (s?: string) => { const m = s?.match(/(\d{2})\/(\d{2})\/(20\d{2})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const reais = (s?: string) => { const m = s?.match(/([\d.]*\d,\d{2})/); return m ? Number(m[1].replace(/\./g, '').replace(',', '.')) : null; };
const depois = (t: string, r: RegExp) => { const m = t.match(r); return m ? t.slice(m.index! + m[0].length, m.index! + m[0].length + 90) : undefined; };

export function lerComprovante(bruto: string): Comprovante | null {
  const t = String(bruto ?? '').replace(/\s+/g, ' ').trim();
  if (!/comprovante de (transfer|pagamento|pix)/i.test(t) || /agendamento|agendad[oa]/i.test(t)) return null;   // agendado ainda não é pagamento
  const codigo = t.match(/\bE\d{8}20\d{6}\d{4}[0-9A-Za-z]{11}\b/)?.[0] ?? null, boleto = /comprovante de pagamento de boleto/i.test(t);
  const valor = boleto ? reais(depois(t, /valor do pagamento/i)) : reais(depois(t, /dados da transação\s+valor/i) ?? depois(t, /\bvalor\b/i));
  const pago = data(depois(t, boleto ? /data do pagamento/i : /data da transferência|data do pagamento|data da transação/i)) ?? data(depois(t, /transação efetuada em/i));
  if (!valor || !pago) return null;
  const bloco = t.match(boleto ? /dados do beneficiário(.*?)dados da transação/i : /dados do recebedor(.*?)dados da transação/i)?.[1] ?? '', doc = bloco.match(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/)?.[0]?.replace(/\D/g, '') ?? null;
  return { tipo: boleto ? 'boleto' : codigo ? 'pix' : 'outro', codigo, valor, pago_em: pago, documento: doc };
}

// CPF de pessoa aparece só em parte, como no comprovante do banco
export function mascarar(doc: string): string {
  const d = String(doc ?? '').replace(/\D/g, '');
  return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : '';
}
