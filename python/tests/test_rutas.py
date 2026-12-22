import itertools
import json
import math
import random
import unittest
from pathlib import Path

from rutas import City, Planner, draw

MAP = Path(__file__).parents[2] / "web" / "rutas" / "monteria.json"


def tiny_city():
    # 0 → 1 es de un solo sentido; para volver hay que rodear por 2.
    return City({
        "nodes": [0, 0, 100, 0, 100, 100],
        "edges": [
            [0, 1, 100, 1, 0, [50, 5]],
            [1, 2, 100, 0, 0, [105, 30, 105, 60]],
            [2, 0, 150, 0, 0, []],
        ],
    })


def random_matrix(n, seed):
    rnd = random.Random(seed)
    points = [(rnd.random() * 1000, rnd.random() * 1000) for _ in range(n)]
    return [[math.dist(a, b) * (1 if a <= b else 1.1) for b in points] for a in points]


def optimum(matrix, couriers, capacity):
    """Prueba todas las respuestas posibles; solo sirve con pocas entregas."""
    n = len(matrix)

    def tour(group):
        return min(
            (
                sum(matrix[a][b] for a, b in zip((0, *order), (*order, 0)))
                for order in itertools.permutations(group)
            ),
            default=0,
        )

    costs = {}
    best = math.inf
    for owners in itertools.product(range(couriers), repeat=n - 1):
        groups = [tuple(i + 1 for i, o in enumerate(owners) if o == c) for c in range(couriers)]
        if max(map(len, groups)) > capacity:
            continue
        for g in groups:
            if g not in costs:
                costs[g] = tour(g)
        best = min(best, sum(costs[g] for g in groups))
    return best


class CityTest(unittest.TestCase):
    def test_respeta_los_sentidos_unicos(self):
        self.assertEqual(tiny_city().matrix([0, 1]), [[0, 100], [250, 0]])

    def test_dibuja_la_calle_en_el_sentido_recorrido(self):
        city = tiny_city()
        self.assertEqual(city.path(0, 1), [0, 0, 50, 5, 100, 0])
        self.assertEqual(city.path(2, 1), [100, 100, 105, 60, 105, 30, 100, 0])

    def test_encuentra_la_esquina_mas_cercana(self):
        self.assertEqual(tiny_city().nearest(90, 80), 2)


class PlannerTest(unittest.TestCase):
    def test_iguala_la_solucion_exacta(self):
        for seed in range(6):
            for couriers in (1, 2):
                with self.subTest(seed=seed, couriers=couriers):
                    matrix = random_matrix(8, seed)
                    planner = Planner(matrix, couriers, 8000)
                    planner.run(8000)
                    exact = optimum(matrix, couriers, planner.capacity)
                    self.assertAlmostEqual(planner.total, exact, places=4)

    def test_nadie_se_queda_sin_entrega_ni_se_sobrecarga(self):
        planner = Planner(random_matrix(41, 3), 3, 6000)
        while not planner.finished:
            planner.run(150)
            stops = sorted(s for r in planner.routes for s in r)
            self.assertEqual(stops, list(range(1, 41)))
            self.assertLessEqual(max(map(len, planner.routes)), planner.capacity)

    def test_el_total_llevado_por_partes_es_exacto(self):
        planner = Planner(random_matrix(20, 5), 3, 5000)
        planner.run(2500)
        self.assertAlmostEqual(planner.total, sum(map(planner.cost, planner.routes)), places=5)

    def test_casos_minimos(self):
        for orders, couriers in ((0, 1), (1, 1), (1, 3), (2, 3)):
            with self.subTest(orders=orders, couriers=couriers):
                planner = Planner(random_matrix(orders + 1, 1), couriers, 500)
                planner.run(500)
                self.assertEqual(sum(map(len, planner.routes)), orders)

    def test_misma_semilla_mismo_plan(self):
        def solve():
            planner = Planner(random_matrix(15, 2), 2, 3000, seed=7)
            planner.run(3000)
            return planner.routes

        self.assertEqual(solve(), solve())


class MonteriaTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.city = City(json.loads(MAP.read_text()))

    def test_todo_punto_llega_a_todos(self):
        for source in (0, len(self.city.nodes) // 2):
            self.assertLess(max(self.city.tree(source)[0]), 60_000)

    def test_el_plan_completo_mejora_y_es_continuo(self):
        width, height = 15633, 13426
        stops = self.city.sample(21, (0, 0, width, height), seed=4)
        planner = Planner(self.city.matrix(stops), 3, 10_000)
        planner.run(10_000)
        self.assertLess(planner.total, planner.initial * 0.7)
        for line in draw(self.city, stops, planner.routes):
            home = list(self.city.nodes[stops[0]])
            self.assertEqual(line[:2], home)
            self.assertEqual(line[-2:], home)


if __name__ == "__main__":
    unittest.main()
