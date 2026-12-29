// Abre o PDF e devolve os boletos que estão nele, um por código de barras.
import { extractText, getDocumentProxy, getResolvedPDFJS } from 'npm:unpdf@0.12.1';
import { type Boleto, boletoDaImagem, boletosDoTexto, chavesDoTexto, consumosDoTexto, lerTexto } from './codigo.ts';

// Abrir imagens gasta muito: só em PDF pequeno, sem código escrito no texto (nem código sem valor, como o do cartão) e em até 3 páginas
const PAGINAS = 12, PESADO = 2_000_000, COM_IMAGEM = 3, CODIGO = /\d{5}\.?\d{5}\s*\d{5}\.?\d{6}\s*\d{5}\.?\d{6}\s*\d\s*\d{14}/;
export type Achado = Boleto & ReturnType<typeof lerTexto>;
export async function lerPdf(bytes: Uint8Array, senhas: string[] = [], textoDoEmail = ''): Promise<{ achados: Achado[]; erro: string | null; chaves: string[]; empresa: number | null }> {
  let pdf: any;
  for (const password of [undefined, ...senhas]) {
    try { pdf = await getDocumentProxy(bytes.slice(), password ? { password } : {}); break; }
    catch (e) { if ((e as Error).name !== 'PasswordException') return { achados: [], erro: 'ilegivel', chaves: [], empresa: null }; }
  }
  if (!pdf) return { achados: [], erro: 'senha', chaves: [], empresa: null };
  const textos = (await extractText(pdf, { mergePages: false })).text as string[], achados = new Map<string, Achado>();
  const { OPS } = await getResolvedPDFJS(); let imagens = bytes.length > PESADO || textos.some(t => CODIGO.test(t)) || consumosDoTexto(textos.join('\n'), textoDoEmail).length ? 0 : COM_IMAGEM;
  for (let n = 1; n <= Math.min(pdf.numPages, PAGINAS); n++) {
    const t = textos[n - 1] || ''; let lista = boletosDoTexto(t);
    if (!lista.length && imagens > 0 && (!t.trim() || /vencimento|benefici|boleto|pagador/i.test(t))) {
      imagens--;
      const p = await pdf.getPage(n), o = await p.getOperatorList(), vistas = new Set<string>();
      for (let i = 0; i < o.fnArray.length && !lista.length; i++) {
        let im: any = null;
        if (o.fnArray[i] === OPS.paintInlineImageXObject) im = o.argsArray[i][0];
        else if (o.fnArray[i] === OPS.paintImageXObject) {
          const id = String(o.argsArray[i][0]); if (vistas.has(id)) continue; vistas.add(id);
          im = await Promise.race([new Promise(r => (id.startsWith('g_') ? p.commonObjs : p.objs).get(id, r)), new Promise(r => setTimeout(() => r(null), 3000))]);
        }
        const b = im && boletoDaImagem(im); if (b) lista = [b];
      }
    }
    for (const b of lista) if (!achados.has(b.linha)) achados.set(b.linha, { ...b, ...lerTexto(t) });
  }
  const tudo = textos.slice(0, PAGINAS).join('\n');
  if (!achados.size) for (const b of consumosDoTexto(tudo, textoDoEmail)) achados.set(b.linha, { ...b, ...lerTexto(tudo) });
  return { achados: [...achados.values()], erro: null, chaves: chavesDoTexto(tudo), empresa: lerTexto(tudo).empresa };
}
