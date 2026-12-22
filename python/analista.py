"""Lee un CSV desconocido, entiende sus columnas y busca hallazgos.

Cada hallazgo sale de una regla explícita. Si los datos no alcanzan para
afirmar algo, no se dice nada.
"""

import csv
import io
import re

import pandas as pd

MAX_ROWS = 200_000
MOSTLY = 0.95  # parte de los valores que debe encajar para asignar un tipo

EMPTY = {"", "-", "na", "n/a", "nan", "null", "none", "n/d", "s/d"}
NUMBER_EN = r"-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?"
NUMBER_ES = r"-?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?"
DATE_ISO = r"\d{4}-\d{1,2}-\d{1,2}(?:[T ].*)?"
DATE_SLASH = r"\d{1,2}[/-]\d{1,2}[/-]\d{4}(?: .*)?"
IDENTIFIER = re.compile(
    r"(?:^|[_\s])(?:id|c[oó]digo|cod|nit|c[eé]dula|documento|tel[eé]fono|celular|factura|pedido)(?:$|[_\s])",
    re.I,
)
AVERAGED = re.compile(
    r"precio|edad|tasa|porcentaje|promedio|nota|calificaci|temperatura|peso|altura|price|age|rate|score", re.I
)


class BadFile(ValueError):
    """El archivo no se puede analizar; el mensaje es para quien lo subió."""


def read(data):
    """Devuelve (tabla, tipos). Los tipos son number, date, category, text e id."""
    raw = bytes(data)
    if b"\x00" in raw[:4096]:
        raise BadFile("Ese archivo no es un CSV. Si es de Excel, guárdalo como CSV e inténtalo de nuevo.")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", errors="replace")
    if not text.strip():
        raise BadFile("El archivo está vacío.")

    separator = _separator(text)
    try:
        table = pd.read_csv(
            io.StringIO(text), sep=separator, dtype=str, keep_default_na=False,
            skipinitialspace=True, nrows=MAX_ROWS + 1,
        )
    except (pd.errors.ParserError, pd.errors.EmptyDataError) as error:
        raise BadFile("No pude leer las filas. Revisa que todas tengan las mismas columnas.") from error
    if len(table) > MAX_ROWS:
        raise BadFile(f"El archivo supera el máximo de {MAX_ROWS:,} filas.".replace(",", "."))
    if table.empty or table.shape[1] < 2:
        raise BadFile("Necesito al menos dos columnas con encabezado y una fila de datos.")

    table.columns = [str(c).strip() or f"Columna {i + 1}" for i, c in enumerate(table.columns)]
    kinds = {}
    for name in table.columns:
        values = table[name].astype("object").str.strip()
        values = values.where(~values.str.lower().isin(EMPTY), None)
        table[name], kinds[name] = _understand(name, values, separator)
    return table, kinds


def _separator(text):
    lines = [line for line in text.splitlines()[:20] if line.strip()]
    try:
        return csv.Sniffer().sniff("\n".join(lines), delimiters=",;\t|").delimiter
    except csv.Error:
        return max(",;\t|", key=lines[0].count)


def _understand(name, values, separator):
    known = values.dropna()
    if known.empty:
        return values, "text"

    def share(pattern, series=known):
        return series.str.fullmatch(pattern).mean()

    if share(DATE_ISO) >= MOSTLY:
        dates = pd.to_datetime(values, errors="coerce", format="ISO8601", utc=True)
        return dates.dt.tz_localize(None), "date"
    if share(DATE_SLASH) >= MOSTLY:
        parts = known.str.extract(r"(\d{1,2})[/-](\d{1,2})[/-](\d{4})").dropna().astype(int)
        # Solo se lee como mes/día si algún valor lo demuestra.
        order = "%m/%d/%Y" if (parts[1] > 12).any() and not (parts[0] > 12).any() else "%d/%m/%Y"
        days = values.str.extract(r"(\d{1,2}[/-]\d{1,2}[/-]\d{4})")[0].str.replace("-", "/")
        return pd.to_datetime(days, errors="coerce", format=order), "date"

    bare = known.str.replace(r"[$€%\s]|COP|USD", "", regex=True)
    zeros = known.str.fullmatch(r"0\d+").any()  # 00123 es un código, no el número 123
    english, spanish = share(NUMBER_EN, bare), share(NUMBER_ES, bare)
    if max(english, spanish) >= MOSTLY and not zeros:
        # "1.234" puede ser mil o uno: el punto y coma delata el formato español.
        if spanish > english or (spanish == english and separator == ";"):
            bare = bare.str.replace(".", "", regex=False).str.replace(",", ".", regex=False)
        else:
            bare = bare.str.replace(",", "", regex=False)
        numbers = pd.to_numeric(bare, errors="coerce").reindex(values.index).astype(float)
        return numbers, "id" if IDENTIFIER.search(name) else "number"

    if zeros or IDENTIFIER.search(name):
        return values, "id"
    distinct = known.nunique()
    return values, "category" if distinct <= max(12, min(60, len(known) * 0.2)) else "text"


def of_kind(kinds, kind):
    return [name for name, k in kinds.items() if k == kind]


def usual_method(name):
    """Sumar precios o edades no significa nada; en esos casos se promedia."""
    return "mean" if AVERAGED.search(name) else "sum"


def over_time(table, date, measure, how):
    """Serie por día, mes o año, según cuánto tiempo cubren los datos."""
    data = table[[date, measure]].dropna()
    if data.empty:
        return None
    span = (data[date].max() - data[date].min()).days
    unit, freq = ("día", "D") if span <= 62 else ("mes", "M") if span <= 6 * 366 else ("año", "Y")
    groups = data[measure].groupby(data[date].dt.to_period(freq))
    series = groups.agg(how)
    if how == "sum":
        everything = pd.period_range(series.index.min(), series.index.max(), freq=freq)
        series = series.reindex(everything, fill_value=0.0)
    if len(series) < 2:
        return None
    partial = freq != "D" and data[date].max().normalize() < series.index[-1].end_time.normalize()
    return {"unit": unit, "series": series, "partial": bool(partial)}


def by_group(table, group, measure, how, top=8):
    data = table[[group, measure]].dropna()
    result = data[measure].groupby(data[group]).agg(how).sort_values(ascending=False)
    if how == "sum" and len(result) > top:
        rest = result.iloc[top - 1 :].sum()
        result = pd.concat([result.iloc[: top - 1], pd.Series({"Otros": rest})])
    return result.iloc[:top]


def findings(table, kinds):
    numbers = of_kind(kinds, "number")
    found = []

    repeated = int(table.duplicated().sum())
    if repeated:
        found.append({"type": "duplicates", "count": repeated})
    for name in table.columns:
        missing = int(table[name].isna().sum())
        if missing / len(table) >= 0.05:
            found.append({"type": "missing", "column": name, "count": missing, "share": missing / len(table)})

    measure = main_measure(kinds)
    if measure:
        found += _peak(table, kinds, measure) + _concentration(table, kinds, measure)
    found += _relation(table, numbers)
    for name in numbers:
        found += _extremes(table, name)
    return found


def main_measure(kinds):
    """La primera medida que se puede sumar; si no hay, la primera."""
    numbers = of_kind(kinds, "number")
    hints = re.compile(r"total|venta|valor|monto|ingreso|importe|amount|sales|revenue", re.I)
    return next(
        (n for n in numbers if hints.search(n) and usual_method(n) == "sum"),
        next((n for n in numbers if usual_method(n) == "sum"), numbers[0] if numbers else None),
    )


def _peak(table, kinds, measure):
    dates = of_kind(kinds, "date")
    how = usual_method(measure)
    result = over_time(table, dates[0], measure, how) if dates else None
    if result is None or len(result["series"]) < 4:
        return []
    series = result["series"]
    typical = series.median()
    if typical <= 0 or series.max() < typical * 1.25:
        return []
    return [{
        "type": "peak", "measure": measure, "unit": result["unit"], "period": str(series.idxmax()),
        "value": float(series.max()), "above": float(series.max() / typical - 1), "how": how,
    }]


def _concentration(table, kinds, measure):
    if usual_method(measure) != "sum" or (table[measure].dropna() < 0).any():
        return []
    best = None
    for group in of_kind(kinds, "category"):
        totals = table[measure].groupby(table[group]).sum()
        if len(totals) < 3 or totals.sum() <= 0:
            continue
        share = totals.max() / totals.sum()
        # Cuántas veces supera lo que le tocaría en un reparto parejo.
        lift = share * len(totals)
        if lift >= 1.5 and share >= 0.25 and (best is None or lift > best["lift"]):
            best = {
                "type": "concentration", "measure": measure, "group": group, "name": str(totals.idxmax()),
                "share": float(share), "groups": len(totals), "lift": float(lift),
            }
    return [best] if best else []


def _relation(table, numbers):
    """La pareja de medidas que más se mueve junta (Spearman)."""
    if len(numbers) < 2:
        return []
    ranks = table[numbers].rank()
    strongest = None
    for i, a in enumerate(numbers):
        for b in numbers[i + 1 :]:
            both = ranks[[a, b]].dropna()
            if len(both) < 30 or both[a].nunique() < 5 or both[b].nunique() < 5:
                continue
            r = float(both[a].corr(both[b]))
            if abs(r) >= 0.5 and (strongest is None or abs(r) > abs(strongest["r"])):
                strongest = {"type": "relation", "a": a, "b": b, "r": r, "rows": len(both)}
    return [strongest] if strongest else []


def _extremes(table, name):
    """Valores a más de tres rangos intercuartílicos de la zona central."""
    values = table[name].dropna()
    if len(values) < 30:
        return []
    low, high = values.quantile([0.25, 0.75])
    width = high - low
    if width == 0:
        return []
    odd = values[(values < low - 3 * width) | (values > high + 3 * width)]
    if odd.empty or len(odd) > len(values) * 0.02:
        return []  # si son muchos, no son rarezas: así son los datos
    worst = (odd - values.median()).abs().idxmax()
    return [{
        "type": "extremes", "column": name, "count": len(odd), "value": float(values[worst]),
        "typical": float(values.median()), "line": int(worst) + 2,
    }]
