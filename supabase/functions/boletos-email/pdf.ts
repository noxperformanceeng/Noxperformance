// Abre o PDF e devolve os boletos que estão nele, um por código de barras.
import { extractText, getDocumentProxy, getResolvedPDFJS } from 'npm:unpdf@0.12.1';
import { type Boleto, boletoDaImagem, boletosDoTexto, lerTexto } from './codigo.ts';

const PAGINAS = 12;
export type Achado = Boleto & ReturnType<typeof lerTexto>;
export async function lerPdf(bytes: Uint8Array): Promise<{ achados: Achado[]; erro: string | null }> {
  let pdf: any;
  try { pdf = await getDocumentProxy(bytes.slice()); } catch (e) { return { achados: [], erro: (e as Error).name === 'PasswordException' ? 'senha' : 'ilegivel' }; }
  const textos = (await extractText(pdf, { mergePages: false })).text as string[], achados = new Map<string, Achado>();
  const { OPS } = await getResolvedPDFJS();
  for (let n = 1; n <= Math.min(pdf.numPages, PAGINAS); n++) {
    const t = textos[n - 1] || ''; let lista = boletosDoTexto(t);
    if (!lista.length && (!t.trim() || /vencimento|benefici|boleto|pagador/i.test(t))) {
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
  return { achados: [...achados.values()], erro: null };
}
