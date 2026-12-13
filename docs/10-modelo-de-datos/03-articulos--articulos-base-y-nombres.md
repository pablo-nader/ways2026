> Parte de [10 — Modelo de datos](../10-modelo-de-datos.md) · 3. Artículos, listas de precio y ofertas

### Artículos base, presentaciones y nombre automático

```sql
productos      (id_producto,      id_empresa NULL, nombre, activo)                        -- [catálogo]
variantes      (id_variante,      id_empresa NULL, nombre, activo)                        -- [catálogo]
presentaciones (id_presentacion,  id_empresa NULL, nombre, abreviatura varchar(20) NULL, activo) -- [catálogo]
unidades_medida(id_unidad_medida, id_empresa NULL, nombre, abreviatura varchar(20) NOT NULL, activo) -- [catálogo]
-- Las cuatro: ux_<tabla>_nombre_compartido / _empresa (23505 -> 409 nombre_duplicado), ak_<tabla>_<pk>_id_tenant.

articulos_base (              -- [tenant-wide: id_tenant, SIN id_empresa]
    id_articulo_base,
    id_producto NULL, id_marca NULL, id_variante NULL    -- FKs compuestas con id_tenant, RESTRICT
    -- CHECK ck_articulos_base_al_menos_uno: al menos uno de los tres
);
-- ux_articulos_base_combinacion UNIQUE NULLS NOT DISTINCT (id_tenant, id_producto, id_marca, id_variante)
--   WHERE deleted_at IS NULL (23505 -> 409 articulo_base_duplicado). Requiere Postgres 15+.

-- articulos gana (ninguna es un campo compartido de la familia):
--   id_articulo_base, id_producto, id_variante, id_presentacion, id_unidad_medida  integer NULL
--     FKs compuestas con id_tenant, RESTRICT; índice parcial ix_articulos_<x> WHERE id_<x> IS NOT NULL
--   tamano numeric(12,3) NULL                  -- CHECK ck_articulos_tamano: tamano > 0
--   nombre_personalizado boolean NOT NULL DEFAULT true
```

RLS estándar (`HabilitarRlsDeTenant`) en las cinco tablas nuevas. Sin backfill: el default de
`nombre_personalizado` deja a todo artículo existente con su nombre.

- **La base es la fuente de verdad** de producto, marca y variante. El artículo con base guarda una
  copia que solo escribe el servidor, así los lectores existentes de `articulos.id_marca` no cambian.
  Sacar un artículo de su base deja `id_articulo_base` en NULL y conserva las copias y el nombre.
- **Nombre automático** (`nombre_personalizado = false`): producto, marca, variante, abreviatura de
  la presentación y tamaño + abreviatura de la unidad, omitiendo lo vacío (`NombreDeArticulo`). La
  unidad `un` se escribe `x12`; el decimal va con coma. Vacío o de más de 150 caracteres se rechaza.
- **Propagación**: editar una base, o renombrar un producto, marca o variante, o cambiar la
  abreviatura de una presentación o unidad, recompone en la misma transacción los nombres automáticos
  afectados. Un nombre personalizado no cambia nunca.
- **Concurrencia**: `LockDeNombresDeArticulos`, un advisory lock por tenant que es la primera
  sentencia de la transacción: compartido en las altas y ediciones de artículos, exclusivo en las
  ediciones de bases y de esos catálogos. Va antes que el lock de membresía de familias.
- **Bajas**: estrictas, como el resto de los catálogos. Una fila referenciante dada de baja también
  bloquea (`<catalogo>_en_uso`, `articulo_base_en_uso`).
