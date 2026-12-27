import importlib.util, tempfile, unittest
from pathlib import Path
from openpyxl import Workbook
spec=importlib.util.spec_from_file_location("f",Path(__file__).with_name("fichas-digitais.py"))
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
def workbook(p,sku=True):
 w=Workbook();w.active.title="C.F.O";w.active.append(["NX999","7900000000000","NÃO IMPORTAR"])
 s=w.create_sheet("INTAKE TESTE");s.append([None,None,"INTAKE TESTE"]);s.append([4000001 if sku else None,None,"1 TUBO 2 X 160MM",12,3]);s.append([4000001 if sku else None,None,"1 TUBO 2 X 90MM",12,3]);s.append(["DF-001" if sku else None,None,"1 DEFLETOR",10,10]);s.append([None,None,"MONTAGEM COMPLEXA",0,0]);s.append(["ITK001","7900000000001","SEM FILTRO SEM DEFLETOR",None,100]);s.append([None,None,"FILTRO RS",20,20]);s.append([None,None,"FILTRO K&N",20,20]);s.append(["ITK002","7900000000002","COMPLETO COM FILTRO RS",None,100]);s.append([None,None,None])
 d=w.create_sheet("DEFLETORES");d.append(["DF-001","TESTE",None,None,"7900000000003"]);d.append([4000002,"2 PARAFUSOS",None,1,None])
 a=w.create_sheet("ABAFADORES");a.append(["NX001","7900000000004","RETO"]);a.append([4000002,None,"2 PARAFUSOS",1,2]);a.append(["NX002","7900000000005","CHANFRADO",None,3]);a.append([None,None,None])
 w.save(p)
def produto(cod,ident,u,t="componente",situacao="ativo"):
 return {"id":ident,"codigo":cod,"descricao":"TESTE","tipo":t,"unidade":u,"situacao":situacao,"estrutura":[],"anuncios":[]}
class TestFichas(unittest.TestCase):
 def test_extrai_duas_fontes_e_preserva_variantes(self):
  with tempfile.TemporaryDirectory() as d:
   a,b=Path(d)/"a.xlsx",Path(d)/"b.xlsx";workbook(a);workbook(b,False)
   fs=f.evidencias([a,b]);self.assertNotIn("NX999",f.codigos(fs))
   cat=[produto("ITK001","1","UN"),produto("ITK002","2","UN"),produto("DF-001","3","UN"),produto("4000001","4","MM","materia_prima"),produto("4000002","5","PC"),produto("NX001","6","UN"),produto("NX002","7","UN")]
   r=f.conciliar(fs,cat,"2026-12-27");self.assertFalse(r["executavel"]);self.assertEqual(len(r["fichas"]),5)
   xs={x["sku"]:x for x in r["fichas"]};i=xs["ITK001"];self.assertEqual(len(i["fontes"]),2)
   self.assertEqual([x["quantidade_candidata"]["valor"] for x in i["linhas"][:2]],["160","90"])
   self.assertIn("componentes_repetidos_nao_somar_automaticamente",i["pendencias"])
   self.assertEqual(next(x for x in i["linhas"] if x["categoria"]=="defletor_opcional")["escopo"],"excluido_pelo_rotulo")
   self.assertEqual(next(x for x in xs["ITK002"]["linhas"] if x["descricao"]=="FILTRO RS")["escopo"],"candidato_variante")
   self.assertEqual(xs["NX002"]["linhas"],[]);self.assertIn("sem_linhas_proprias_nao_herdar",xs["NX002"]["pendencias"])
   self.assertEqual(xs["DF-001"]["linhas"][0]["quantidade_candidata"]["valor"],"2")
   self.assertEqual(xs["DF-001"]["erp"]["estado"],"ativo_unico")
   self.assertNotIn("100",str(i["linhas"][0]["origem"]))
 def test_conversoes_e_limites(self):
  self.assertEqual(f.quantidade("3 TUBOS 3/4 X 33MM","M","materia_prima")["valor"],"0.099")
  self.assertEqual(f.quantidade("300MM DE MANGUEIRA","MM","materia_prima")["valor"],"300")
  self.assertIsNone(f.quantidade("1 TUBO 2 X 160MM","UN","materia_prima")["valor"])
  self.assertIsNone(f.quantidade("1/3 CURVA","PC","componente")["valor"])
  self.assertIsNone(f.quantidade("1 TUBO CORTE","MM","materia_prima")["valor"])
if __name__=="__main__":unittest.main()
