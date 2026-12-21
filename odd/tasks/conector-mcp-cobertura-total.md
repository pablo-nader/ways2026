# Conector MCP — cobertura total del sistema (plan)

Estado: PLAN, sin código. Fecha: 2026-12-21.

## Objetivo

Que toda función de back office de Ways se pueda operar desde el conector MCP, con la misma
política de roles que la web, y que toda escritura riesgosa quede como borrador o propuesta
que una persona confirma en la web.

"100%" se define así: cada endpoint de la API tiene una herramienta que lo cubre o figura en la
lista de exclusiones con su motivo. Un test estructural lo verifica (ver E0).

## Relevamiento

### API (unos 380 endpoints en 42 archivos `src/Ways.Api/Endpoints/*Endpoints.cs`)

| Módulo | R | W | Notas |
|---|---|---|---|
| Artículos | 14 | 16 | ABM, imagen, códigos, precios y precios programados |
| Familias / Combos / Ofertas | 7 | 12 | ABM; `resolver*` y `vigentes` son cálculos del POS |
| Catálogos genéricos y fiscales | 5 | 3 | `/api/catalogos/{recurso}`; fiscales solo lectura |
| Stock | 2 | 7 | ajustes, transferencias, conteos, lotes, decomiso, mínimos |
| Ventas | 7 | 6 | checkout con CAE, anulación, cambio de medios |
| Presupuestos / Remitos | 5 | 9 | en pausa en el menú; remitos facturables |
| Caja / turnos | 8 | 6 | apertura, cierre, retiros |
| Tesorería | 2 | 8 | cuentas, ajustes, reconstrucción, conciliación |
| Compras + NC | 8 | 10 | borrador, confirmar, anular, pagos, aplicaciones |
| Órdenes de compra | 6 | 6 | alta, recurrentes, anular, calendario |
| Proveedores + CC proveedor | 6 | 4 | ABM, saldo, ajustes |
| Pagos y gastos | 7 | 13 | pagos a proveedor, gastos admin, reasignaciones |
| Clientes + CC + cobros | 8 | 9 | ABM, pagos, reliquidación, ajustes, aplicaciones |
| Personal + horas + pagos | 5 | 9 | ABM, libro de horas, carga semanal, pagos, anulación |
| Reportes | 41 | 0 | la mitad son `/export` |
| Auditoría | 2 | 0 | |
| Fiscal / ARCA | 1 | 8 | certificados, numeración, CAE, facturaciones |
| Mercado Pago | 12 | 16 | OAuth, locales/cajas, cobros POS, conciliaciones |
| Organización / dominios / vitrinas | 10 | 23 | tenants (Root), empresas, PV, sucursales |
| Usuarios / parámetros / dispositivos | 7 | 8 | |
| Faltantes / etiquetas | 2 | 3 | |
| Auth / público / POS sync / salud | 10 | 6 | fuera de MCP |

### Conector MCP hoy: 11 herramientas

- Lectura (8): `quien_soy`, `articulo_info`, `ventas_resumen`, `ventas_agrupadas`,
  `ventas_por_articulo`, `contexto_de_compras`, `buscar_proveedor`, `buscar_articulos`.
- Escritura (3): `crear_borrador_de_compra` (borrador nativo, `Estado=Borrador`,
  `Origen=Asistente`, se confirma en `/compras/{id}`), `asociar_codigo_de_barras` y
  `asociar_codigo_de_proveedor` (directas e idempotentes).
- Cobertura aproximada: 3 de 21 módulos, y solo parcial.

Infraestructura reutilizable: OAuth OpenIddict con almacén persistente, revalidación de sesión
y RLS por request, `PermisoDelConector` sobre las mismas `Politicas` de la API,
`ResultadoDeHerramienta.EjecutarAsync`, convenciones de argumentos camelCase, `PeriodoDeConsulta`,
constantes con test de paridad y `ConectorMcpConjuntoDeHerramientasTests`.

## Modelo de escrituras

Cada operación cae en una de cuatro clases:

| Clase | Qué es | Criterio |
|---|---|---|
| **R** | lectura | todo GET de back office, sin exports de archivo |
| **D** | escritura directa | reversible, idempotente, no mueve dinero, stock, precios vigentes ni fiscal |
| **B** | borrador o propuesta, se confirma en la web | mueve dinero, stock, precios, cuentas corrientes, permisos, o es una baja |
| **X** | fuera de MCP | requiere presencia física, es fiscal irreversible por sí misma, es de dispositivo o anónima, o es de plataforma |

### Dos formas de borrador

1. **Borrador nativo**: la entidad ya tiene un estado previo a la confirmación. Hoy existe en
   compras. Candidatos a verificar en E0: OC, conteos de stock, la precarga de la carga
   semanal de horas (nace sin acreditar) y las propuestas de conciliación de MP.
2. **Propuesta genérica** (nueva): tabla `propuestas_asistente` por tenant, con tipo de
   operación, payload JSON validado, resumen legible, estado
   (`pendiente | confirmada | descartada | vencida`), autor, fechas y `id` de la entidad
   resultante. La web suma una bandeja "Pendientes del asistente". Confirmar re-ejecuta la
   operación con el mismo `Servicio*` que usa la web, bajo la sesión y la política de quien
   confirma.

Reglas de la propuesta:

- MCP nunca confirma: no existe ninguna herramienta `confirmar_*`.
- Confirmar vuelve a validar todo; nada se da por bueno desde la creación. Si cambió el estado
  que la propuesta suponía (precio base, saldo, versión de la fila), la propuesta queda
  `vencida` y no se ejecuta.
- La auditoría registra el origen asistente y la persona que confirmó.
- La propuesta vence sola a los N días (parámetro).

## Etapas

Cada etapa es un programa ODD propio con su feature doc, PRs encadenados y judgment-day.

### E0 — Fundaciones

- Tabla `propuestas_asistente` con su entrada en `docs/10`, RLS, backstops y tests.
- Servicio de propuestas: crear, listar, confirmar, descartar y vencer, con un registro de
  ejecutores por tipo de operación.
- Bandeja web con link directo por propuesta (lo que devuelve la herramienta).
- Herramientas: `mis_propuestas` (R) y `descartar_propuesta` (D, solo las propias).
- Test de cobertura: enumera los endpoints de la API por reflexión y exige que cada uno esté
  mapeado a una herramienta o a la lista X con su motivo.
- Test de paridad de política: cada herramienta declara la política del endpoint que cubre.
- Convención de paginación (`pagina` y `limite` con tope constante) y traducción de errores
  transitorios en el runner, en lugar de hacerlo a mano en cada herramienta.
- Presupuesto de herramientas: tope de unas 60, agrupando por dominio con argumentos
  `accion` o `tipo` cuando el esquema lo permita.
- Verificar los borradores nativos candidatos.

### E1 — Lecturas de catálogo, stock y terceros (R)

`buscar_articulos` general (hoy solo resuelve facturas), `listas_de_precio`,
`ofertas_y_combos_vigentes`, `familia_info`, `stock_de_articulo` y `movimientos_de_stock`,
`proveedor_info` (ficha, saldo, códigos), `buscar_clientes` y `cliente_info` (ficha y cuenta
corriente), `catalogos` (marcas, categorías, áreas y grupos).

### E2 — Lecturas de operación (R)

`turnos_de_caja` y `turno_info` (detalle, Z, retiros), `compras` y `compra_info` (pendientes de
pago, borradores), `ordenes_de_compra` y `calendario_de_pedidos`, `pagos_y_gastos`,
`libro_de_tesoreria` y `cuentas_de_tesoreria`, `personal_y_horas`, `faltantes`,
`estado_de_mercado_pago`, `auditoria`, y `reporte` multiplexado (un argumento `tipo` sobre los
~20 reportes, sin exports).

### E3 — Escrituras directas de bajo riesgo (D)

Alta y edición de catálogos genéricos, proveedores y clientes. Alta de artículo y edición de
campos que no son precio. Disponibilidad online y a la venta, mínimos de stock, faltante
repuesto y marca de "sin pedido" en el calendario. Ninguna baja: las bajas van a B.

### E4 — Compras completas (B)

Editar un borrador de compra, OC en borrador, vincular una OC a una compra, NC de compra en
borrador, y propuestas de pago a proveedor, de gasto y de aplicación de NC a facturas.

### E5 — Precios y comercial (B)

Cambio de precio puntual y masivo (por proveedor, familia o %), preferentemente como precio
programado. ABM de ofertas, combos y familias.

### E6 — Stock (B)

Ajustes, transferencias, conteos y decomiso.

### E7 — Clientes y personal (B)

Ajustes y aplicaciones de recibos en cuenta corriente, carga semanal de horas (precarga sin
acreditar) y pagos de personal.

### E8 — Correcciones de ventas y caja (B)

Cambio de medio de un ticket, edición o baja de retiros, cambio de origen de un pago,
anulación de venta, facturación de pendientes y facturación de remitos. Al confirmarse en la
web se pide el CAE.

### E9 — Organización, usuarios y configuración (B)

PV, sucursales, usuarios (alta y rol), parámetros y vitrina.

## Exclusiones (X)

| Operación | Motivo |
|---|---|
| Checkout de venta, apertura y cierre de turno | presencia física y arqueo de efectivo |
| Emisión directa de CAE | fiscal irreversible; solo se ejecuta al confirmar una propuesta de E8 |
| Certificados ARCA, conexión OAuth de MP | secretos y consentimiento de terceros |
| Reconstrucción de tesorería, confirmar conciliaciones | irreversibles; MCP puede leer y proponer, no ejecutar |
| Dispositivos, contraseñas, desbloqueo | seguridad |
| Tenants, dominios, aprovisionamiento | Root nunca obtiene token |
| POS sync, reservas de numeración, faltantes POS, cobros MP del POS | de dispositivo |
| Webhook y callback de MP, `/api/publico`, auth, salud | anónimos o de sesión |
| Exports de archivos | MCP devuelve datos, no descargas |
| Presupuestos y remitos de venta | en pausa; se suman si se reactivan |

## Decisiones

- 2026-12-21, dueño: todo lo B que no tenga borrador nativo va por la tabla genérica
  `propuestas_asistente`. Donde la entidad ya tenga un borrador nativo (hoy, compras), se usa
  ese. Se descartó agregar un estado borrador a cada entidad: obligaba a muchas migraciones y a
  que cada pantalla entendiera ese estado.
