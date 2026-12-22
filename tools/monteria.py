"""Convierte las calles de OpenStreetMap en el grafo compacto que usa el lab.

Uso: python3 tools/monteria.py calles.json agua.json web/rutas/monteria.json

Las entradas son respuestas de Overpass. Une los tramos sin cruces, respeta los
sentidos únicos y conserva solo las calles desde las que se puede ir y volver.
"""

import json
import math
import sys
from collections import defaultdict

SCALE = 1e5  # una unidad equivale a poco más de un metro
MAJOR = {"motorway", "trunk", "primary", "secondary", "tertiary"}


def meters(a, b):
    lat = math.radians((a[1] + b[1]) / 2)
    dx = math.radians(b[0] - a[0]) * math.cos(lat)
    dy = math.radians(b[1] - a[1])
    return math.hypot(dx, dy) * 6_371_000


def direction(tags):
    """1: solo en el sentido del trazo, -1: al revés, 0: doble sentido."""
    value = tags.get("oneway")
    if value in {"yes", "true", "1"}:
        return 1
    if value in {"-1", "reverse"}:
        return -1
    if value is None and tags.get("junction") in {"roundabout", "circular"}:
        return 1
    return 0


def split_ways(ways):
    """Corta cada calle en sus cruces."""
    uses = defaultdict(int)
    for way in ways:
        for node in way["nodes"]:
            uses[node] += 1
        uses[way["nodes"][0]] += 1
        uses[way["nodes"][-1]] += 1
    for way in ways:
        tags = way["tags"]
        kind = tags["highway"].removesuffix("_link")
        oneway = direction(tags)
        nodes = way["nodes"][::-1] if oneway == -1 else way["nodes"]
        start = 0
        for i in range(1, len(nodes)):
            if uses[nodes[i]] > 1:
                yield nodes[start : i + 1], bool(oneway), kind in MAJOR
                start = i


def merge(segments):
    """Une los tramos separados por un punto que no es un cruce."""
    live = dict(enumerate(segments))
    at = defaultdict(set)
    for i, (path, _, _) in live.items():
        at[path[0]].add(i)
        at[path[-1]].add(i)
    for node in list(at):
        if len(at[node]) != 2:
            continue
        i, j = at[node]
        (a, one_a, major_a), (b, one_b, major_b) = live[i], live[j]
        if (one_a, major_a) != (one_b, major_b) or a[0] == a[-1] or b[0] == b[-1]:
            continue
        if one_a:
            if a[-1] != node:
                i, j, a, b = j, i, b, a
            if a[-1] != node or b[0] != node:
                continue  # sentidos enfrentados
        else:
            a = a if a[-1] == node else a[::-1]
            b = b if b[0] == node else b[::-1]
        live[i] = (a + b[1:], one_a, major_a)
        del live[j]
        at[b[-1]].discard(j)
        at[b[-1]].add(i)
        del at[node]
    return list(live.values())


def reachable(start, links):
    seen, stack = {start}, [start]
    while stack:
        for node in links[stack.pop()]:
            if node not in seen:
                seen.add(node)
                stack.append(node)
    return seen


def connected(segments):
    """Se queda con la mayor zona donde todo punto llega a todos los demás."""
    out, back = defaultdict(set), defaultdict(set)
    for path, oneway, _ in segments:
        a, b = path[0], path[-1]
        out[a].add(b)
        back[b].add(a)
        if not oneway:
            out[b].add(a)
            back[a].add(b)
    pending, best = set(out) | set(back), set()
    while len(pending) > len(best):
        node = next(iter(pending))
        group = reachable(node, out) & reachable(node, back)
        best = max(best, group, key=len)
        pending -= group
    return [s for s in segments if s[0][0] in best and s[0][-1] in best]


def simplify(points, tolerance=2.0):
    """Douglas-Peucker: quita puntos que no cambian la forma de la calle."""
    if len(points) < 3:
        return points
    (ax, ay), (bx, by) = points[0], points[-1]
    length = math.hypot(bx - ax, by - ay)

    def gap(p):
        if length == 0:
            return math.hypot(p[0] - ax, p[1] - ay)
        return abs((bx - ax) * (ay - p[1]) - (ax - p[0]) * (by - ay)) / length

    far = max(range(1, len(points) - 1), key=lambda i: gap(points[i]))
    if gap(points[far]) <= tolerance:
        return [points[0], points[-1]]
    return simplify(points[: far + 1], tolerance)[:-1] + simplify(points[far:], tolerance)


def join_rings(pieces):
    """Une trozos de orilla por sus extremos hasta cerrar cada contorno."""
    pending, rings = [list(p) for p in pieces], []
    while pending:
        ring = pending.pop()
        while ring[0] != ring[-1]:
            piece = next((p for p in pending if ring[-1] in (p[0], p[-1])), None)
            if piece is None:
                break  # contorno incompleto: se descarta
            pending.remove(piece)
            ring += (piece if piece[0] == ring[-1] else piece[::-1])[1:]
        if ring[0] == ring[-1]:
            rings.append(ring)
    return rings


def outlines(element):
    if "geometry" in element:
        return [[(p["lon"], p["lat"]) for p in element["geometry"]]]
    return join_rings(
        [(p["lon"], p["lat"]) for p in m["geometry"]]
        for m in element.get("members", [])
        if m.get("role") == "outer" and "geometry" in m
    )


def flat(points):
    return [value for point in points for value in point]


def main(roads_file, water_file, target):
    with open(roads_file) as f:
        roads = json.load(f)
    with open(water_file) as f:
        water = json.load(f)["elements"]
    coords = {e["id"]: (e["lon"], e["lat"]) for e in roads["elements"] if e["type"] == "node"}
    ways = [e for e in roads["elements"] if e["type"] == "way"]
    segments = connected(merge(split_ways(ways)))

    west = min(coords[n][0] for path, _, _ in segments for n in path)
    south = min(coords[n][1] for path, _, _ in segments for n in path)
    squash = math.cos(math.radians(south))

    def project(lon, lat):
        return round((lon - west) * squash * SCALE), round((lat - south) * SCALE)

    index, nodes, edges = {}, [], []
    for path, oneway, major in segments:
        for end in (path[0], path[-1]):
            if end not in index:
                index[end] = len(index)
                nodes.append(project(*coords[end]))
        length = sum(meters(coords[a], coords[b]) for a, b in zip(path, path[1:]))
        shape = simplify([project(*coords[n]) for n in path])[1:-1]
        ends = index[path[0]], index[path[-1]]
        edges.append([*ends, round(length, 1), int(oneway), int(major), flat(shape)])

    areas, lines = [], []
    for e in water:
        kind = "park" if e["tags"].get("leisure") == "park" else "water"
        for ring in outlines(e):
            shape = flat(simplify([project(*point) for point in ring]))
            (lines if "waterway" in e["tags"] else areas).append([kind, shape])

    graph = {
        "source": "© colaboradores de OpenStreetMap, ODbL 1.0",
        "date": roads["osm3s"]["timestamp_osm_base"][:10],
        "origin": [west, south, squash, SCALE],
        "size": [max(x for x, _ in nodes), max(y for _, y in nodes)],
        "nodes": flat(nodes),
        "edges": edges,
        "areas": areas,
        "rivers": lines,
    }
    with open(target, "w") as f:
        json.dump(graph, f, separators=(",", ":"), ensure_ascii=False)
    print(f"{len(nodes)} cruces, {len(edges)} tramos, {len(areas)} áreas, {len(lines)} ríos")


if __name__ == "__main__":
    main(*sys.argv[1:])
