const ROLES = ["follower", "candidate", "leader"];
const LABELS = { follower: "Seguidor", candidate: "Candidato", leader: "Líder", off: "Apagado" };
const HUES = [48, 200, 145, 325, 25, 265];
const TICKS_PER_SECOND = 60;
const CELLS = 10;

// Mismo orden que los tipos de mensaje y de evento en Go.
const MESSAGE = { voteRequest: 0, voteReply: 1, append: 2, appendReply: 3 };
const EVENTS = [
  (e) => `${name(e.node)} dejó de oír al líder y pide votos`,
  (e) => `${name(e.node)} ganó la elección del mandato ${e.term}`,
  (e) => `${name(e.node)} descubrió un mandato más nuevo y cedió`,
  (e) => `${name(e.node)} se apagó`,
  (e) => `${name(e.node)} volvió a encenderse`,
  () => "La red se partió en dos",
  () => "La red se reparó",
  (e) => `El dato ${e.cmd} quedó confirmado`,
];

const $ = (id) => document.getElementById(id);
const name = (id) => `S${id + 1}`;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

let raft;
let view;
let paused = reducedMotion;
let speed = 1;
let pending = 0; // fracción de tick acumulada
let last = 0;
let writes = 0;
let greeted = false;

const positions = Array.from({ length: 5 }, (_, i) => {
  const angle = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
  return { x: 0.5 + 0.36 * Math.cos(angle), y: 0.53 + 0.38 * Math.sin(angle) };
});

const make = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

// Solo toca el DOM si algo cambió: se ejecuta en cada cuadro.
const setText = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};
const setAttr = (node, key, value) => {
  if (node.getAttribute(key) !== value) node.setAttribute(key, value);
};

const nodes = positions.map((p, id) => {
  const button = make("button", "node");
  button.type = "button";
  button.disabled = true;
  button.style.left = `${p.x * 100}%`;
  button.style.top = `${p.y * 100}%`;
  const role = make("span");
  const term = make("small");
  button.append(make("b", "", name(id)), role, term);
  button.addEventListener("click", () => {
    if (view.nodes[id].alive) raft.crash(id);
    else raft.restart(id);
    refresh();
  });
  $("nodes").append(button);
  return { button, role, term };
});

const rows = positions.map((_, id) => {
  const row = make("div", "row");
  const cells = Array.from({ length: CELLS }, () => make("i", "cell none"));
  row.append(make("b", "", name(id)), ...cells);
  $("logs").append(row);
  return { row, cells };
});

const roleOf = (n) => (n.alive ? ROLES[n.role] : "off");
const reach = (id) =>
  view.nodes.filter((n) => n.alive && (!view.split || n.side === view.nodes[id].side)).length;
const leaders = () =>
  view.nodes
    .map((n, id) => ({ id, term: n.term, role: roleOf(n) }))
    .filter((n) => n.role === "leader")
    .sort((a, b) => b.term - a.term);

function describe() {
  const alive = view.nodes.filter((n) => n.alive).length;
  const lead = leaders();
  const able = lead.find((l) => reach(l.id) >= view.quorum);
  const stuck = lead.find((l) => reach(l.id) < view.quorum);

  if (alive < view.quorum) {
    return `Quedan ${alive} de 5 encendidos y hacen falta ${view.quorum}. Sin mayoría no se puede confirmar ningún dato.`;
  }
  if (able && stuck) {
    return `${name(able.id)} lidera el lado con mayoría. ${name(stuck.id)} todavía se cree líder, pero ya no puede confirmar nada.`;
  }
  if (stuck) {
    return `${name(stuck.id)} quedó aislado y no puede confirmar datos. El otro lado está por elegir un líder.`;
  }
  if (able) {
    return `${name(able.id)} lidera el mandato ${able.term}. Mientras los demás oigan sus latidos, nadie pedirá votos.`;
  }
  return "No hay líder. El primero al que se le acabe la espera pedirá votos.";
}

function refresh() {
  view = raft.state();

  view.nodes.forEach((n, id) => {
    const role = roleOf(n);
    const ui = nodes[id];
    setAttr(ui.button, "data-role", role);
    setAttr(ui.button, "aria-label", `${name(id)}, ${LABELS[role]}. ${n.alive ? "Apagar" : "Encender"}`);
    setText(ui.role, LABELS[role]);
    setText(ui.term, `mandato ${n.term}`);

    rows[id].row.classList.toggle("off", !n.alive);
    rows[id].cells.forEach((cell, i) => {
      const entry = n.log[i];
      const done = view.first + i < n.commit;
      setAttr(cell, "class", !entry ? "cell none" : done ? "cell done" : "cell");
      setText(cell, entry ? entry.cmd || "·" : "");
      if (entry) setAttr(cell, "style", `--hue: ${HUES[entry.term % HUES.length]}`);
    });
  });

  for (const e of view.events) {
    $("events").prepend(make("li", "", EVENTS[e.kind](e)));
    while ($("events").children.length > 5) $("events").lastChild.remove();
  }

  setText($("status"), describe());
  const lead = leaders();
  $("write").disabled = lead.length === 0;
  $("kill").disabled = lead.length === 0;
  $("split").disabled = view.split;
  $("repair").disabled = !view.split && view.nodes.every((n) => n.alive);

  // Un primer dato para que el registro no empiece vacío.
  if (!greeted && lead.length) {
    greeted = true;
    write();
  }
}

// Durante una partición puede haber dos líderes, y cada uno atiende a su lado.
function write() {
  for (const l of leaders()) raft.propose(l.id, String(++writes));
  refresh();
}

const canvas = $("net");
const ctx = canvas.getContext("2d");

function draw() {
  const { clientWidth: w, clientHeight: h } = canvas;
  const scale = Math.min(devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const at = (id) => ({ x: positions[id].x * w, y: positions[id].y * h });
  const radius = nodes[0].button.offsetWidth / 2;

  ctx.lineWidth = 1.5;
  for (let a = 0; a < 5; a++) {
    for (let b = a + 1; b < 5; b++) {
      const cut = view.split && view.nodes[a].side !== view.nodes[b].side;
      const up = view.nodes[a].alive && view.nodes[b].alive;
      ctx.strokeStyle = cut ? "rgb(255 110 110 / 0.4)" : `rgb(143 160 210 / ${up ? 0.3 : 0.1})`;
      ctx.setLineDash(cut ? [3, 9] : []);
      ctx.beginPath();
      ctx.moveTo(at(a).x, at(a).y);
      ctx.lineTo(at(b).x, at(b).y);
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);

  // Anillo de espera: al completarse, el nodo pide votos.
  const now = view.now + pending;
  view.nodes.forEach((n, id) => {
    if (!n.alive || ROLES[n.role] === "leader") return;
    const done = Math.min(1, Math.max(0, (now - n.waitFrom) / (n.waitTo - n.waitFrom)));
    ctx.strokeStyle = ROLES[n.role] === "candidate" ? "#d08bff" : "rgb(143 180 255 / 0.75)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(at(id).x, at(id).y, radius + 7, -Math.PI / 2, -Math.PI / 2 + done * 2 * Math.PI);
    ctx.stroke();
  });

  for (const m of view.messages) {
    let t = (now - m.sent) / (m.arrives - m.sent);
    t = Math.min(1, Math.max(0, t));
    if (m.blocked && t > 0.5) continue; // se pierde en el corte
    const from = at(m.from);
    const to = at(m.to);
    const vote = m.type === MESSAGE.voteRequest || m.type === MESSAGE.voteReply;
    const reply = m.type === MESSAGE.voteReply || m.type === MESSAGE.appendReply;
    ctx.globalAlpha = reply ? 0.65 : 1;
    ctx.fillStyle = m.blocked ? "#ff6e6e" : vote ? "#d08bff" : m.data ? "#facc15" : "#8fb4ff";
    ctx.beginPath();
    ctx.arc(
      from.x + (to.x - from.x) * t,
      from.y + (to.y - from.y) * t,
      m.data ? 7 : reply ? 3 : 4.5,
      0,
      2 * Math.PI,
    );
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function frame(time) {
  // Tras volver de otra pestaña no se recupera el tiempo perdido de golpe.
  const elapsed = Math.min(0.1, (time - last) / 1000);
  last = time;
  if (!paused) {
    pending += elapsed * TICKS_PER_SECOND * speed;
    const ticks = Math.floor(pending);
    if (ticks > 0) {
      pending -= ticks;
      raft.step(ticks);
      refresh();
    }
  }
  draw();
  requestAnimationFrame(frame);
}

function showPause() {
  setText($("pause"), paused ? "Continuar" : "Pausar");
}

function restart() {
  raft.reset(crypto.getRandomValues(new Uint32Array(1))[0] >>> 1);
  writes = 0;
  greeted = false;
  pending = 0;
  $("events").replaceChildren();
  refresh();
}

function connect() {
  $("write").addEventListener("click", write);
  $("kill").addEventListener("click", () => {
    raft.crash(leaders()[0].id);
    refresh();
  });
  // Aísla al líder con otro nodo: es el corte más interesante.
  $("split").addEventListener("click", () => {
    const first = leaders()[0]?.id ?? 0;
    raft.partition(first, (first + 1) % 5);
    refresh();
  });
  $("repair").addEventListener("click", () => {
    raft.heal();
    view.nodes.forEach((_, id) => raft.restart(id));
    refresh();
  });
  $("pause").addEventListener("click", () => {
    paused = !paused;
    showPause();
  });
  $("speed").addEventListener("change", (e) => {
    speed = Number(e.target.value);
  });
  $("reset").addEventListener("click", restart);
}

async function start() {
  const go = new Go();
  const response = await fetch("consenso.wasm");
  if (!response.ok) throw new Error(`consenso.wasm respondió ${response.status}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), go.importObject);
  go.run(instance);
  raft = globalThis.consenso;

  connect();
  restart();
  for (const { button } of nodes) button.disabled = false;
  $("pause").disabled = false;
  $("reset").disabled = false;
  $("loading").hidden = true;
  showPause();
  last = performance.now();
  requestAnimationFrame(frame);
}

start().catch((error) => {
  console.error(error);
  $("loading").textContent = "No se pudo cargar la simulación. Recarga la página o prueba con un navegador actualizado.";
});
