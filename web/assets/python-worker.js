import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

let pyodide;
let module;

async function start({ files, module: name, packages = [] }) {
  postMessage({ stage: "python" });
  pyodide = await loadPyodide();
  if (packages.length) {
    postMessage({ stage: "packages" });
    await pyodide.loadPackage(packages);
  }
  for (const file of files) {
    const response = await fetch(new URL(`../python/${file}`, import.meta.url));
    if (!response.ok) throw new Error(`${file} respondió ${response.status}`);
    pyodide.FS.writeFile(`/home/pyodide/${file}`, await response.text());
  }
  module = pyodide.pyimport(name);
}

function call(name, args) {
  const values = args.map((a) => pyodide.toPy(a));
  try {
    return JSON.parse(module[name](...values));
  } finally {
    for (const v of values) v?.destroy?.();
  }
}

// Las peticiones se atienden en orden: ninguna empieza antes de terminar la anterior.
let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const result = data.start ? await start(data.start) : call(data.name, data.args);
      postMessage({ id: data.id, result });
    } catch (error) {
      postMessage({ id: data.id, error: String(error.message ?? error) });
    }
  });
};
