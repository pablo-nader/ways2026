> Parte de [10 — Modelo de datos](../10-modelo-de-datos.md) · 3. Artículos, listas de precio y ofertas

### Artículos compuestos

Un artículo compuesto tiene una receta: venderlo descuenta stock de sus componentes, no del artículo. Ejemplo: un
sándwich = 1 pan + 0,100 kg de jamón + 0,100 kg de queso, más el concepto de costo "film". Es compuesto el artículo que
tiene filas en `articulos_componentes`; `articulos` no suma columnas.

> **Estado:** implementados el esquema, las reglas, el costo calculado, las guardas, los endpoints de la receta y el
> consumo en ventas y remitos, y la pestaña Composición del editor de artículos.

```sql
articulos_componentes (       -- [catálogo] hijo de articulos, sin auditoría ni baja lógica (PK propia)
    id_articulo_componente, id_tenant,
    id_articulo   integer NOT NULL,          -- el compuesto
    id_componente integer NULL,              -- artículo que se descuenta
    concepto      varchar(150) NULL,         -- costo sin stock
    costo_unitario numeric(14,2) NULL,       -- solo del concepto, local a la receta
    cantidad      numeric(12,3) NOT NULL
);
CHECK (num_nonnulls(id_componente, concepto) = 1);       -- ck_articulos_componentes_alcance_exclusivo
CHECK ((costo_unitario IS NOT NULL) = (concepto IS NOT NULL));  -- ck_articulos_componentes_costo_de_concepto
CHECK (cantidad > 0);                                    -- ck_articulos_componentes_cantidad_positiva
CHECK (costo_unitario IS NULL OR costo_unitario >= 0);   -- ck_articulos_componentes_costo_no_negativo
CHECK (id_componente IS NULL OR id_componente <> id_articulo);  -- ck_articulos_componentes_no_si_mismo
CHECK (concepto IS NULL OR (concepto = btrim(concepto) AND concepto <> ''));  -- ck_articulos_componentes_concepto_valido
UNIQUE (id_articulo, id_componente) WHERE id_componente IS NOT NULL;  -- ux_articulos_componentes_componente
-- FK (id_articulo, id_tenant) y (id_componente, id_tenant) -> articulos (Restrict)

items_comprobante_venta_consumos (   -- lo que consumió cada línea vendida de un compuesto
    id_consumo, id_tenant,
    id_item_comprobante_venta integer NOT NULL,  -- FK (id_item, id_tenant) -> items_comprobante_venta
    id_articulo integer NOT NULL,                -- el componente
    id_lote     integer NULL,                    -- FK (id_lote, id_articulo, id_tenant) -> lotes
    cantidad    numeric(12,3) NOT NULL           -- total de la línea
);
CHECK (cantidad >= 0);
UNIQUE (id_item_comprobante_venta, id_articulo); -- ux_items_comprobante_venta_consumos_articulo

items_remito_consumos (              -- lo que consumió cada línea de remito de un compuesto
    id_consumo, id_tenant,
    id_item_remito integer NOT NULL,             -- FK (id_item, id_tenant) -> items_remito
    id_articulo integer NOT NULL,                -- el componente
    id_lote     integer NULL,                    -- FK (id_lote, id_articulo, id_tenant) -> lotes
    cantidad    numeric(12,3) NOT NULL           -- total de la línea
);
CHECK (cantidad >= 0);
UNIQUE (id_item_remito, id_articulo);            -- ux_items_remito_consumos_articulo
```

El remito guarda su propia foto porque es él quien mueve el stock: la factura de remitos (`TXR`) no tiene líneas
propias ni vuelve a moverlo, y no admite devolución. La FK a `items_remito` suma `ak_items_remito_id_item_id_tenant`.

Reglas que el esquema no expresa y que viven en `ReglaDeComposicion`:

- La receta tiene al menos un artículo componente; un artículo figura una vez.
- Sin anidar, en ninguna de las dos direcciones: un compuesto no es componente, y un artículo que ya es componente no
  pasa a ser compuesto. El esquema lo admite a propósito, para habilitarlo más adelante.
- El componente es un producto con stock, no se vende por importe, y su cantidad sigue su unidad de venta (entera para
  `Unidad`, hasta 3 decimales para `Peso`). Un compuesto que se vende por peso solo lleva componentes por peso
  (`400 componente_no_es_por_peso`); la regla vale al guardar la receta y al editar la unidad de venta del compuesto.
- El compuesto no se vende por importe ni controla lotes, y no integra una familia (`409 articulo_compuesto_en_familia`).

**Costo.** El costo del compuesto es la suma de cantidad por costo unitario de sus renglones, a 2 decimales, y se persiste
en `articulos.costo_nominal`, que es de donde ya leen todos. Si algún componente no tiene costo queda `NULL`. El
compuesto tiene `costo_lista` `NULL`, sin descuento ni impuesto interno, y no admite costo cargado
(`409 costo_de_compuesto_calculado`). Un costo que no entra en `numeric(14,2)` se rechaza al guardar la receta
(`400 costo_de_compuesto_fuera_de_rango`); si lo provoca el cambio de un componente, el compuesto queda sin costo y
la otra escritura sigue. Lo recalcula `RecalculadorDeCostoDeCompuestos` dentro de la transacción de cada
escritor del costo de un componente (edición de artículos, agrupación en familias, confirmación y edición de compras);
`EscritoresDeCostoDeCompuestosEstructuralesTests` exige que un escritor nuevo lo llame.

**Locks.** El recalculador bloquea las filas de los compuestos (`FOR NO KEY UPDATE`, ascendentes) y lee los costos en un
statement posterior. La escritura de una receta (`ServicioDeComposicion`) toma, en este orden, el lock de recetas del
tenant (advisory, clave `"COMP" << 32 | id_tenant`), las filas de los componentes (`FOR SHARE`, ascendentes) y la del
compuesto (`FOR UPDATE`), y valida leyendo después. Quien consume o rechaza un compuesto lee la receta en un statement
posterior a tener la fila del artículo (`FOR KEY SHARE`, explícito o por la FK del item insertado).

**Endpoints** (`/api/articulos/{id}/composicion`): `GET` (receta, costos solo para quien los ve, stock y "alcanza para"
de la sucursal de `idPuntoVenta`), `PUT` (reemplaza la receta; una lista ausente vale como
vacía y con las dos vacías la quita; un cuerpo sin ninguna de las dos responde `400 solicitud_invalida`) y
`GET /candidatos` (búsqueda de componentes). El alta usa `GET /api/articulos/composicion/candidatos?unidadVenta=`, con el
mismo filtrado y la misma autorización, porque el artículo todavía no tiene id. Volverse compuesto borra mínimo y reposición del artículo. Dejar de serlo
deja el último costo calculado como costo de lista, por unidad y con IVA.

**Consumo.** La venta (en línea, sincronizada desde la caja o de un presupuesto) y la emisión del remito descuentan los
componentes según la receta vigente, sumados por artículo y lote, y guardan lo consumido por línea. Cada componente que
controla lote sale de un lote FEFO por documento. La anulación revierte los movimientos; la devolución repone
proporcionalmente a partir de lo consumido por el item de origen, nunca de la receta vigente.

**En la grilla de artículos.** La columna Stock de un compuesto muestra "~N": la misma regla de "alcanza para" de la
ficha (`ReglaDeComposicion.AlcanzaPara`), aplicada en cada sucursal con el stock de esa sucursal y sumada sobre todas,
que es el alcance de la columna (`ConsultasDeComposicion.AlcanzaPorSucursalAsync`). Una sucursal a la que le falta un
componente, o que lo tiene en negativo, aporta cero. El orden y el filtro de stock, y la exportación a Excel, usan ese número. Con receta solo de
conceptos no hay número ("—") y queda fuera de los filtros de stock.

**En existencias, conteo y conector MCP.** La fila de existencias de un compuesto muestra "~N" de la sucursal del
reporte, sin mínimo, reposición ni sugerido; en el Excel su cantidad es el texto "~N" (vacía con receta solo de conceptos).
Existencias lista también los compuestos sin fila de `stock` en la sucursal (cantidad 0, sin crear la fila), siempre que
estén vivos y disponibles en la empresa de la sucursal (`disponible_para_todas` o `articulos_empresas`); los inactivos
figuran, como los demás artículos. Un compuesto con fila figura como cualquier fila de stock. Reposición, rotación y
valoración no cambian. La búsqueda del conteo de inventario
(`GET /articulos?soloContables=true&idPuntoVenta=`) solo trae los compuestos con saldo en la sucursal (el de `stock`, el mismo que exige el conteo); el alta de
existencias usa la misma búsqueda sin punto de venta, que deja afuera todos los compuestos.
`articulo_info` muestra, en lugar de la tabla de stock, cuántos se arman en cada sucursal viva del alcance.

**Sin stock propio.** Un compuesto no entra en compras, órdenes de compra, ajustes, decomisos, transferencias, conteos,
mínimos ni lotes (`409 articulo_compuesto_sin_stock`). Las órdenes de compra lo rechazan antes de numerar, para no
consumir números de la serie, y vuelven a mirarlo con las filas de los artículos tomadas. La anulación y la devolución
de un documento anterior a la receta sí se permiten y reponen el propio artículo; para limpiarlo se admite un conteo en cero,
solo cuando hay un saldo distinto de cero que vaciar.

**Componente en uso.** Mientras figure en una receta, un artículo no se da de baja, no cambia su unidad de venta ni deja
de ser producto (`409 articulo_en_uso`); desactivarlo sí. La baja de un compuesto borra su receta.
