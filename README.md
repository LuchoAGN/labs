# Labs

Experimentos interactivos de backend que corren en el navegador.

**[Ver el sitio](https://luchoagn.github.io/labs/)**

| Lab | Qué puedes hacer | Tecnología |
| --- | --- | --- |
| [Consenso en vivo](https://luchoagn.github.io/labs/consenso/) | Apagar servidores, partir la red y ver cómo se recupera el clúster | Go, WebAssembly, Raft |
| [¿Aguanta tu API?](https://luchoagn.github.io/labs/aguanta/) | Lanzar una oleada de tráfico y elegir caché, límites, colas y reintentos | Go, WebAssembly, simulación |
| [Rutas de Montería](https://luchoagn.github.io/labs/rutas/) | Optimizar entregas sobre las calles reales de la ciudad | Python, Dijkstra, recocido simulado |
| [Analista de bolsillo](https://luchoagn.github.io/labs/analista/) | Soltar un CSV y ver qué esconde | Python, pandas |

## Consenso en vivo

Implementación de Raft en Go, sin dependencias: elección de líder, replicación del registro y confirmación por mayoría. No incluye compactación del registro ni cambios de miembros.

Decisiones principales:

- **Sin relojes ni goroutines.** El tiempo avanza por ticks y el azar sale de una semilla, así que cualquier fallo se puede reproducir.
- **Las pruebas atacan al algoritmo.** Recorren 3.000 escenarios con caídas y cortes de red al azar, y revisan en cada tick que no haya dos líderes en un mandato ni se pierda un dato confirmado.
- **Sin backend.** GitHub Pages sirve archivos estáticos y Go corre en el navegador como WebAssembly.

## ¿Aguanta tu API?

Simulador de una API con servidores, una base de datos y clientes que reintentan.

- **El colapso no está programado.** Sale de las reglas: cupo limitado, dos segundos de espera y hasta tres reintentos. Por eso la API puede seguir caída cuando el tráfico ya bajó.
- **Las lecciones son pruebas.** Comprueban que seis servidores no salvan a una base de datos saturada y que una cola acotada o un límite sí permiten recuperarse.
- **Es un modelo.** Los tiempos y capacidades son fijos y simplificados; sirve para entender el comportamiento, no para dimensionar un sistema real.

## Rutas de Montería

Reparte hasta 40 entregas entre uno y tres repartidores, y reduce los kilómetros totales.

- **Calles reales.** `tools/monteria.py` convierte OpenStreetMap en un grafo de 7.410 cruces que respeta los sentidos únicos. No incluye tráfico ni giros prohibidos.
- **Recocido simulado en lugar de una solución exacta.** Con 40 entregas no se pueden probar todas las opciones. En casos de siete entregas las pruebas sí las recorren todas, y el resultado coincide.
- **Python en un hilo aparte.** Pyodide se descarga de jsDelivr y corre en un Web Worker, así el mapa no se congela.

## Analista de bolsillo

Lee un CSV desconocido, deduce sus columnas y muestra hallazgos y gráficas.

- **El archivo no sale del equipo.** Python y pandas se descargan al navegador; los datos nunca se envían.
- **Reglas, no inteligencia artificial.** Cada hallazgo tiene un umbral explícito en `python/analista.py`. Si los datos no alcanzan, no se afirma nada.
- **Formatos de aquí.** Entiende `1.234,56`, `$`, fechas día/mes/año y archivos de Excel separados por punto y coma, y no confunde códigos como `00123` con números.
- **Las pruebas esconden problemas.** El ejemplo trae duplicados, huecos y un valor mal escrito; se comprueba que aparezcan todos, y que unos datos parejos no generen hallazgos.

## Estructura

```text
internal/   lógica en Go, sin nada del navegador
cmd/        conexión de cada lab de Go con JavaScript
python/     lógica en Python y sus pruebas
tools/      preparación de los datos del mapa
web/        páginas, estilos e interfaz
scripts/    construcción del sitio
```

## Desarrollo

Requiere Go 1.27 y Python 3.12 o posterior.

```sh
go test ./internal/...
pip install pandas==3.0.2
PYTHONPATH=python python3 -m unittest discover -s python/tests
./scripts/build.sh
python3 -m http.server -d dist
```

Cada cambio en `main` se prueba y se publica con GitHub Actions.

La tipografía es [Onest](https://github.com/simpals/onest), con licencia SIL OFL 1.1.

Los datos del mapa son © colaboradores de [OpenStreetMap](https://www.openstreetmap.org/copyright), con licencia ODbL 1.0. `web/rutas/monteria.json` se ofrece bajo la misma licencia.
