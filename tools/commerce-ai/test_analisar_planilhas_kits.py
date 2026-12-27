import importlib.util
import pathlib
import tempfile
import unittest
from openpyxl import Workbook
SPEC=importlib.util.spec_from_file_location("triagem",pathlib.Path(__file__).with_name("analisar-planilhas-kits.py"))
mod=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mod)
class TestTriagem(unittest.TestCase):
    def test_formatos_e_exclusao_financeira(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/"teste.xlsx"
            w=Workbook(); w.active.title="C.F.O"
            w.active.append(["ITK999",7900000000000,"NAO LER"])
            x=w.create_sheet("INTAKE EXEMPLO")
            x.append(["ITK001",7900000000000,"Kit"])
            x.append([4000001,None,"2 COMPONENTES"])
            x.append([4000001,None,"outro uso"])
            y=w.create_sheet("TUBO DAGUA"); y.append(["NXTD1",7900000000001,"Tubo"]);y.append([None,4000002,"matéria prima"])
            z=w.create_sheet("DEFLETORES");z.append(["DF-001","Defletor",None,None,7900000000002]);z.append([4000003,"Parafuso"])
            w.save(p)
            r=mod.analisar(p,True)
            self.assertEqual(r["produtos_candidatos"],3);self.assertEqual(r["componentes_candidatos"],3);self.assertEqual(r["linhas_componentes_candidatas"],4)
            self.assertNotIn("ITK999",r["codigos"]["produtos"]);self.assertFalse(r["executavel"])
            self.assertNotIn("codigos",mod.analisar(p))
if __name__=="__main__":unittest.main()
