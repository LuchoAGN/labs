import { el, lineChart, number } from "../assets/charts.js";
import { startPython } from "../assets/python.js";

const ITERATIONS = 200000;
const BATCHES = 50;
const COLORS = ["#338ced", "#e76624", "#00a888"];
const HOME = [-75.8871, 8.7575]; // centro, junto al río
const VIEW = [-75.909, 8.7285, -75.8465, 8.7905]; // oeste, sur, este, norte

const $ = (id) => document.getElementById(id);
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const canvas = $("map");
const ctx = canvas.getContext("2d");
const km = (meters) => number(meters / 1000, 1);

let python;
let graph;
let box; // zona visible, en unidades del mapa
let home;
let orders = [];
let plan = null;
let solving = false;
let turn = 0; // cada acción invalida el trabajo de la anterior
let history = [];
let base; // calles ya dibujadas
let moving = 0;
let started = 0;

const chart = lineChart($("chart"), {
  height: 150,
  format: (v) => `${number(v, 1)} km`,
  label: "Kilómetros totales durante la búsqueda",
});

const toMap = ([lon, lat]) => {
  const [west, south, squash, scale] = graph.origin;
  return [(lon - west) * squash * scale, (lat - south) * scale];
};

function transform() {
  const size = canvas.clientWidth;
  const scale = Math.max(size / (box[2] - box[0]), size / (box[3] - box[1]));
  const midX = (box[0] + box[2]) / 2;
  const midY = (box[1] + box[3]) / 2;
  return {
    size,
    x: (v) => size / 2 + (v - midX) * scale,
    y: (v) => size / 2 - (v - midY) * scale,
    back: (px, py) => [(px - size / 2) / scale + midX, midY - (py - size / 2) / scale],
  };
}

function trace(c, t, points) {
  for (let i = 0; i < points.length; i += 2) c.lineTo(t.x(points[i]), t.y(points[i + 1]));
}

function drawStreets(t, ratio) {
  base = document.createElement("canvas");
  base.width = base.height = canvas.width;
  const c = base.getContext("2d");
  c.scale(ratio, ratio);
  c.lineCap = c.lineJoin = "round";
  for (const [kind, points] of graph.areas) {
    c.fillStyle = kind === "park" ? "#14302b" : "#173a63";
    c.beginPath();
    trace(c, t, points);
    c.fill();
  }
  c.strokeStyle = "#173a63";
  c.lineWidth = Math.max(4, t.size / 90);
  for (const [, points] of graph.rivers) {
    c.beginPath();
    trace(c, t, points);
    c.stroke();
  }
  for (const major of [0, 1]) {
    c.strokeStyle = major ? "#56628a" : "#2d3654";
    c.lineWidth = major ? 1.8 : 0.9;
    c.beginPath();
    for (const [a, b, , , kind, shape] of graph.edges) {
      if (kind !== major) continue;
      c.moveTo(t.x(graph.nodes[a * 2]), t.y(graph.nodes[a * 2 + 1]));
      trace(c, t, shape);
      c.lineTo(t.x(graph.nodes[b * 2]), t.y(graph.nodes[b * 2 + 1]));
    }
    c.stroke();
  }
}

function pointAt(points, share) {
  const lengths = [];
  let total = 0;
  for (let i = 2; i < points.length; i += 2) {
    total += Math.hypot(points[i] - points[i - 2], points[i + 1] - points[i - 1]);
    lengths.push(total);
  }
  const goal = total * share;
  const k = lengths.findIndex((v) => v >= goal);
  if (k < 0) return points.slice(0, 2);
  const from = k ? lengths[k - 1] : 0;
  const f = lengths[k] === from ? 0 : (goal - from) / (lengths[k] - from);
  const i = k * 2;
  return [
    points[i] + (points[i + 2] - points[i]) * f,
    points[i + 1] + (points[i + 3] - points[i + 1]) * f,
  ];
}

function disc(x, y, r, fill, text, ink = "#fff") {
  ctx.beginPath();
  ctx.arc(x, y, r + 2, 0, Math.PI * 2);
  ctx.fillStyle = "#131829";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  if (text === undefined) return;
  ctx.fillStyle = ink;
  ctx.font = `700 ${r * 1.15}px Onest, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y + 0.5);
}

function paint(time = performance.now()) {
  if (!graph) return;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const pixels = Math.round(canvas.clientWidth * ratio);
  const t = transform();
  if (canvas.width !== pixels || !base) {
    canvas.width = canvas.height = pixels;
    drawStreets(t, ratio);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pixels, pixels);
  ctx.drawImage(base, 0, 0);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.lineCap = ctx.lineJoin = "round";

  const order = new Map(); // entrega → [repartidor, turno]
  plan?.routes.forEach((route, r) => route.forEach((stop, i) => order.set(stop, [r, i + 1])));
  plan?.lines.forEach((points, r) => {
    ctx.beginPath();
    trace(ctx, t, points);
    ctx.strokeStyle = COLORS[r];
    ctx.lineWidth = 3;
    ctx.globalAlpha = plan.finished ? 0.95 : 0.75;
    ctx.stroke();
  });
  ctx.globalAlpha = 1;

  const r = t.size < 500 ? 8 : 10;
  orders.forEach((o, i) => {
    const [who, at] = order.get(i + 1) ?? [];
    disc(t.x(o.x), t.y(o.y), r, who === undefined ? "#a3adc8" : COLORS[who], plan?.finished ? at : undefined, "#0b0e1a");
  });
  if (home) disc(t.x(home.x), t.y(home.y), r + 3, "#facc15", "S", "#1a1600");

  if (plan?.finished && !calm.matches) {
    for (const points of plan.lines) {
      if (!points.length) continue;
      const [x, y] = pointAt(points, ((time - started) / 14000) % 1);
      disc(t.x(x), t.y(y), 5, "#fff");
    }
  }
}

function animate(time) {
  paint(time);
  moving = plan?.finished && !calm.matches ? requestAnimationFrame(animate) : 0;
}

function show(snapshot) {
  plan = snapshot;
  $("before").textContent = km(plan.initial);
  $("now").textContent = km(plan.total);
  const saved = plan.initial ? Math.round((1 - plan.total / plan.initial) * 100) : 0;
  $("saved").textContent = `${saved} %`;
  $("team").replaceChildren(
    ...plan.routes.map((route, r) => {
      const row = el("li");
      const key = el("i");
      key.style.background = COLORS[r];
      row.append(
        key,
        el("span", "", `Repartidor ${r + 1}`),
        el("span", "", route.length === 1 ? "1 entrega" : `${route.length} entregas`),
        el("b", "", `${km(plan.costs[r])} km`),
      );
      return row;
    }),
  );
  if (plan.finished) started = performance.now();
  if (!moving) animate(performance.now());
}

function plot() {
  chart({
    labels: history.map((_, i) => `${number((i * ITERATIONS) / BATCHES)} intentos`),
    series: [{ name: "en total", color: "var(--s1)", values: history }],
  });
}

const say = (text) => ($("status").textContent = text);

// Mide las distancias y muestra el reparto en orden de llegada.
async function prepare() {
  const mine = ++turn;
  solving = false;
  plan = null;
  $("solve").disabled = true;
  $("count").value = orders.length;
  $("count-out").textContent = orders.length;
  $("couriers-out").textContent = $("couriers").value;
  paint();
  if (!orders.length) {
    $("team").replaceChildren();
    for (const id of ["before", "now"]) $(id).textContent = "0";
    $("saved").textContent = "0 %";
    history = [];
    plot();
    say("No hay entregas. Toca una calle para añadir una.");
    return;
  }
  const nodes = [home, ...orders].map((o) => o.node);
  for (const [i, node] of nodes.entries()) {
    say(`Midiendo distancias por las calles: ${i + 1} de ${nodes.length}.`);
    await python("measure", node);
    if (mine !== turn) return;
  }
  const seed = Math.floor(Math.random() * 1e9);
  const first = await python("plan", nodes, Number($("couriers").value), ITERATIONS, seed);
  if (mine !== turn) return;
  history = [first.total / 1000];
  plot();
  show(first);
  $("solve").disabled = false;
  say("Así queda si cada repartidor toma el siguiente pedido. Se cruzan por toda la ciudad.");
}

async function solve() {
  const mine = turn;
  solving = true;
  $("solve").disabled = true;
  say("Probando 200.000 cambios: mover entregas, intercambiarlas y dar la vuelta a tramos.");
  while (!plan.finished) {
    // Una pausa mínima para que se vea cómo cambian las rutas.
    const [next] = await Promise.all([
      python("improve", ITERATIONS / BATCHES),
      new Promise((done) => setTimeout(done, calm.matches ? 0 : 60)),
    ]);
    if (mine !== turn) return;
    history.push(next.total / 1000);
    plot();
    show(next);
  }
  solving = false;
  say(`Listo. El mismo trabajo con ${km(plan.initial - plan.total)} kilómetros menos.`);
}

async function newOrders() {
  const mine = ++turn;
  $("solve").disabled = true;
  const seed = Math.floor(Math.random() * 1e9);
  const margin = 250;
  const inside = [box[0] + margin, box[1] + margin, box[2] - margin, box[3] - margin];
  const next = await python("sample", Number($("count").value), inside, seed);
  if (mine !== turn) return;
  orders = next.filter((o) => o.node !== home.node);
  await prepare();
}

async function touch(event) {
  if (!home || solving) return;
  const rect = canvas.getBoundingClientRect();
  const px = event.clientX - rect.left;
  const py = event.clientY - rect.top;
  const t = transform();
  const hit = orders.findIndex((o) => Math.hypot(t.x(o.x) - px, t.y(o.y) - py) < 14);
  if (hit >= 0) {
    orders = orders.toSpliced(hit, 1);
    return prepare();
  }
  if (orders.length >= 40) return say("El máximo es de 40 entregas. Toca una para quitarla.");
  const place = await python("nearest", ...t.back(px, py));
  if (place.node === home.node || orders.some((o) => o.node === place.node)) return;
  orders = [...orders, place];
  await prepare();
}

function fail(error) {
  console.error(error);
  say("Algo falló al calcular las rutas. Recarga la página para intentarlo de nuevo.");
}
const guard = (action) => (event) => action(event).catch(fail);

async function start() {
  const response = await fetch("monteria.json");
  if (!response.ok) throw new Error(`El mapa respondió ${response.status}`);
  const text = await response.text();
  graph = JSON.parse(text);
  box = [...toMap(VIEW.slice(0, 2)), ...toMap(VIEW.slice(2))];
  $("loading").hidden = true;
  paint();
  new ResizeObserver(() => paint()).observe(canvas);

  say("Iniciando Python en tu navegador. La primera vez tarda unos segundos.");
  python = await startPython({ files: ["rutas.py", "rutas_web.py"], module: "rutas_web" });
  await python("load", text);
  home = await python("nearest", ...toMap(HOME));

  $("solve").addEventListener("click", guard(solve));
  $("fresh").addEventListener("click", guard(newOrders));
  $("count").addEventListener("input", () => ($("count-out").textContent = $("count").value));
  $("count").addEventListener("change", guard(newOrders));
  $("couriers").addEventListener("change", guard(prepare));
  canvas.addEventListener("click", guard(touch));
  for (const id of ["fresh", "count", "couriers"]) $(id).disabled = false;
  await newOrders();
}

start().catch((error) => {
  console.error(error);
  $("loading").hidden = true;
  say("No se pudo iniciar Python. Revisa tu conexión y recarga la página.");
});
