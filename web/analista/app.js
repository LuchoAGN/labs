import { barChart, compact, el, lineChart, number, table } from "../assets/charts.js";
import { startPython } from "../assets/python.js";

const MAX_MB = 20;
const $ = (id) => document.getElementById(id);
const say = (text) => ($("status").textContent = text);
const percent = (share) => `${number(share * 100)} %`;
const exact = (value) => number(value, 2);
const count = (n, one, many) => `${number(n)} ${n === 1 ? one : many}`;

const MONTHS = "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre".split(" ");
function period(text) {
  const [year, month, day] = text.split("-");
  if (day) return `${Number(day)} de ${MONTHS[month - 1]} de ${year}`;
  return month ? `${MONTHS[month - 1]} de ${year}` : year;
}

let python;
let methods = {};
let turn = 0;

const draw = lineChart($("line"), { height: 240, label: "Evolución de la medida elegida" });

// Cada hallazgo: lo que pasa y por qué importa.
const explain = {
  duplicates: (f) => [
    count(f.count, "fila repetida", "filas repetidas"),
    "Son idénticas a otra en todas las columnas. Si no es a propósito, tus totales están inflados.",
  ],
  missing: (f) => [
    `A «${f.column}» le falta el ${percent(f.share)} de los valores`,
    `Hay ${count(f.count, "celda vacía", "celdas vacías")}. Los promedios de esa columna solo cuentan las demás.`,
  ],
  peak: (f) => [
    `${f.unit === "año" ? `El año ${f.period}` : period(f.period).replace(/^./, (c) => c.toUpperCase())} destaca en «${f.measure}»`,
    `${f.how === "sum" ? "Suma" : "Promedia"} ${exact(f.value)}, un ${percent(f.above)} más que un ${f.unit} típico.`,
  ],
  concentration: (f) => [
    `«${f.name}» concentra el ${percent(f.share)} de «${f.measure}»`,
    `Hay ${f.groups} valores en «${f.group}». En un reparto parejo le tocaría el ${percent(1 / f.groups)}.`,
  ],
  relation: (f) => [
    `«${f.a}» y «${f.b}» ${f.r > 0 ? "suben juntas" : "van en sentido contrario"}`,
    `Correlación de ${exact(f.r)} en ${number(f.rows)} filas. No prueba que una cause la otra.`,
  ],
  extremes: (f) => [
    `«${f.column}» tiene ${count(f.count, "valor muy fuera de lo normal", "valores muy fuera de lo normal")}`,
    `El más llamativo es ${exact(f.value)}, en la fila ${number(f.line)} del archivo. Lo típico es ${exact(f.typical)}.`,
  ],
};

const KINDS = { number: "Número", date: "Fecha", category: "Categoría", text: "Texto", id: "Código" };

function describe(c) {
  if (c.range) return `De ${exact(c.range[0])} a ${exact(c.range[2])}; mediana ${exact(c.range[1])}`;
  if (c.dates) return `Del ${period(c.dates[0])} al ${period(c.dates[1])}`;
  if (c.common) return `Lo más común: ${c.common}`;
  return c.distinct ? "" : "Sin datos";
}

function options(select, names, none) {
  select.replaceChildren(
    ...names.map((n) => new Option(n, n)),
    ...(none ? [new Option(none, "")] : []),
  );
  select.closest("label").hidden = !names.length;
}

function show(name, report) {
  $("title").textContent = name;
  $("rows").textContent = number(report.rows);
  $("columns").textContent = number(report.columns.length);
  $("missing").textContent = number(report.missing);

  const items = report.findings.map((f) => {
    const [title, why] = explain[f.type](f);
    const li = el("li");
    li.append(el("b", "", title), el("span", "", why));
    return li;
  });
  $("findings").replaceChildren(
    ...(items.length ? items : [el("li", "", "Nada fuera de lo común. Los datos se ven parejos y completos.")]),
  );

  table(
    $("schema"),
    ["Columna", "La leí como", "Vacías", "Distintos", "Resumen"],
    report.columns.map((c) => [c.name, KINDS[c.kind], number(c.missing), number(c.distinct), describe(c)]),
  );

  const named = (kind) => report.columns.filter((c) => c.kind === kind).map((c) => c.name);
  methods = report.methods;
  options($("measure"), Object.keys(methods));
  options($("date"), named("date"));
  options($("group"), named("category"));
  const strong = report.findings.find((f) => f.type === "concentration");
  if (strong) $("group").value = strong.group;
  $("explorer").hidden = !report.measure || !(named("date").length || named("category").length);
  $("result").hidden = false;
  if ($("explorer").hidden) return;
  $("measure").value = report.measure;
  $("how").value = methods[report.measure];
  return explore();
}

async function explore() {
  const mine = ++turn;
  const [measure, how, date, group] = ["measure", "how", "date", "group"].map((id) => $(id).value);
  const view = await python("explore", measure, how, date, group);
  if (mine !== turn) return;
  const what = `${how === "sum" ? "Suma" : "Promedio"} de «${measure}»`;

  $("time").hidden = !view.time;
  if (view.time) {
    const { labels, values, unit, partial } = view.time;
    $("time-title").textContent = `${what} por ${unit}`;
    draw({ labels: labels.map(period), series: [{ name: what, color: "var(--s1)", values }] });
    $("partial").textContent = partial ? `El último ${unit} puede estar incompleto.` : "";
    table($("time-table"), ["Periodo", what], labels.map((l, i) => [period(l), exact(values[i])]));
  }
  $("groups").hidden = !view.groups;
  if (view.groups) {
    $("groups-title").textContent = `${what} por «${group}»`;
    barChart($("bars"), view.groups, compact);
  }
}

function busy(on) {
  for (const id of ["example", "choose"]) $(id).disabled = on;
}

async function run(name, work) {
  busy(true);
  $("result").hidden = true;
  turn++;
  try {
    python ??= await startPython({
      files: ["analista.py", "ejemplo.py", "analista_web.py"],
      module: "analista_web",
      packages: ["pandas"],
      onStage: (stage) => say(stage === "python" ? "Iniciando Python…" : "Cargando pandas…"),
    });
    say(`Analizando ${name}…`);
    const report = await work();
    if (report.problem) return say(report.problem);
    await show(name, report);
    say("Listo. Puedes soltar otro archivo cuando quieras.");
    $("title").focus({ preventScroll: true });
    $("title").scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  } catch (error) {
    console.error(error);
    say(
      python
        ? "No pude analizar ese archivo. Revisa que sea un CSV con encabezados."
        : "No se pudo iniciar Python. Revisa tu conexión e inténtalo de nuevo.",
    );
  } finally {
    busy(false);
  }
}

function open(file) {
  if (!file || $("example").disabled) return;
  if (file.size > MAX_MB * 1024 * 1024) return say(`El archivo supera el máximo de ${MAX_MB} MB.`);
  run(file.name, async () => python("analyze", new Uint8Array(await file.arrayBuffer())));
}

$("example").addEventListener("click", () => run("ventas-de-ejemplo.csv", () => python("example")));
$("choose").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", () => {
  open($("file").files[0]);
  $("file").value = "";
});

// Soltar el archivo en cualquier parte sirve, y evita que el navegador lo abra.
addEventListener("dragover", (e) => {
  e.preventDefault();
  $("drop").classList.add("over");
});
addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) $("drop").classList.remove("over");
});
addEventListener("drop", (e) => {
  e.preventDefault();
  $("drop").classList.remove("over");
  open(e.dataTransfer.files[0]);
});

$("controls").addEventListener("submit", (e) => e.preventDefault());
$("controls").addEventListener("change", (e) => {
  if (e.target.id === "measure") $("how").value = methods[$("measure").value];
  explore().catch((error) => {
    console.error(error);
    say("No pude calcular esa combinación. Prueba con otra.");
  });
});
