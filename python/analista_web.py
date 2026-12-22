"""Lo que la página del analista puede pedirle a Python. Todo responde en JSON."""

import json
import math

import analista
from ejemplo import sample

table = kinds = None


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


def _number(value):
    value = float(value)
    return value if math.isfinite(value) else None


def example():
    return analyze(sample().encode())


def analyze(data):
    global table, kinds
    try:
        table, kinds = analista.read(data)
    except analista.BadFile as error:
        return _json({"problem": str(error)})
    measure = analista.main_measure(kinds)
    return _json({
        "rows": len(table),
        "missing": int(table.isna().sum().sum()),
        "duplicates": int(table.duplicated().sum()),
        "columns": [_column(name) for name in table.columns],
        "findings": analista.findings(table, kinds),
        "measure": measure,
        "methods": {n: analista.usual_method(n) for n in analista.of_kind(kinds, "number")},
    })


def _column(name):
    values = table[name].dropna()
    column = {
        "name": name, "kind": kinds[name],
        "missing": int(table[name].isna().sum()), "distinct": int(values.nunique()),
    }
    if values.empty:
        return column
    if kinds[name] == "number":
        column["range"] = [_number(values.min()), _number(values.median()), _number(values.max())]
    elif kinds[name] == "date":
        column["dates"] = [str(values.min().date()), str(values.max().date())]
    elif kinds[name] == "category":
        column["common"] = str(values.mode().iloc[0])
    return column


def explore(measure, how, date, group):
    result = {"time": None, "groups": None}
    time = analista.over_time(table, date, measure, how) if date else None
    if time:
        result["time"] = {
            "unit": time["unit"], "partial": time["partial"],
            "labels": [str(p) for p in time["series"].index],
            "values": [_number(v) for v in time["series"]],
        }
    if group:
        groups = analista.by_group(table, group, measure, how)
        result["groups"] = [{"name": str(k), "value": _number(v)} for k, v in groups.items()]
    return _json(result)
