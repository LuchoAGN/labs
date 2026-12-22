"""Ventas inventadas de una tienda ficticia, con problemas puestos a propósito."""

import csv
import io
import random
from datetime import date, timedelta

PRODUCTS = {"Café": 18_000, "Queso": 24_000, "Suero": 9_000, "Panela": 6_000, "Arroz": 4_500, "Miel": 32_000}
SHOPS = {"Centro": 6, "La Castellana": 3, "Mocarí": 1.5, "La Granja": 1.5, "Recreo": 1}


def sample(rows=1200, seed=7):
    rnd = random.Random(seed)
    start = date(2025, 1, 1)
    # En diciembre se vende el triple de veces.
    days = [start + timedelta(days=i) for i in range(365)]
    chances = [3 if d.month == 12 else 1 for d in days]
    records = []
    for i, day in enumerate(sorted(rnd.choices(days, chances, k=rows))):
        product = rnd.choice(list(PRODUCTS))
        price = round(PRODUCTS[product] * rnd.uniform(0.92, 1.08) / 50) * 50
        units = rnd.choices([1, 2, 3, 4, 5, 6], [30, 26, 18, 12, 8, 6])[0]
        shop = rnd.choices(list(SHOPS), list(SHOPS.values()))[0]
        rating = "" if rnd.random() < 0.12 else rnd.choices([3, 4, 5], [1, 3, 4])[0]
        records.append([1000 + i, day.isoformat(), shop, product, units, price, units * price, rating])
    records[640][4] = 400  # alguien escribió dos ceros de más
    records[640][6] = 400 * records[640][5] // 100
    records += [records[i][:] for i in (15, 320, 901)]
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(["Pedido", "Fecha", "Tienda", "Producto", "Unidades", "Precio", "Total", "Calificación"])
    writer.writerows(records)
    return out.getvalue()
