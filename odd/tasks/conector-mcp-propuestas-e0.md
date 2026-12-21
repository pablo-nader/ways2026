# Conector MCP — E0: propuestas del asistente

Programa: [conector-mcp-cobertura-total.md](conector-mcp-cobertura-total.md). Rama `pnader/mcp-propuestas`.
Entrega: `single-pr` (el dueño pide PRs grandes por etapa, 2026-12-21).

## Objetivo

Que el conector pueda proponer escrituras riesgosas que una persona confirma en la web, y que
un test obligue a clasificar cada endpoint de la API: cubierto, excluido o pendiente.

## Diseño

### Tabla `propuestas_asistente` (tenant, RLS, docs/10 parte 12)

| Columna | Tipo | Nota |
|---|---|---|
| `id_propuesta_asistente` | int identity PK | |
| `id_tenant` | int NOT NULL | FK tenants |
| `tipo` | varchar(64) NOT NULL | lo valida el registro de ejecutores, sin CHECK |
| `payload` | jsonb NOT NULL | lo que se ejecuta al confirmar |
| `resumen` | varchar(500) NOT NULL | texto legible para la bandeja |
| `estado` | varchar(16) NOT NULL | `pendiente`, `confirmada`, `descartada` o `vencida` (CHECK) |
| `id_usuario_autor` | int NOT NULL | FK usuarios |
| `vence_el` | timestamptz NOT NULL | alta + `DiasDeVigencia` (7) |
| `id_usuario_resolvio` | int NULL | FK usuarios |
| `resuelta_el` | timestamptz NULL | |
| `id_entidad_resultante` | int NULL | |
| `created_at`, `updated_at`, `deleted_at` | | base `EntidadTenant` |

CHECK `ck_propuestas_asistente_resolucion`:
- `pendiente` no tiene resolutor ni fecha de resolución;
- `confirmada` y `descartada` tienen ambos;
- `vencida` tiene fecha de resolución, y el resolutor es opcional.

Índice `ix_propuestas_asistente_estado` sobre `(id_tenant, estado, created_at)`.

### Dominio

- `PropuestaAsistente` con transiciones puras `Confirmar`, `Descartar` y `Vencer`. Solo se
  sale de `pendiente`; cualquier otra transición lanza `ErrorDominio`.
- `EstaVencida(ahora)` se testea sin base.

### Aplicación

- `IEjecutorDePropuesta`: `Tipo`, `Politica` (nombre de la política de la API), `ValidarAsync`
  (al proponer) y `EjecutarAsync(payload)`. Devuelve el id de la entidad resultante, si la hay.
- `ServicioDePropuestasAsistente`: `CrearAsync`, `ListarAsync` (paginado, orden y filtros por
  columna), `ObtenerAsync`, `ConfirmarAsync`, `DescartarAsync` y `ListarPropiasAsync` (para MCP).
- Vencimiento perezoso: una propuesta pendiente con `vence_el` pasado se informa como vencida.
  Al confirmar o descartar se persiste el estado `vencida` y se rechaza la operación.
- Confirmación:
  1. reclama la fila con un UPDATE condicional (`estado='pendiente'` y `vence_el` futuro);
  2. ejecuta con el `Servicio*` de la web, bajo la sesión de quien confirma;
  3. guarda la entidad resultante.
  Si la ejecución falla, la fila vuelve a `pendiente` y el error sube tal cual. Si dos
  personas confirman a la vez, la segunda recibe 409.
- Auditoría: `propuesta.creada`, `propuesta.confirmada` y `propuesta.descartada` (entidad
  `propuesta_asistente`). La acción ejecutada se audita igual que desde la web; el vínculo
  con el asistente queda en `propuesta.confirmada`.
- Primer ejecutor: `ajuste_de_stock`, con `SolicitudDeAjusteDeStock` y la política
  `GestionDeCatalogo`, que ejecuta `ServicioDeStock.AjustarAsync`.

### API: `/api/propuestas-asistente` (Supervisor y Admin)

- `GET /`: grilla con `estado`, `tipo`, `orden`, `direccion`, `pagina` y `limite`. Cada
  persona ve solo los tipos cuya política cumple.
- `GET /{id}`.
- `POST /{id}/confirmacion`: exige además la política del ejecutor.
- `POST /{id}/descarte`.

### MCP

- `proponer_ajuste_de_stock` (B, Admin): valida, crea la propuesta y devuelve el link
  `/asistente/propuestas?id=N`.
- `mis_propuestas` (R): las propuestas propias, con filtro de estado y límite.
- `descartar_propuesta` (D): solo propias y pendientes.

### Web

- Ruta `/asistente/propuestas` (Supervisor y Admin) con su entrada en el menú.
- Grilla con todas las columnas ordenables y filtro por columna en tipo y estado.
- Acciones Confirmar y Descartar, con una confirmación previa.
- `?id=N` abre el detalle en un modal.

### Cobertura

`CoberturaDelConectorTests` recorre `EndpointDataSource` y exige que cada `(método, ruta)` esté
en el catálogo como `Cubierto(herramienta)`, `Excluido(motivo)` o `Pendiente(etapa)`. También
falla si el catálogo tiene una entrada sin endpoint o una herramienta que no existe.

## Tareas

- [ ] T1 Backend: tabla, dominio, servicio, ejecutor, API, herramientas MCP, catálogo de cobertura, docs y tests. Ruta: delegada (más de 2 archivos no triviales).
- [ ] T2 Web: bandeja, menú y tests. Ruta: delegada.
- [ ] T3 Cierre: verificación visual, judgment-day y PR.

## Riesgo aceptado

Si el proceso cae entre el reclamo de la fila y la ejecución, la propuesta queda `confirmada`
sin efecto. Se acepta porque la auditoría de la acción ejecutada permite detectarlo. Se
revisa si aparece algún ejecutor que no sea idempotente.

## Evidencia

### T1 — parcial (2026-12-21)

Observado:
- `dotnet build` de Ways.Application, Ways.Api y Ways.IntegrationTests: 0 errores.
- `dotnet test tests/Ways.Domain.Tests`: 3180 superadas, 0 fallas (con la entidad y la auditoría; 15 pruebas de transiciones de `PropuestaAsistente`, RED observado como error de compilación y luego GREEN).
- `dotnet test tests/Ways.Application.Tests`: 2033 superadas, 0 fallas, con el golden de dependientes actualizado (3 filas de `propuestas_asistente`) y `CrearAsync` / `ResolverDescarteAsync` en la guarda de escrituras sin reintento.

No observado (el daemon de Docker no arrancó en la máquina: Docker Desktop quedó con el motor detenido y un diálogo de error):
- Las suites de integración nuevas están escritas y compilan, pero NO se ejecutaron: `PropuestasAsistenteEndpointsTests`, `PropuestasAsistenteRlsTests`, `ConectorMcpPropuestasTests`, `ConectorMcpConjuntoDeHerramientasTests` (14 herramientas), `ConectorMcpDescripcionesYConstantesTests` y la entrada de allowlist de `SuperficieDeAutorizacionTests`.
- Falta el catálogo de cobertura (`CoberturaDelConectorTests` + `CatalogoDeCoberturaDelConector`): necesita enumerar los endpoints con el host de pruebas, que necesita Docker.
- Evidencia de mutación pendiente: sacar `estado = pendiente` del reclamo (debe fallar `DosConfirmacionesALaVezEjecutanUnaSolaYLaOtraRecibe409`), sacar el filtro de tipos visibles del listado (debe fallar `UnSupervisorNoVeNiResuelve...`), omitir `HabilitarRlsDeTenant` en la migración (deben fallar las pruebas de `PropuestasAsistenteRlsTests`).

### T2 — web (2026-12-21)

Observado (en `src/Ways.Web`, con `node_modules` enlazado al del checkout principal):
- `npx vitest run src/paginas/PropuestasAsistente.test.tsx src/api/propuestasAsistente.test.ts src/componentes`: 61 archivos, 944 pruebas superadas, 0 fallas (27 de la pantalla, las del cliente y `menu.test.ts` con la entrada nueva).
- `npx tsc -b`: sin errores en los archivos tocados; quedan 20 líneas de error preexistentes por módulos que el `node_modules` compartido no tiene (`@fontsource-variable/*`, `fake-indexeddb`, `qrcode`).
- `npx oxlint`: sin hallazgos en los archivos nuevos o tocados.
- `npx vitest run` completo: 12233 pruebas superadas, 0 fallas; 17 archivos no cargan por esos mismos módulos faltantes (p. ej. `App.test.tsx`: `Failed to resolve import "@fontsource-variable/instrument-sans/standard.css"`), no por el cambio.
- `dotnet test tests/Ways.IntegrationTests --filter RutasDeLaSpaTests`: 46 superadas (incluye `LaListaDeRutasHeredadasCoincideConLasRutasDeAppTsx` con `asistente`; no necesitó Docker).

Decisiones:
- Columna Autor sin orden: el servidor no ordena por autor (`ColumnasDeOrden` solo tiene id, tipo, resumen, estado, creada, vence). Un orden local solo ordenaría la página cargada, así que la columna queda con `<th>` plano y la prueba fija esa excepción. Pendiente de T1: agregar la clave `autor` al servicio y a `COLUMNAS_ORDENABLES_DE_PROPUESTAS`.
- Menú: la entrada vive en Administración → Configuración, para no agregar una cuarta columna a la barra (`Layout.test.tsx` fija tres secciones).
- Predicado `puedeGestionarAsistente` en `api/tipos.ts` (no hay predicados de rol en `auth/`).
- El doble clic lo absorben el ref de la pantalla y el guard de `ConfirmacionDeBaja`; sacar el ref no hace fallar la prueba porque el guard del componente lo cubre solo.
- No observado: verificación visual contra el prototipo (T3).
