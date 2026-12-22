# Labs

Experimentos interactivos de backend que corren en el navegador.

**[Ver el sitio](https://luchoagn.github.io/labs/)**

| Lab | Qué puedes hacer | Tecnología |
| --- | --- | --- |
| [Consenso en vivo](https://luchoagn.github.io/labs/consenso/) | Apagar servidores, partir la red y ver cómo se recupera el clúster | Go, WebAssembly, Raft |

## Consenso en vivo

Implementación de Raft en Go, sin dependencias: elección de líder, replicación del registro y confirmación por mayoría. No incluye compactación del registro ni cambios de miembros.

Decisiones principales:

- **Sin relojes ni goroutines.** El tiempo avanza por ticks y el azar sale de una semilla, así que cualquier fallo se puede reproducir.
- **Las pruebas atacan al algoritmo.** Recorren 3.000 escenarios con caídas y cortes de red al azar, y revisan en cada tick que no haya dos líderes en un mandato ni se pierda un dato confirmado.
- **Sin backend.** GitHub Pages sirve archivos estáticos y Go corre en el navegador como WebAssembly.

## Estructura

```text
internal/   lógica en Go, sin nada del navegador
cmd/        conexión de cada lab con JavaScript
web/        páginas, estilos e interfaz
scripts/    construcción del sitio
```

## Desarrollo

Requiere Go 1.27.

```sh
go test ./internal/...
./scripts/build.sh
python3 -m http.server -d dist
```

Cada cambio en `main` se prueba y se publica con GitHub Actions.

La tipografía es [Onest](https://github.com/simpals/onest), con licencia SIL OFL 1.1.
