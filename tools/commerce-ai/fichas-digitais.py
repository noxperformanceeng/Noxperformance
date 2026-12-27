#!/usr/bin/env python3
"""Homologação local de fichas legadas. Nenhuma escrita no ERP, nenhuma aprovação implícita.
Dependência local: openpyxl. Extrai evidências de XLSX, cruza snapshot cadastral autorizado e gera JSON privado.
"""
import argparse, hashlib, json, re, unicodedata
from pathlib import Path
from collections import defaultdict, Counter
from decimal import Decimal, InvalidOperation
from openpyxl import load_workbook

FAMILIAS={"PRESSURIZAÇÕES","ABAFADORES","TUBO DAGUA","DEFLETORES","PONTEIRAS","DOWNPIPE"}
COD=re.compile(r"[A-Z0-9][A-Z0-9.,/_-]{0,39}$")
EAN=re.compile(r"\d{13}$")
PIECES={"UN","PC","PÇ","PCS","PAR","KIT"}
def txt(v):
    if v is None:return ""
    if isinstance(v,float) and v.is_integer():return str(int(v))
    return str(v).strip()
def norm(v):return unicodedata.normalize("NFC",txt(v)).upper()
def limpa(v):return " ".join(unicodedata.normalize("NFKD",norm(v)).encode("ascii","ignore").decode().split())
def codigo(v):return norm(v) if COD.fullmatch(norm(v)) and re.search(r"\d",norm(v)) else None
def ref(f,aba,linha):return {"fonte":f,"aba":aba,"linha":linha}
def hashfile(p):
    with open(p,"rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()
def row_linha(f,aba,n,a,b,c):
    desc=b if aba=="DEFLETORES" else c
    raw=b if aba=="TUBO DAGUA" else a
    cod=codigo(raw)
    de=limpa(desc)
    # Código explícito dentro da descrição é candidato secundário, jamais associação por similaridade.
    emb=re.findall(r"\b(?:[24]00[.]?\d{4}|DF-\d+|NX\d+(?:/\d+)?|CX-\d+)\b",norm(desc))
    hints=sorted({x.replace(".","") if re.fullmatch(r"[24]00[.]\d{4}",x) else x for x in emb})
    serv=bool(re.match(r"^(?:\d+\s+)?(?:MONTAGEM|SOLDA|PINTURA|GRAVACAO|POLIMENTO|CUSTO|MAO DE OBRA|USINAGEM|CORTE A LASER)\b",de))
    filtro=bool(re.match(r"^(?:\d+\s+)?FILTRO\b",de))
    defletor=bool(re.match(r"^(?:\d+\s+)?DEFLETOR\b",de)) and aba!="DEFLETORES"
    bruto=bool(re.match(r"^(?:\d+\s+)?(?:MACICO|ALUMINIO REDONDO|TUBO SCH40)\b",de))
    return {"origem":ref(f,aba,n),"descricao":desc,"sku":cod,"candidatos_embutidos":hints,
      "categoria":"servico" if serv else "filtro_opcional" if filtro else "defletor_opcional" if defletor else "materia_prima_revisar" if bruto else "componente","chave_texto":de}
def extrair(p,f):
    w=load_workbook(p,read_only=True,data_only=True,keep_links=False); fichas=[]; orfas=[]
    try:
      for aba in w.sheetnames:
        if not (aba.startswith("INTAKE ") or aba in FAMILIAS):continue
        isint=aba.startswith("INTAKE ")
        # Blocos delimitados por linhas vazias ou cabeçalhos explícitos. Não atravessar blocos.
        bloco=[];cab=None;segmentos=[]
        for idx,r in enumerate(w[aba].iter_rows(max_col=5,values_only=True),1):
          a,b,c,d,e=map(txt,r);desc=b if aba=="DEFLETORES" else c
          # Somente presença das colunas auxiliares delimita título/total; jamais guardar preço.
          raiz=codigo(a) if EAN.fullmatch(e if aba=="DEFLETORES" else b) and desc else None
          header=norm(a) in {"SKU","NCM"} or norm(desc)=="PRODUTO"
          blank=not(a or b or c)
          if header or blank:
            if bloco:segmentos.append(bloco);bloco=[]
            continue
          if not desc:continue
          # Título sem código ou valor auxiliar nos intakes/downpipe; prefixo explícito de família.
          titulo=not raiz and not a and not b and not d and not e and (limpa(desc).startswith("INTAKE ") or limpa(desc).startswith("DOWNPIPE "))
          if titulo and bloco:segmentos.append(bloco);bloco=[]
          bloco.append((idx,a,b,c,raiz,titulo,e))
        if bloco:segmentos.append(bloco)
        for seg in segmentos:
          roots=[(i,r) for i,r in enumerate(seg) if r[4]]
          if not roots:
            # Sem SKU raiz explícito: grupo separado, não associa por nome a um SKU.
            # Evita tabelas de preços/ref antes da seção real (não iniciadas por título).
            if seg[0][5]:
              orfas.append({"origem":ref(f,aba,seg[0][0]),"titulo":seg[0][3],
                  "linhas":[row_linha(f,aba,*r[:4]) for r in seg[1:]],"estado":"sem_sku_raiz"})
            continue
          if isint:
            antes=seg[:roots[0][0]];titulo=next((r[3] for r in antes if r[5]),"")
            base=[row_linha(f,aba,*r[:4]) for r in antes if not r[5]]
            entre=[row_linha(f,aba,*r[:4]) for r in seg[roots[0][0]+1:] if not r[4] and not r[5]]
            for pos,r in roots:
              variante=r[3]; desc=limpa(variante)
              # Variante explícita: filtros e defletor ficam somente como candidatos/excluídos,
              # sem deduzir inclusão de 'completo' ou prefixo do SKU.
              linhas=[]
              for x in base+entre:
                z=dict(x);cat=x["categoria"];orig=x["origem"]
                if cat=="filtro_opcional":
                  if "SEM FILTRO" in desc:z["escopo"]="excluido_pelo_rotulo"
                  elif ("K&N" in desc and "K&N" in norm(x["descricao"])) or ("FILTRO RS" in desc and "FILTRO RS" in limpa(x["descricao"])):z["escopo"]="candidato_variante"
                  else:z["escopo"]="opcional_revisar"
                elif cat=="defletor_opcional":
                  z["escopo"]="excluido_pelo_rotulo" if "SEM DEFLETOR" in desc else "candidato_variante" if re.search(r"(?:COM|\+) DEFLETOR",desc) else "opcional_revisar"
                else:z["escopo"]="base_candidata" if orig["linha"]<roots[0][1][0] else "entre_variantes_revisar"
                linhas.append(z)
              fichas.append({"sku":r[4],"ean":r[2],"titulo":titulo or variante,"variante":variante,"origem":ref(f,aba,r[0]),"linhas":linhas,"layout":"variantes_intake"})
          else:
            for j,(pos,r) in enumerate(roots):
              end=roots[j+1][0] if j+1<len(roots) else len(seg)
              diretas=[row_linha(f,aba,*v[:4]) for v in seg[pos+1:end] if not v[5]]
              # Variante sem material próprio não herda a ficha anterior automaticamente.
              fichas.append({"sku":r[4],"ean":r[2] if aba!="DEFLETORES" else r[6],"titulo":r[2] if aba=="DEFLETORES" else r[3],"variante":None,"origem":ref(f,aba,r[0]),"linhas":[dict(x,escopo="direta_candidata") for x in diretas],"layout":"raiz_antes_das_linhas" if diretas else "sku_sem_linhas_proprias"})
    finally:w.close()
    return {"fonte":f,"sha256":hashfile(p),"fichas":fichas,"grupos_sem_sku":orfas}
def evidencias(caminhos):
    a=extrair(caminhos[0],"com_sku");b=extrair(caminhos[1],"historica")
    return [a,b]
def codigos(fontes):
    out=set()
    for f in fontes:
      for s in f["fichas"]:
        out.add(s["sku"])
        for x in s["linhas"]:
          if x["sku"]:out.add(x["sku"])
          out.update(x["candidatos_embutidos"])
    return sorted(out)
def decimal(v):
    try:
      d=Decimal(v.replace(",","."))
      return d if d.is_finite() and d>0 and d<Decimal("1000000") else None
    except (InvalidOperation,AttributeError):return None
def numero(d):return format(d.normalize(),"f") if d is not None else None
def quantidade(desc,unidade,tipo):
    d=limpa(desc);u=norm(unidade);q=None;regra=None
    # Comprimento explícito no início ("300MM DE ...") ou corte único de tubo ("1 TUBO ... X 110MM").
    lead=re.match(r"^(\d+(?:[.,]\d+)?)\s*(MM|CM|MT|M)\b",d)
    cont=re.match(r"^(\d+(?:[.,]\d+)?)\s+(?![/])",d)
    if lead:
      q=decimal(lead[1]);regra="comprimento_explicito"
      if q is not None:q*= {"MM":Decimal("0.001"),"CM":Decimal("0.01"),"MT":Decimal(1),"M":Decimal(1)}[lead[2]]
    elif cont and re.match(r"^\d+(?:[.,]\d+)?\s+(?:TUBOS?|CHAPAS? BARRA CHATA)\b",d):
      lens=re.findall(r"\b(\d+(?:[.,]\d+)?)\s*MM\b",d)
      if len(lens)==1 and u in {"M","MM","CM"}:
        v=decimal(lens[0]);n=decimal(cont[1]);q=v*n/1000 if v is not None and n is not None else None;regra="corte_comprimento_candidato"
      elif u in PIECES and tipo not in {"materia_prima","insumo"}:return {"valor":numero(decimal(cont[1])),"unidade":u,"regra":"contagem_candidata","validada":False}
    elif cont and u in PIECES:return {"valor":numero(decimal(cont[1])),"unidade":u,"regra":"contagem_candidata","validada":False}
    if q is not None and u in {"M","MM","CM"}:
      q*= {"M":Decimal(1),"MM":Decimal(1000),"CM":Decimal(100)}[u]
      return {"valor":numero(q),"unidade":u,"regra":regra,"validada":False}
    return {"valor":None,"unidade":u or None,"regra":"revisar_quantidade_unidade","validada":False}
def conciliar(fontes,catalogo,quando):
    # Snapshot só leitura; não aceita seleção por descrição ou correspondência aproximada.
    if not isinstance(catalogo,list):raise ValueError("Snapshot inválido")
    idx=defaultdict(list)
    for p in catalogo:
      idx[norm(p["codigo"])].append(p)
    def match(sku):
      if not sku:return {"estado":"sem_sku","produto":None}
      ps=idx.get(norm(sku),[]);ativos=[p for p in ps if p["situacao"]=="ativo"]
      if len(ativos)!=1:return {"estado":"ambiguo" if len(ativos)>1 else "inativo" if ps else "nao_encontrado","produto":None}
      p=ativos[0]
      return {"estado":"ativo_unico","produto":p}
    por=defaultdict(list)
    for f in fontes:
      for x in f["fichas"]:por[x["sku"]].append(x)
    fichas=[]
    for sku,fs in sorted(por.items()):
      p=match(sku);pri=[x for x in fs if x["origem"]["fonte"]=="com_sku"];old=[x for x in fs if x["origem"]["fonte"]=="historica"]
      escolhas=pri or old;principal=escolhas[0];problemas=["revisao_engenharia_obrigatoria"]
      if len(escolhas)>1:problemas.append("sku_repetido_na_fonte_principal")
      if not pri:problemas.append("somente_fonte_historica")
      if not old:problemas.append("sem_fonte_historica_correspondente")
      if p["estado"]!="ativo_unico":problemas.append("produto_"+p["estado"])
      prod=p["produto"] or {}
      if not prod.get("unidade"):problemas.append("unidade_raiz_pendente")
      if prod.get("gtin") and principal.get("ean") and txt(prod["gtin"])!=principal["ean"]:problemas.append("ean_divergente")
      if not principal["linhas"]:problemas.append("sem_linhas_proprias_nao_herdar")
      if principal["origem"]["aba"].startswith("INTAKE "):problemas.append("validar_politica_atual_kit_completo_filtro_nox")
      oldrows=defaultdict(list)
      for o in old:
        for x in o["linhas"]:oldrows[x["chave_texto"]].append(x)
      linhas=[]
      for l in principal["linhas"]:
        x=dict(l);m=match(x["sku"]);candidate=None
        if not x["sku"] and len(x["candidatos_embutidos"])==1:candidate=match(x["candidatos_embutidos"][0])
        x["erp"]=m;x["erp_candidato_textual"]=candidate
        pr=m["produto"] or {};x["quantidade_candidata"]=quantidade(x["descricao"],pr.get("unidade"),pr.get("tipo"))
        x["evidencia_historica"]=[{"origem":o["origem"],"sku":o["sku"],"escopo":o["escopo"]} for o in oldrows.get(x["chave_texto"],[])] if pri else []
        x["pendencias"]=[]
        if x["categoria"]=="servico":x["pendencias"].append("servico_nao_e_componente_estoque")
        elif x["escopo"]=="excluido_pelo_rotulo":x["pendencias"].append("exclusao_historica_confirmar")
        else:
          if m["estado"]!="ativo_unico":x["pendencias"].append("componente_"+m["estado"])
          if not pr.get("unidade"):x["pendencias"].append("unidade_pendente")
          if x["quantidade_candidata"]["valor"] is None:x["pendencias"].append("quantidade_pendente")
          if x["categoria"]=="materia_prima_revisar" or pr.get("tipo")=="materia_prima":x["pendencias"].append("materia_prima_vs_submontagem")
          if x["categoria"] in {"filtro_opcional","defletor_opcional"} or x["escopo"]=="entre_variantes_revisar":x["pendencias"].append("escopo_variante_pendente")
        if principal["origem"]["aba"].startswith("INTAKE "):
          if "INOX" in x["chave_texto"] or ("TUBO" in x["chave_texto"] and "INOX" in limpa(pr.get("descricao"))):x["pendencias"].append("material_atual_inox_aluminio")
          if x["categoria"]=="filtro_opcional":x["pendencias"].append("validar_filtro_atual_nox")
        if x["sku"] and any(o["sku"] and o["sku"]!=x["sku"] for o in x["evidencia_historica"]):x["pendencias"].append("sku_divergente_entre_fontes")
        linhas.append(x)
      if any(len(x["pendencias"]) for x in linhas):problemas.append("linhas_com_pendencias")
      # Sem fusão entre fontes. Diferenças de texto por variante continuam evidência separada.
      keys=set(x["chave_texto"] for x in principal["linhas"])
      divergencias=[{"origem":o["origem"],"descricao":o["descricao"],"sku":o["sku"]} for grupo in oldrows.values() for o in grupo if o["chave_texto"] not in keys] if pri else []
      if divergencias:problemas.append("linhas_historicas_diferentes")
      ids=Counter(x["sku"] for x in linhas if x["sku"] and x["escopo"]!="excluido_pelo_rotulo")
      if any(v>1 for v in ids.values()):problemas.append("componentes_repetidos_nao_somar_automaticamente")
      # IDs de revisão dependem da origem e do conteúdo, não são IDs produtivos.
      estrutura=prod.get("estrutura") or []
      ids_plan={x["erp"]["produto"]["id"] for x in linhas if x["erp"]["produto"] and x["categoria"]!="servico" and x["escopo"]!="excluido_pelo_rotulo"}
      ids_erp={str(x["componente_id"]) for x in estrutura}
      confronto={"relacoes_erp":len(estrutura),"codigos_candidatos_em_ambas":len(ids_plan&ids_erp),"somente_planilha":len(ids_plan-ids_erp),"somente_erp":len(ids_erp-ids_plan)}
      if estrutura:problemas.append("conferir_estrutura_erp_existente")
      body={"confronto_estrutura":confronto,"sku":sku,"principal":principal["origem"],"erp":p,"linhas":linhas,"fontes":[{"origem":x["origem"],"titulo":x["titulo"],"variante":x["variante"],"layout":x["layout"]} for x in fs],"divergencias":divergencias,"pendencias":problemas}
      rev=hashlib.sha256(json.dumps(body,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
      fichas.append(dict(body,versao=rev,estado="proposta_revisao",executavel=False,titulo=principal["titulo"],variante=principal["variante"]))
    return {"schema":"nox-fichas-homologacao-v1","gerado_em":quando,"executavel":False,"fontes":[{"fonte":f["fonte"],"sha256":f["sha256"]} for f in fontes],"fichas":fichas,"grupos_sem_sku":[o for f in fontes for o in f["grupos_sem_sku"]]}
def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("--com-sku",required=True);parser.add_argument("--historica",required=True);parser.add_argument("--catalogo");parser.add_argument("--quando");parser.add_argument("--saida");parser.add_argument("--codigos",action="store_true");a=parser.parse_args()
    fontes=evidencias([a.com_sku,a.historica])
    if a.codigos:print(json.dumps(codigos(fontes),ensure_ascii=False));return
    if not(a.catalogo and a.quando and a.saida):parser.error("Informe snapshot, data e saída privados")
    p=Path(a.saida);p.parent.mkdir(parents=True,exist_ok=True)
    res=conciliar(fontes,json.loads(Path(a.catalogo).read_text()),a.quando)
    with p.open("x",encoding="utf-8") as f:json.dump(res,f,ensure_ascii=False,separators=(",",":"))
    print(json.dumps({"fichas":len(res["fichas"]),"grupos_sem_sku":len(res["grupos_sem_sku"]),"linhas":sum(len(x["linhas"]) for x in res["fichas"]),"raizes_ativas":sum(x["erp"]["estado"]=="ativo_unico" for x in res["fichas"]),"executavel":False},ensure_ascii=False))
if __name__=="__main__":main()
