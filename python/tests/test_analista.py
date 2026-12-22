import json
import unittest

import analista
import analista_web
from ejemplo import sample


def load(text, encoding="utf-8"):
    return analista.read(text.encode(encoding))


class ReadTest(unittest.TestCase):
    def test_formato_espanol_con_punto_y_coma(self):
        table, kinds = load("ciudad;valor\nMontería;$ 1.234,50\nCereté;2.000,00\n", "cp1252")
        self.assertEqual(list(table["valor"]), [1234.5, 2000])
        self.assertEqual(table["ciudad"][0], "Montería")
        self.assertEqual(kinds["valor"], "number")

    def test_formato_ingles(self):
        table, _ = load('ciudad,valor\nA,"1,234.50"\nB,20\n')
        self.assertEqual(list(table["valor"]), [1234.5, 20])

    def test_dia_y_mes_se_deducen_de_los_datos(self):
        for text, month in (("03/04/2025", 4), ("25/04/2025", 4), ("04/25/2025", 4)):
            with self.subTest(text):
                table, kinds = load(f"fecha,x\n{text},1\n")
                self.assertEqual(kinds["fecha"], "date")
                self.assertEqual(table["fecha"][0].month, month)

    def test_los_codigos_no_son_numeros(self):
        _, kinds = load("sucursal,telefono,x\n001,3001234567,5\n002,3007654321,6\n")
        self.assertEqual(kinds, {"sucursal": "id", "telefono": "id", "x": "number"})

    def test_vacios_escritos_de_varias_formas(self):
        table, kinds = load("a,b\n1,x\nN/A,-\n3,null\n")
        self.assertEqual(kinds["a"], "number")
        self.assertEqual(int(table.isna().sum().sum()), 3)

    def test_explica_los_archivos_que_no_puede_leer(self):
        for data in (b"", b"  \n", b"PK\x03\x04\x00\x00", b"solo\n1\n", b"a,b\n", b"a,b\n1,2\n1,2,3,4\n"):
            with self.subTest(data), self.assertRaises(analista.BadFile):
                analista.read(data)


class FindingsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.table, cls.kinds = load(sample())
        cls.found = {}
        for f in analista.findings(cls.table, cls.kinds):
            cls.found.setdefault(f["type"], []).append(f)

    def test_encuentra_lo_que_se_escondio_en_el_ejemplo(self):
        self.assertEqual(self.found["duplicates"][0]["count"], 3)
        self.assertEqual([f["column"] for f in self.found["missing"]], ["Calificación"])
        self.assertEqual(self.found["peak"][0]["period"], "2025-12")
        self.assertEqual(self.found["concentration"][0]["name"], "Centro")
        odd = next(f for f in self.found["extremes"] if f["column"] == "Unidades")
        self.assertEqual((odd["count"], odd["value"], odd["line"]), (1, 400, 642))

    def test_no_inventa_hallazgos_en_datos_parejos(self):
        rows = "\n".join(f"2025-{i % 12 + 1:02}-10,{'ABCD'[i % 4]},{100 + i * 7 % 5}" for i in range(240))
        table, kinds = load("fecha,grupo,valor\n" + "\n".join(dict.fromkeys(rows.split("\n"))))
        self.assertEqual(analista.findings(table, kinds), [])

    def test_los_grupos_suman_el_total(self):
        groups = analista.by_group(self.table, "Producto", "Total", "sum", top=4)
        self.assertEqual(len(groups), 4)
        self.assertAlmostEqual(groups.sum(), self.table["Total"].sum())

    def test_los_meses_sin_ventas_valen_cero(self):
        table, _ = load("fecha,v\n2025-01-05,1\n2025-04-30,2\n")
        result = analista.over_time(table, "fecha", "v", "sum")
        self.assertEqual(list(result["series"]), [1, 0, 0, 2])
        self.assertFalse(result["partial"])


class WebTest(unittest.TestCase):
    def test_responde_json_valido(self):
        summary = json.loads(analista_web.example())
        self.assertEqual((summary["rows"], summary["measure"]), (1203, "Total"))
        view = json.loads(analista_web.explore("Total", "sum", "Fecha", "Tienda"))
        self.assertEqual(len(view["time"]["values"]), 12)
        self.assertEqual(view["groups"][0]["name"], "Centro")

    def test_columna_vacia_y_archivo_malo(self):
        summary = json.loads(analista_web.analyze(b"a,b\n,1\n,2\n"))
        self.assertEqual(summary["columns"][0]["distinct"], 0)
        self.assertIn("vac", json.loads(analista_web.analyze(b""))["problem"])


if __name__ == "__main__":
    unittest.main()
