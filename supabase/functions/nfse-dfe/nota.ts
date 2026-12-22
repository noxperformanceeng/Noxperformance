// ERP NOX · leitura do XML da NFS-e nacional (nota ou evento) devolvido pelo portal, só com os campos que o sistema usa.
const bloco = (x: string, t: string) => (x.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`)) || [])[1] ?? '';
const limpo = (t: string) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

export function lerNfse(xml: string, chave: string): Record<string, unknown> | null {
  if (/<evento[\s>]/i.test(xml) && !/<nNFSe>/.test(xml)) {
    // 101101 cancelamento · 105102 cancelamento por substituição · 105104 deferido pelo fisco · 305101 por ofício
    return /<e(101101|105102|105104|305101)[\s>]/.test(xml) ? { tipo: 'cancelamento', chave: limpo(bloco(xml, 'chNFSe')) || chave } : null;
  }
  const emit = bloco(xml, 'emit'), toma = bloco(xml, 'toma'), prest = bloco(xml, 'vServPrest');
  const nota = { tipo: 'nota', chave, numero: limpo(bloco(xml, 'nNFSe')), data_emissao: (bloco(xml, 'dhEmi') || bloco(xml, 'dhProc')).trim().slice(0, 10),
    prestador_doc: limpo(bloco(emit, 'CNPJ') || bloco(emit, 'CPF')), prestador_nome: limpo(bloco(emit, 'xNome')), tomador_doc: limpo(bloco(toma, 'CNPJ') || bloco(toma, 'CPF')),
    valor_servico: Number(bloco(prest, 'vServ')), valor_liquido: Number(bloco(xml, 'vLiq')) || null, descricao: limpo(bloco(xml, 'xDescServ')) };
  if (!nota.numero || !/^\d{4}-\d{2}-\d{2}$/.test(nota.data_emissao) || !(nota.valor_servico > 0)) throw new Error('NFS-e sem número, data ou valor');
  return nota;
}
