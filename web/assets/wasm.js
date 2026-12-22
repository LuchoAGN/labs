// Carga un programa de Go y devuelve el objeto que publica en el navegador.
export async function loadGo(url, name) {
  const go = new Go();
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} respondió ${response.status}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), go.importObject);
  go.run(instance);
  return globalThis[name];
}

export const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
