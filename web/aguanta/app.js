import { lineChart, number, table } from "../assets/charts.js";
import { loadGo, randomSeed } from "../assets/wasm.js";

const STEPS_PER_SECOND = 100;
const WAVE = { extra: 580, seconds: 6, watch: 9 };
const HISTORY = 60;

const $ = (id) => document.getElementById(id);
const set = (id, text) => {
  if ($(id).textContent !== text) $(id).textContent = text;
};

let api;
let view;
let samples = [];
let wave = null; // { left, ok, fresh } mientras se mide una oleada
let pending = 0;
let last = 0;

const draw = lineChart($("chart"), {
  format: (v) => number(v),
  label: "Peticiones recibidas y respuestas correctas por segundo durante el último minuto",
});

function describe() {
  const x = samples.at(-1);
  if (!x) return "Todo en calma. Lanza una oleada cuando quieras.";
  const failed = x.rejected + x.timedOut;
  const normal = Number($("traffic").value);
  const surging = wave && wave.left > WAVE.watch;

  if (x.ok < normal * 0.2 && failed > normal) {
    return surging
      ? "La API se ahoga. Casi nadie recibe respuesta a tiempo y los clientes empiezan a insistir."
      : `La oleada ya pasó, pero la API sigue caída. De ${number(x.arrived)} peticiones por segundo, ${number(x.retried)} son reintentos.`;
  }
  if (view.wasted > view.slots * 0.5) {
    return "Los servidores están ocupados con peticiones de clientes que ya se fueron.";
  }
  if (failed > x.arrived * 0.05) {
    return `Rechaza lo que no puede atender para proteger al resto. Responde bien ${number(x.ok)} por segundo.`;
  }
  if (view.db >= view.dbSlots * 0.9) {
    return "La base de datos está al límite. Más servidores solo le mandarían más trabajo.";
  }
  if (surging) return "La API aguanta la oleada sin perder peticiones.";
  return "La API responde con normalidad.";
}

function record(x) {
  samples.push(x);
  if (samples.length > HISTORY) samples.shift();
  set("ok", number(x.ok));
  set("failed", number(x.rejected + x.timedOut));
  set("p95", x.ok ? number(x.p95) : "n/d");

  const labels = samples.map((s) => `Segundo ${s.second}`);
  draw({
    labels,
    series: [
      { name: "recibidas", color: "var(--s1)", values: samples.map((s) => s.arrived) },
      { name: "correctas", color: "var(--s3)", values: samples.map((s) => s.ok) },
    ],
  });
  table(
    $("data"),
    ["Segundo", "Recibidas", "Reintentos", "Correctas", "Rechazadas", "Vencidas", "p95 (ms)"],
    samples.toReversed().map((s) =>
      [s.second, s.arrived, s.retried, s.ok, s.rejected, s.timedOut, s.ok ? s.p95 : null].map((v) =>
        v === null ? "sin datos" : number(v),
      ),
    ),
  );

  if (wave) {
    wave.ok += x.ok;
    wave.fresh += x.arrived - x.retried;
    wave.left--;
    if (wave.left === WAVE.watch) api.traffic(Number($("traffic").value));
    if (wave.left === 0) finishWave();
  }
  set("status", describe());
}

function finishWave() {
  const served = Math.min(100, Math.floor((wave.ok / wave.fresh) * 100));
  const verdict =
    served >= 99 ? "Aguantó." : served >= 50 ? "Sobrevivió, pero perdió clientes." : "Se cayó.";
  set("score", `${verdict} Atendió el ${served} % de las peticiones de la oleada.`);
  wave = null;
  $("wave").disabled = false;
}

function configure() {
  const servers = Number($("servers").value);
  set("traffic-out", `${number(Number($("traffic").value))} por segundo`);
  set("servers-out", String(servers));
  api.defend({
    servers,
    ...Object.fromEntries(
      ["cache", "boundedQueue", "rateLimit", "backoff"].map((id) => [id, $(id).checked]),
    ),
  });
  const surging = wave && wave.left > WAVE.watch;
  api.traffic(Number($("traffic").value) + (surging ? WAVE.extra : 0));
}

const canvas = $("flow");
const ctx = canvas.getContext("2d");
const IDLE = "#202842";
const LIVE = "#338ced";
const LOST = "#dc3c3d";

function cells(x, y, w, h, total, live, lost) {
  // Elige las columnas que dan las celdas más grandes.
  let columns = 1;
  const fit = (c) => Math.min(w / c, h / Math.ceil(total / c));
  for (let c = 2; c <= total; c++) if (fit(c) > fit(columns)) columns = c;
  const rows = Math.ceil(total / columns);
  const step = Math.min(w / columns, h / rows);
  const size = Math.max(1.5, step - Math.min(3, step * 0.25));
  for (let i = 0; i < total; i++) {
    ctx.fillStyle = i < lost ? LOST : i < lost + live ? LIVE : IDLE;
    ctx.beginPath();
    ctx.roundRect(x + (i % columns) * step, y + Math.floor(i / columns) * step, size, size, Math.min(3, size / 3));
    ctx.fill();
  }
}

function paint() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const scale = Math.min(devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Mismas proporciones que los rótulos de arriba.
  const gap = w < 600 ? 13 : 19;
  const unit = (w - gap * 2) / 3.4;

  // La cola se llena de abajo hacia arriba, como un depósito.
  const cell = w < 600 ? 5 : 7;
  const columns = Math.floor(unit / cell);
  const capacity = columns * Math.floor(h / cell);
  const shown = Math.min(capacity, view.waiting);
  ctx.fillStyle = LIVE;
  for (let i = 0; i < shown; i++) {
    ctx.fillRect((i % columns) * cell, h - (Math.floor(i / columns) + 1) * cell, cell - 2, cell - 2);
  }
  ctx.fillStyle = IDLE;
  ctx.fillRect(0, h - 1, columns * cell - 2, 1);

  // Un bloque por servidor, con el trabajo repartido por igual.
  const servers = view.slots / 40;
  const left = unit + gap;
  const width = unit * 1.5;
  const across = Math.min(3, servers);
  const down = Math.ceil(servers / 3);
  const inner = 12;
  const bw = (width - inner * (across - 1)) / across;
  const bh = (h - inner * (down - 1)) / down;
  const live = view.busy - view.wasted;
  const share = (total, i) => Math.floor(total / servers) + (i < total % servers ? 1 : 0);
  for (let i = 0; i < servers; i++) {
    const bx = left + (i % 3) * (bw + inner);
    const by = Math.floor(i / 3) * (bh + inner);
    cells(bx, by, bw, bh, 40, share(live, i), share(view.wasted, i));
  }

  cells(left + width + gap, 0, unit * 0.9, h, view.dbSlots, view.db, 0);
}

function refresh() {
  view = api.state();
  view.samples.forEach(record);
  set("waiting", number(view.waiting));
  set("busy", `${view.busy} de ${view.slots}`);
  set("db", `${view.db} de ${view.dbSlots}`);
}

function frame(time) {
  const elapsed = Math.min(0.1, (time - last) / 1000);
  last = time;
  pending += elapsed * STEPS_PER_SECOND;
  const steps = Math.floor(pending);
  if (steps) {
    pending -= steps;
    api.step(steps);
    refresh();
  }
  paint();
  requestAnimationFrame(frame);
}

function restart() {
  api.reset(randomSeed());
  samples = [];
  wave = null;
  $("wave").disabled = false;
  $("score").textContent = "";
  $("data").replaceChildren();
  draw({ labels: [], series: [] });
  for (const id of ["ok", "failed", "p95"]) set(id, "0");
  configure();
  refresh();
  set("status", describe());
}

async function start() {
  api = await loadGo("aguanta.wasm", "aguanta");
  $("controls").addEventListener("input", configure);
  $("controls").addEventListener("submit", (e) => e.preventDefault());
  $("reset").addEventListener("click", restart);
  $("wave").addEventListener("click", () => {
    wave = { left: WAVE.seconds + WAVE.watch, ok: 0, fresh: 0 };
    $("wave").disabled = true;
    set("score", "");
    configure();
  });
  restart();
  $("reset").disabled = false;
  last = performance.now();
  requestAnimationFrame(frame);
}

start().catch((error) => {
  console.error(error);
  set("status", "No se pudo cargar la simulación. Recarga la página o prueba con un navegador actualizado.");
});
