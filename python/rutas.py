"""Rutas de entrega sobre las calles de una ciudad.

Dos piezas independientes: `City` encuentra el camino más corto entre dos
esquinas y `Planner` decide qué repartidor visita cada entrega y en qué orden.
Solo usa la biblioteca estándar, así que corre igual en Python y en el navegador.
"""

import heapq
import math
import random

# Nadie recibe más de un 25 % por encima del reparto parejo.
IMBALANCE = 1.25


class City:
    def __init__(self, graph):
        flat = graph["nodes"]
        self.nodes = list(zip(flat[::2], flat[1::2]))
        self.edges = graph["edges"]
        self.links = [[] for _ in self.nodes]
        for i, (a, b, length, oneway, *_) in enumerate(self.edges):
            self.links[a].append((b, length, i))
            if not oneway:
                self.links[b].append((a, length, i))
        self._trees = {}

    def nearest(self, x, y):
        return min(
            range(len(self.nodes)),
            key=lambda n: (self.nodes[n][0] - x) ** 2 + (self.nodes[n][1] - y) ** 2,
        )

    def sample(self, count, box, seed):
        """Esquinas al azar, sin repetir, dentro de (x0, y0, x1, y1)."""
        x0, y0, x1, y1 = box
        inside = [n for n, (x, y) in enumerate(self.nodes) if x0 <= x <= x1 and y0 <= y <= y1]
        return random.Random(seed).sample(inside, min(count, len(inside)))

    def tree(self, source):
        """Dijkstra desde una esquina a todas las demás. Guarda el resultado."""
        if source in self._trees:
            return self._trees[source]
        distance = [math.inf] * len(self.nodes)
        arrived_by = [None] * len(self.nodes)
        distance[source] = 0
        heap = [(0, source)]
        while heap:
            so_far, node = heapq.heappop(heap)
            if so_far > distance[node]:
                continue
            for other, length, edge in self.links[node]:
                total = so_far + length
                if total < distance[other]:
                    distance[other] = total
                    arrived_by[other] = (node, edge)
                    heapq.heappush(heap, (total, other))
        self._trees[source] = distance, arrived_by
        return self._trees[source]

    def keep_only(self, stops):
        """Olvida lo calculado para otras paradas: cada árbol ocupa memoria."""
        self._trees = {s: t for s, t in self._trees.items() if s in stops}

    def matrix(self, stops):
        """Metros entre cada par de paradas. No es simétrica: hay sentidos únicos."""
        return [[self.tree(a)[0][b] for b in stops] for a in stops]

    def path(self, source, target):
        """Trazo [x, y, x, y, ...] del camino más corto."""
        _, arrived_by = self.tree(source)
        legs, node = [], target
        while node != source:
            before, edge = arrived_by[node]
            legs.append((before, edge))
            node = before
        points = [*self.nodes[source]]
        for before, edge in reversed(legs):
            a, b, _, _, _, shape = self.edges[edge]
            if before == a:
                points += shape
                points += self.nodes[b]
            else:
                for i in range(len(shape) - 2, -1, -2):
                    points += shape[i : i + 2]
                points += self.nodes[a]
        return points


class Planner:
    """Recocido simulado: acepta empeorar al principio para no quedarse
    atrapado en una solución mediocre, y se vuelve exigente al final.

    La parada 0 es el punto de salida y de regreso de todos.
    """

    def __init__(self, matrix, couriers, iterations, seed=1):
        orders = range(1, len(matrix))
        self.matrix = matrix
        self.capacity = max(1, math.ceil(len(orders) / couriers * IMBALANCE))
        # Punto de partida: cada pedido al siguiente repartidor, según llegan.
        self.routes = [list(orders[i::couriers]) for i in range(couriers)]
        self.costs = [self.cost(r) for r in self.routes]
        self.initial = self.total = sum(self.costs)
        self.best, self.best_routes = self.total, [r[:] for r in self.routes]
        self.iterations = iterations
        self.done = 0
        self._random = random.Random(seed)
        self._hot = max(self.total / max(1, len(matrix)) * 0.5, 1e-9)

    def cost(self, route):
        total, here = 0, 0
        for stop in route:
            total += self.matrix[here][stop]
            here = stop
        return total + self.matrix[here][0]

    @property
    def finished(self):
        return self.done >= self.iterations

    def run(self, count):
        """Prueba hasta `count` cambios. Se puede llamar por partes."""
        count = min(count, self.iterations - self.done)
        for _ in range(count):
            heat = self._hot * 0.002 ** (self.done / self.iterations)
            self.done += 1
            change = self._propose()
            if change is None:
                continue
            i, j, first, second = change
            cost_i = self.cost(first)
            cost_j = self.cost(second) if i != j else 0
            before = self.costs[i] + (self.costs[j] if i != j else 0)
            delta = cost_i + cost_j - before
            if delta > 0 and self._random.random() >= math.exp(-delta / heat):
                continue
            self.routes[i], self.costs[i] = first, cost_i
            if i != j:
                self.routes[j], self.costs[j] = second, cost_j
            self.total += delta
            if self.total < self.best - 1e-6:
                self.best, self.best_routes = self.total, [r[:] for r in self.routes]
        if self.finished:
            self.routes = [r[:] for r in self.best_routes]
            self.costs = [self.cost(r) for r in self.routes]
            self.total = self.best = sum(self.costs)

    def _propose(self):
        """Un cambio al azar: (ruta i, ruta j, nueva i, nueva j)."""
        rnd = self._random
        i, j = rnd.randrange(len(self.routes)), rnd.randrange(len(self.routes))
        a, b = self.routes[i], self.routes[j]
        if not a:
            return None
        kind = rnd.random()

        if i == j:
            if len(a) < 2:
                return None
            x, y = sorted(rnd.sample(range(len(a) + 1), 2))
            if kind < 0.5:  # recorre un tramo al revés
                return i, i, a[:x] + a[x:y][::-1] + a[y:], None
            piece, rest = a[x : x + 1], a[:x] + a[x + 1 :]
            at = rnd.randrange(len(rest) + 1)
            return i, i, rest[:at] + piece + rest[at:], None

        x = rnd.randrange(len(a))
        if kind < 0.45:  # pasa una entrega a otro repartidor
            if len(b) >= self.capacity:
                return None
            at = rnd.randrange(len(b) + 1)
            return i, j, a[:x] + a[x + 1 :], b[:at] + a[x : x + 1] + b[at:]
        if not b:
            return None
        y = rnd.randrange(len(b))
        if kind < 0.75:  # intercambia dos entregas
            return i, j, a[:x] + [b[y]] + a[x + 1 :], b[:y] + [a[x]] + b[y + 1 :]
        first, second = a[:x] + b[y:], b[:y] + a[x:]  # cruza los finales
        if max(len(first), len(second)) > self.capacity:
            return None
        return i, j, first, second


def draw(city, stops, routes):
    """El trazo completo de cada ruta, con salida y regreso."""
    lines = []
    for route in routes:
        line = []
        here = 0
        for stop in [*route, 0] if route else []:
            leg = city.path(stops[here], stops[stop])
            line += leg if not line else leg[2:]
            here = stop
        lines.append(line)
    return lines
