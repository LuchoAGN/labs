const NS = "http://www.w3.org/2000/svg";

export const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const svg = (tag, attrs = {}, text) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
};

export const number = (value, digits = 0) =>
  value.toLocaleString("es-CO", { maximumFractionDigits: digits, useGrouping: "always" });

export const compact = (value) =>
  Math.abs(value) < 10000
    ? number(value, Math.abs(value) < 10 ? 1 : 0)
    : value.toLocaleString("es-CO", { notation: "compact", maximumFractionDigits: 1 });

// Marcas redondas: 0, 50, 100… nunca 0, 47, 94.
export function ticks(max, count = 4) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const base = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * base).find((s) => s >= raw);
  const out = [];
  for (let v = 0; v < max + step * 0.999; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

// Gráfica de líneas con guía vertical, lectura con teclado y una sola escala.
// data = { labels: [texto], series: [{ name, color, values }] }
export function lineChart(box, { height = 220, format = compact, label }) {
  box.classList.add("chart");
  const root = svg("svg", { height, tabindex: 0, role: "img", "aria-label": label });
  const tip = el("div", "tip");
  tip.hidden = true;
  box.append(root, tip);
  const pad = { top: 10, right: 12, bottom: 24, left: 46 };
  let data = { labels: [], series: [] };
  let index = null;

  const width = () => box.clientWidth || 300;
  const x = (i) =>
    pad.left + (i / Math.max(1, data.labels.length - 1)) * (width() - pad.left - pad.right);

  function render() {
    const top = Math.max(0, ...data.series.flatMap((s) => s.values));
    const marks = ticks(top);
    const max = marks.at(-1);
    const y = (v) => pad.top + (1 - v / max) * (height - pad.top - pad.bottom);
    root.replaceChildren();
    for (const t of marks) {
      root.append(
        svg("line", { class: "grid", x1: pad.left, x2: width() - pad.right, y1: y(t), y2: y(t) }),
        svg("text", { x: pad.left - 8, y: y(t) + 4, "text-anchor": "end" }, format(t)),
      );
    }
    const n = data.labels.length;
    if (!n) return;
    const shown = n === 1 ? [0] : width() < 420 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1];
    [...new Set(shown)].forEach((i) => {
      const anchor = i === 0 ? "start" : i === n - 1 ? "end" : "middle";
      root.append(svg("text", { x: x(i), y: height - 4, "text-anchor": anchor }, data.labels[i]));
    });
    if (index !== null) {
      root.append(svg("line", { class: "cross", x1: x(index), x2: x(index), y1: pad.top, y2: height - pad.bottom }));
    }
    for (const s of data.series) {
      const points = s.values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
      root.append(svg("polyline", { class: "line", points, stroke: s.color }));
      const i = index ?? n - 1;
      root.append(svg("circle", { class: "dot", cx: x(i), cy: y(s.values[i]), r: 5, fill: s.color }));
    }
  }

  function point(i) {
    index = data.labels.length ? Math.min(data.labels.length - 1, Math.max(0, i)) : null;
    tip.hidden = index === null;
    if (index !== null) {
      tip.replaceChildren(
        el("p", "", data.labels[index]),
        ...data.series.map((s) => {
          const row = el("div");
          const key = el("i");
          key.style.background = s.color;
          row.append(key, el("b", "", format(s.values[index])), s.name);
          return row;
        }),
      );
      const left = x(index) + 12;
      tip.style.left = `${left + tip.offsetWidth > width() ? Math.max(0, x(index) - tip.offsetWidth - 12) : left}px`;
    }
    render();
  }

  const leave = () => {
    index = null;
    tip.hidden = true;
    render();
  };
  root.addEventListener("pointermove", (e) => {
    const at = e.clientX - root.getBoundingClientRect().left - pad.left;
    point(Math.round((at / (width() - pad.left - pad.right)) * (data.labels.length - 1)));
  });
  root.addEventListener("pointerleave", leave);
  root.addEventListener("blur", leave);
  root.addEventListener("keydown", (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    point((index ?? data.labels.length - 1 - move) + move);
  });
  new ResizeObserver(render).observe(box);

  return (next) => {
    data = next;
    if (index !== null) point(index);
    else render();
  };
}

// Barras horizontales con el valor en la punta.
export function barChart(box, rows, format = compact) {
  const max = Math.max(...rows.map((r) => r.value), 0) || 1;
  box.classList.add("bars");
  box.replaceChildren(
    ...rows.map((r) => {
      const row = el("div", "bar");
      const track = el("div");
      const mark = el("i");
      mark.style.width = `${(Math.max(0, r.value) / max) * 75}%`;
      track.append(mark, el("b", "", format(r.value)));
      const name = el("span", "", r.name);
      name.title = r.name;
      row.append(name, track);
      return row;
    }),
  );
}

export function table(box, head, rows) {
  const t = el("table");
  const top = t.createTHead().insertRow();
  for (const h of head) {
    const cell = el("th", "", h);
    cell.scope = "col";
    top.append(cell);
  }
  const body = t.createTBody();
  for (const r of rows) {
    const row = body.insertRow();
    for (const c of r) row.insertCell().textContent = c;
  }
  box.classList.add("table");
  box.replaceChildren(t);
}
