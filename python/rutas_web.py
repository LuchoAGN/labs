"""Lo que la página de rutas puede pedirle a Python. Todo responde en JSON."""

import json

from rutas import City, Planner, draw

city = planner = None
stops = []


def load(graph):
    global city
    city = City(json.loads(graph))
    return "{}"


def _place(node):
    x, y = city.nodes[node]
    return {"node": node, "x": x, "y": y}


def nearest(x, y):
    return json.dumps(_place(city.nearest(x, y)))


def sample(count, box, seed):
    return json.dumps([_place(n) for n in city.sample(count, box, seed)])


def measure(node):
    """Calcula las distancias desde una parada."""
    city.tree(node)
    return "{}"


def plan(nodes, couriers, iterations, seed):
    global planner, stops
    stops = list(nodes)
    city.keep_only(set(stops))
    planner = Planner(city.matrix(stops), couriers, iterations, seed)
    return _snapshot()


def improve(count):
    planner.run(count)
    return _snapshot()


def _snapshot():
    return json.dumps({
        "routes": planner.routes,
        "costs": planner.costs,
        "lines": draw(city, stops, planner.routes),
        "total": planner.total,
        "initial": planner.initial,
        "finished": planner.finished,
    })
