# Conector MCP E1 — Lecturas de catálogo, stock y terceros

Plan general: `odd/tasks/conector-mcp-cobertura-total.md`. Etapa previa: E0 (#753).

## Objetivo

Que el asistente pueda consultar artículos, precios, ofertas, stock, proveedores, clientes,
catálogos y organización con los mismos permisos que la web. Todo es lectura: no hay
propuestas, migraciones ni pantallas nuevas.

## Reglas

- Las herramientas llaman a los `Servicio*` de Application, nunca al DbContext: el ocultamiento
  de costos vive en los servicios (`PuedeVerCostos`).
- Política: la del endpoint que cubre. Una herramienta con secciones de distinta política entra
  con la más abierta y controla cada sección. Pedir una sección sin permiso responde un error que
  la nombra, sin datos.
- Más estricto que la web, a propósito: el saldo y la cuenta corriente de un proveedor exigen
  Supervisor o Admin, porque muestran importes de compra y Vendedor no ve costos. Lo mismo el
  margen de los grupos y las comisiones y retenciones de los medios de pago.
- Todo resultado tiene tope constante y avisa cuando recorta. Los topes se nombran en la
  descripción y el test de paridad los ata a la constante.
- Ninguna llama a Mercado Pago ni escribe.

## Herramientas

| Herramienta | Rol | Cubre |
|---|---|---|
| `listar_articulos` | todos | `/articulos/`, `/articulos/grilla` |
| `detalle_de_articulo` (`secciones`) | todos; `sugerencia_de_precio` Supervisor y Admin | ficha, códigos de barra y de proveedor, composición, precios, historial, sugerencia |
| `catalogos` (`tipo`) | todos; `articulos_base` Admin | catálogos genéricos, fiscales, listas de precio, artículos base |
| `ofertas_y_combos` | todos | ofertas, combos |
| `familias` | Admin | familias y su detalle |
| `stock_de_articulo` | todos | stock por punto de venta, lotes |
| `movimientos_de_stock` | Supervisor y Admin | sin endpoint: consulta nueva en Application |
| `proveedor_info` (`secciones`) | ficha, NC y pagos disponibles: Admin; saldo y cuenta: Supervisor y Admin | proveedor |
| `buscar_clientes` | todos | listado de clientes |
| `cliente_info` (`secciones`) | todos; `reliquidacion` Supervisor y Admin | ficha, cuenta corriente, ventas pendientes, recibos |
| `organizacion` (`seccion`) | puntos de venta, sucursales y parámetros: todos; empresas, vitrina, usuarios y roles: Admin | organización |

Reclasificaciones del catálogo de cobertura:

- A E2: `/faltantes/` y todo lo de Mercado Pago. El diagnóstico y las terminales llaman a
  Mercado Pago y pueden renovar el token, así que no son lecturas puras.
- Excluidos: los selectores de pantalla `composicion/candidatos` (los dos), `combos/{id}/cargable`
  y `proveedores/opciones`. La información sale de otras herramientas.
- `/api/articulos/` pasa de `buscar_articulos` a `listar_articulos`, que sí usa ese servicio.

## Tareas

Estrategia de entrega: `single-pr` (preferencia del dueño: un PR por etapa).

- [ ] T1 Artículos, precios, ofertas, combos, familias, catálogos y stock, con tests. Ruta: delegada (más de 2 archivos no triviales).
- [ ] T2 Proveedores, clientes y organización, con tests. Ruta: delegada.
- [ ] T3 Instrucciones del servidor, catálogo de cobertura, conjunto de herramientas, paridad y `docs/07`. Ruta: delegada, mismo escritor.
- [ ] T4 Suite de integración, judgment-day, PR y deploy.

## Criterios de aceptación

- Ningún endpoint queda `Pendiente("E1")`.
- Cada herramienta tiene un test por rol: qué ve y qué se le niega.
- Vendedor no recibe costo, margen ni importes de compra en ninguna herramienta.
- Un id de otro tenant responde igual que uno inexistente.

## Evidencia
