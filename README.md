# Labs

Experimentos interactivos de backend que corren en el navegador.

**[Ver el sitio](https://luchoagn.github.io/labs/)**

| Lab | Qué puedes hacer | Tecnología |
| --- | --- | --- |
| [Consenso en vivo](https://luchoagn.github.io/labs/consenso/) | Apagar servidores, partir la red y ver cómo se recupera el clúster | Go, WebAssembly, Raft |
| [¿Aguanta tu API?](https://luchoagn.github.io/labs/aguanta/) | Lanzar una oleada de tráfico y elegir caché, límites, colas y reintentos | Go, WebAssembly, simulación |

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
