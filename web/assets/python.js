// Python en un hilo aparte, para que la página siga respondiendo.
// Uso: const py = await startPython({ files, module, packages, onStage });
//      const data = await py("funcion", argumento, ...);
export async function startPython({ onStage = () => {}, ...options }) {
  const worker = new Worker(new URL("python-worker.js", import.meta.url), { type: "module" });
  const waiting = new Map();
  let id = 0;

  const failAll = (error) => {
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
  };
  worker.onerror = (e) => failAll(new Error(e.message || "No se pudo iniciar Python"));
  worker.onmessage = ({ data }) => {
    if (data.stage) return onStage(data.stage);
    const { resolve, reject } = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) reject(new Error(data.error));
    else resolve(data.result);
  };
  const send = (message) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, { resolve, reject });
      worker.postMessage({ id, ...message });
    });

  await send({ start: options });
  return (name, ...args) => send({ name, args });
}
