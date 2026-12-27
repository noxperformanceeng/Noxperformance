#!/usr/bin/env python3
"""Triagem local de planilha legada NOX; não é importador de BOM.
Lê somente abas industriais e primeiras cinco colunas. Nunca modifica o arquivo,
nunca envia dados. --codigos emite candidatos para cruzamento autorizado.
Requer openpyxl (uso local); não usa valores de custos/preços.
"""
import argparse
import json
import re
from openpyxl import load_workbook

FAMILIAS = {"PRESSURIZAÇÕES", "ABAFADORES", "TUBO DAGUA", "DEFLETORES", "PONTEIRAS", "DOWNPIPE"}
PADRAO = re.compile(r"(?:[0-9]{7}|(?:NX|DF-|CX-|ITK|PRESS)[A-Z0-9./_-]+)")
EAN = re.compile(r"\d{13}")

def normalizar(x):
    if isinstance(x, float) and x.is_integer():
        return str(int(x))
    return str(x).strip().upper() if x is not None else ""

def analisar(arquivo, incluir_codigos=False):
    w = load_workbook(arquivo, read_only=True, data_only=True, keep_links=False)
    produtos, componentes = set(), set()
    abas = []
    try:
        for nome in w.sheetnames:
            if not (nome.startswith("INTAKE ") or nome in FAMILIAS):
                continue
            n, m = 0, 0
            for row in w[nome].iter_rows(max_col=5, values_only=True):
                a,b,c,d,e = map(normalizar,row)
                sku,ean,desc = (a,e,b) if nome=="DEFLETORES" else (a,b,c)
                if EAN.fullmatch(ean) and PADRAO.fullmatch(sku) and desc:
                    produtos.add(sku)
                    n += 1
                    continue
                v=b if nome=="TUBO DAGUA" else a
                if PADRAO.fullmatch(v) and desc and not EAN.fullmatch(ean):
                    componentes.add(v)
                    m += 1
            abas.append({"aba":nome,"linhas_produto_candidatas":n,"linhas_com_codigo_componente_candidatas":m})
    finally:
        w.close()
    res={"executavel":False,"abas":abas,"produtos_candidatos":len(produtos),"componentes_candidatos":len(componentes),"linhas_componentes_candidatas":sum(x["linhas_com_codigo_componente_candidatas"] for x in abas),"nota":"Heurística SKU + formato EAN de 13 dígitos, não valida EAN, não associa componente a kit, não interpreta quantidades/unidades/variantes e não lê abas financeiras."}
    if incluir_codigos:
        res["codigos"]={"produtos":sorted(produtos),"componentes":sorted(componentes)}
    return res

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("arquivo")
    p.add_argument("--codigos",action="store_true",help="Incluir somente códigos candidatos, sem preços")
    a=p.parse_args()
    print(json.dumps(analisar(a.arquivo,a.codigos),ensure_ascii=False,indent=2))

if __name__=="__main__":
    main()
