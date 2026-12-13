> Parte de [10 — Modelo de datos](../10-modelo-de-datos.md) · 3. Artículos, listas de precio y ofertas

### Artículos compuestos

Un artículo compuesto tiene una receta: venderlo descuenta stock de sus componentes, no del artículo. Ejemplo: un
sándwich = 1 pan + 0,100 kg de jamón + 0,100 kg de queso, más el concepto de costo "film". Es compuesto el artículo que
tiene filas en `articulos_componentes`; `articulos` no suma columnas.

> **Estado:** implementados el esquema, las reglas de dominio, el costo calculado y las guardas. Todavía ningún endpoint
> escribe una receta, y ni la venta ni el remito consumen componentes.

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

El remito guarda su propia foto porque es él quien mueve el stock: facturarlo crea las líneas de venta sin volver a
moverlo. La FK a `items_remito` suma `ak_items_remito_id_item_id_tenant`.

Reglas que el esquema no expresa y que viven en `ReglaDeComposicion`:

- La receta tiene al menos un artículo componente; un artículo figura una vez.
- Sin anidar, en ninguna de las dos direcciones: un compuesto no es componente, y un artículo que ya es componente no
  pasa a ser compuesto. El esquema lo admite a propósito, para habilitarlo más adelante.
- El componente es un producto con stock, no se vende por importe, y su cantidad sigue su unidad de venta (entera para
  `Unidad`, hasta 3 decimales para `Peso`).
- El compuesto no se vende por importe ni controla lotes, y no integra una familia (`409 articulo_compuesto_en_familia`).

**Costo.** El costo del compuesto es la suma de cantidad por costo unitario de sus renglones, a 2 decimales, y se persiste
en `articulos.costo_nominal`, que es de donde ya leen todos. Si algún componente no tiene costo queda `NULL`. El
compuesto tiene `costo_lista` `NULL`, sin descuento ni impuesto interno, y no admite costo cargado
(`409 costo_de_compuesto_calculado`). Lo recalcula `RecalculadorDeCostoDeCompuestos` dentro de la transacción de cada
escritor del costo de un componente (edición de artículos, agrupación en familias, confirmación y edición de compras);
`EscritoresDeCostoDeCompuestosEstructuralesTests` exige que un escritor nuevo lo llame.

**Locks.** El recalculador bloquea las filas de los compuestos (`FOR NO KEY UPDATE`, ascendentes) y lee los costos en un
statement posterior. La escritura de una receta tiene que bloquear primero las filas de los componentes (`FOR SHARE`,
ascendentes) y después la del compuesto (`FOR UPDATE`, que espera a los documentos de stock en curso).

**Sin stock propio.** Un compuesto no entra en compras, órdenes de compra, ajustes, decomisos, transferencias, conteos,
mínimos ni lotes (`409 articulo_compuesto_sin_stock`). La anulación de un documento anterior a la receta sí se permite.

**Componente en uso.** Mientras figure en una receta, un artículo no se da de baja, no cambia su unidad de venta ni deja
de ser producto (`409 articulo_en_uso`); desactivarlo sí. La baja de un compuesto borra su receta.
