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
  Si el ejecutor rechaza de forma determinística (regla de negocio o restricción), la fila vuelve a `pendiente` y el error
  sube tal cual; ante un fallo transitorio o incierto queda `confirmada` y sube como 503. Si dos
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

- [x] T1 Backend: tabla, dominio, servicio, ejecutor, API, herramientas MCP, catálogo de cobertura, docs y tests. Ruta: delegada (más de 2 archivos no triviales).
- [x] T2 Web: bandeja, menú y tests. Ruta: delegada.
- [ ] T3 Cierre: verificación visual, judgment-day y PR.

## Riesgo aceptado

Si el proceso cae entre el reclamo de la fila y la ejecución, o si el reclamo o el ejecutor fallan
de forma transitoria o incierta (503 `resultado_incierto`), la propuesta queda `confirmada`
aunque quizás sin efecto, y no hay forma de reabrirla: se vuelve a proponer. Se prefiere a
devolverla a `pendiente`, que permitiría aplicar dos veces un efecto que sí se confirmó. Se
detecta por la auditoría de la acción ejecutada. Se revisa si aparece algún ejecutor que no sea
idempotente o si hace falta un camino de recuperación.

## Evidencia

### T1 — verificación con Docker (2026-12-21)

Corridas observadas (detalle de totales de la suite completa al final de esta sección):
- Primera corrida filtrada de integración (`Propuesta|ConectorMcp|SuperficieDeAutorizacion|AislamientoDeTenant|Rls|Stock|RutasDeLaSpa`): 935 superadas, 4 fallas, todas de pruebas nuestras y corregidas sin tocar la lógica: el caso de la tabla RLS repetía el mail del usuario sembrado entre casos (nombre con el largo del estado, ahora con un sufijo aleatorio); la comparación del payload buscaba `"cantidad":5` y jsonb lo guarda con espacio (ahora se parsea el JSON); y las dos pruebas de `ConectorMcpConjuntoDeHerramientasTests` no tenían las tres herramientas nuevas ni la frase de escritura (las instrucciones del servidor se actualizaron: "salvo crear_borrador_de_compra, proponer_ajuste_de_stock, descartar_propuesta, asociar_codigo_de_barras y asociar_codigo_de_proveedor", y las tres herramientas nuevas en la lista de Admin).
- `CoberturaDelConectorTests` (4 pruebas): todo endpoint clasificado, ninguna entrada sin endpoint, toda herramienta cubierta se publica y toda herramienta publicada cubre algún endpoint. Catálogo generado desde el `EndpointDataSource` real: 426 endpoints = 17 cubiertos, 89 excluidos con motivo y 320 pendientes (E1 75, E2 69, E3 35, E4 29, E5 24, E6 6, E7 30, E8 28, E9 24).
- El orden por `autor` se afirma con el primer ítem de la lista ascendente y descendente (`LaGrillaOrdenaPorAutorPorSuNombreDeUsuarioEnAmbosSentidos`).

Mutaciones (se aplicó, se corrió la prueba nombrada, se revirtió):
1. Reclamo sin `estado = pendiente` (línea del `ExecuteUpdateAsync` de `ConfirmarAsync`): con dos confirmaciones simultáneas la prueba seguía verde porque la lectura previa cubre el caso casi secuencial; se subió a 8 simultáneas y `ConfirmacionesSimultaneasEjecutanUnaSolaYLasDemasRecibenElConflicto` falló 3 de 3 corridas (`Assert.Equal` de conteo de 200 / 409). Revertido.
2. Listado sin el filtro de tipos visibles: fallan `UnSupervisorNoVeNiResuelveLosTiposQueExigenLaPoliticaDelAdmin` y `UnTipoSinEjecutorRegistradoNoApareceParaNadie`. Revertido.
3. Migración sin `HabilitarRlsDeTenant("propuestas_asistente")`: fallan `UnaSesionDeOtroTenantNoVeLaPropuestaPorSqlCrudoNiPorEf`, `UnaSesionDeOtroTenantNoPuedeActualizarLaPropuesta`, `UnInsertConIdTenantAjenoSeRechazaPorLaPoliticaDeRls` y `AislamientoDeTenantTests.LaCoberturaDePoliciesEsCompleta`. Revertido.

Suites completas (misma rama, un solo run de integración a la vez, Docker 29.6.2):
- `dotnet test tests/Ways.Domain.Tests`: 3180 superadas, 0 fallas.
- `dotnet test tests/Ways.Application.Tests`: 2033 superadas, 0 fallas.
- `dotnet test tests/Ways.IntegrationTests` (suite entera, 4 h 1 m local): 7634 superadas, 0 fallas, 0 omitidas.
La casilla de T1 queda sin tildar: la marca la pone quien commitea.

### Judgment-day ronda 1 — correcciones (2026-12-21)

- F1: el reclamo de `ConfirmarAsync` y el revert de `RevertirAsync` corren bajo `FabricaDeEstrategiaSinReintento` (agregados a la lista de `EscriturasSinReintentoEstructuralesTests`). Prueba: `ElReclamoDeLaConfirmacionNoSeReintentaAnteUnFalloTransitorio` (interceptor 40001 sobre el UPDATE de `propuestas_asistente`: un solo intento, el ejecutor no corre).
- F2: el revert a `pendiente` solo ocurre ante un rechazo determinístico (`ErrorDominio` < 500 o un error de la base con SQLSTATE que no es transitorio según `FallosTransitorios.EsTransitorioEnLaCadena`). Un fallo transitorio, una cancelación o cualquier otro error dejan la fila `confirmada` y suben. Pruebas: `UnFalloTransitorioDelEjecutorDejaLaPropuestaConfirmadaYSubeElFallo` y `UnRechazoDeterministicoDelEjecutorDevuelveLaPropuestaAPendiente` (dominio y restricción 23503).
- F3: doc 10 parte 12 y este documento alineados con el CHECK (la vencida lleva fecha de resolución; el resolutor es opcional) y con la nueva semántica de la confirmación.
- F4: `descartar_propuesta` busca la propuesta por id entre las propias (`ObtenerPropiaONuloAsync`) en vez de escanear las 100 más recientes. Prueba: `RepetirElDescarteDeUnaPropiaMuyViejaLoInformaAunConMasDeCienPropuestasMasNuevas`.
- F5: el resumen del listado incluye la clave de orden `autor`.
- F6: los endpoints de la bandeja (listado y detalle) pasan a `Excluido` (superficie de confirmación de la web). `descarte` sigue `Cubierto("descartar_propuesta")`: la herramienta ejecuta esa misma operación, acotada a las propias. `mis_propuestas` queda sin endpoint, así que se declara en `HerramientasSinEndpoint` con su motivo y la prueba exige que esa lista coincida exactamente con las herramientas publicadas sin endpoint (ni sobra ni falta ninguna).

Mutaciones (se aplicó, se corrió la prueba nombrada, se revirtió):
1. `catch` sin filtro en `ConfirmarAsync` (el catch-all original): `UnFalloTransitorioDelEjecutorDejaLaPropuestaConfirmadaYSubeElFallo` falla (`Expected "confirmada"`, `Actual "pendiente"`). Revertido.
2. Reclamo sin la estrategia sin reintento: `ElReclamoDeLaConfirmacionNoSeReintentaAnteUnFalloTransitorio` falla (el reintento oculta el `PostgresException`). Revertido.
3. `descartar_propuesta` con el escaneo de las 100 más recientes: `RepetirElDescarteDeUnaPropiaMuyViejaLoInformaAunConMasDeCienPropuestasMasNuevas` falla. Revertido.

Verificación (Release: el API local de las comprobaciones visuales bloquea los binarios de Debug): build 0 errores; integración filtrada (`Propuesta|ConectorMcp|CoberturaDelConector|EscriturasSinReintento|SuperficieDeAutorizacion`) 471 superadas, 0 fallas; `Ways.Application.Tests` 2037 superadas, 0 fallas.

### T3 — verificación visual y judgment-day (2026-12-21)

- Visual: app local (Postgres aislado, API y Vite en `propuestas.localhost`) con tenant de prueba y
  cinco propuestas sembradas. Revisados: la grilla filtrada por pendientes y con todos los estados,
  en tema oscuro y claro, a 1440 px; el detalle `?id=N`; y el error de confirmación ("No existe el
  artículo 1."), que deja la fila en `pendiente`. Hallazgo: en el detalle, Confirmar y Descartar se
  veían más chicos que Cerrar, corregido en `e921e868`. A 1009 px la grilla scrollea en horizontal,
  como el resto de las grillas.
- Judgment-day ronda 1: los dos jueces confirmaron F1 (reclamo con reintento) y F2 (revert ante fallo
  ambiguo que permitía doble ajuste), más F3–F6 menores. Corregidos en `1a423529`. En la re-revisión
  acotada, los dos jueces dieron F1–F6 por corregidos y sin defectos nuevos. Ambos dejaron como
  WARNING informativo que una confirmada incierta queda trabada sin camino de recuperación; queda
  documentado en Riesgo aceptado.
- Veredicto: JUDGMENT: APPROVED.
