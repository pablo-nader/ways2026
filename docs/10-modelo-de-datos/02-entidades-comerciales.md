> Parte de [10 — Modelo de datos](../10-modelo-de-datos.md) · 2. Entidades comerciales

## 2. Entidades comerciales

**Decisión: `clientes` y `proveedores` son tablas separadas.** El patrón unificado
(*party model*) ahorra dos campos fiscales repetidos a cambio de un join extra en cada
consulta del POS y de volver al pecado original del legacy: `usuarios` conteniendo
cosas distintas discriminadas por un número mágico. Comparten *convenciones*
(identificación fiscal, condición fiscal, auditoría), no tabla.

```sql
clientes (                    -- [catálogo]
    id_cliente,
    numero              integer,             -- el "número de cliente" visible (4 dígitos hoy)
    nombre, apellido,
    razon_social        citext NULL,         -- si es empresa
    tipo_documento      tipo_documento,      -- enum: dni | cuit | cuil | pasaporte | otro
    numero_documento    citext NULL,
    id_condicion_fiscal integer NOT NULL,    -- default: Consumidor Final
    nacimiento date NULL, domicilio, telefono, celular, email, observaciones,
    id_lista_precio     integer NOT NULL,    -- qué lista le rige (default: la general)
    limite_credito      numeric(14,2) NOT NULL DEFAULT 0,
    credito_ilimitado   boolean NOT NULL DEFAULT false,
    saldo               numeric(14,2) NOT NULL DEFAULT 0,  -- cache; el libro es
                                             -- movimientos_cuenta_corriente
    activo
);
-- El Consumidor Final es una fila por tenant (numero = 1), seed automático.

proveedores (                 -- [catálogo]
    id_proveedor,
    razon_social citext, nombre_fantasia citext NULL,
    cuit varchar(13) NULL,                  -- se guarda como se cargó; la búsqueda (?cuit=) compara solo dígitos
    id_condicion_fiscal integer NOT NULL,
    domicilio, telefono, email,
    vendedor, celular_vendedor, supervisor, celular_supervisor,   -- los contactos del legacy
    margen numeric(5,2) NULL,               -- margen sugerido de la línea
    observaciones, activo,
    percibe_iibb        boolean NOT NULL DEFAULT false,  -- sus facturas suelen traer percepción
    percibe_iva         boolean NOT NULL DEFAULT false,
    precios_incluyen_iva boolean NOT NULL DEFAULT false, -- sus precios ya traen el IVA
    se_pide_cualquier_dia boolean NOT NULL DEFAULT true, -- true: se le pide cualquier día y no tiene filas en
                                             -- proveedores_dias_pedido; false: solo los días cargados
    demora_entrega_dias smallint NOT NULL DEFAULT 1,     -- CHECK ck_proveedores_demora_entrega: 0, 1, 2, 3, 5 o 7;
                                             -- solo la usa el que se pide cualquier día
    se_compra_personalmente boolean NOT NULL DEFAULT false, -- true: no entrega, se va a comprar y llega el mismo día
    saldo numeric(14,2) NOT NULL DEFAULT 0  -- cache; el libro es
                                             -- movimientos_cuenta_corriente_proveedor (§8, Etapa 15)
);

proveedores_dias_pedido (     -- [catálogo] hijo de proveedores: pedidos y entregas
    id_proveedor_dia_pedido, id_tenant, id_proveedor,   -- FK (id_proveedor, id_tenant) -> proveedores (Restrict)
    dia_pedido   smallint NOT NULL,          -- ISO: 1 = lunes … 7 = domingo; CHECK 1..7
    dia_entrega  smallint NOT NULL,          -- ISO, cualquier día: la entrega es la próxima ocurrencia de ese día
                                             -- después del pedido, y el mismo día significa entrega el mismo día
    created_at, updated_at, deleted_at       -- EntidadBase
);
-- UNIQUE (id_proveedor, id_tenant, dia_pedido, dia_entrega) WHERE deleted_at IS NULL;
--   ux_proveedores_dias_pedido_proveedor_dia_entrega: un día de pedido admite varias entregas distintas
-- CHECK (dia_pedido BETWEEN 1 AND 7)  -- ck_proveedores_dias_pedido_dia_pedido; ídem dia_entrega (..._dia_entrega)
-- RLS por id_tenant con FORCE, como el resto de las tablas de tenant.

proveedores_dias_sin_pedido ( -- [catálogo] hijo de proveedores: día de pedido marcado "sin pedido"
    id_proveedor_dia_sin_pedido, id_tenant, id_proveedor, -- FK (id_proveedor, id_tenant) -> proveedores (Restrict)
    id_punto_venta integer NOT NULL,         -- FK (id_punto_venta, id_tenant) -> puntos_venta (Restrict): la marca es del PV
    fecha      date NOT NULL,                -- el día del pedido (no el de la entrega); una marca cubre todas las
                                             -- entregas del proveedor ese día en ese punto de venta
    id_usuario integer NOT NULL,             -- FK -> usuarios (Restrict): quien la marcó; cuándo es created_at
    created_at, updated_at, deleted_at       -- EntidadBase; desmarcar es baja lógica, marcar de nuevo inserta otra fila
);
-- UNIQUE (id_proveedor, id_tenant, id_punto_venta, fecha) WHERE deleted_at IS NULL;
--   ux_proveedores_dias_sin_pedido_proveedor_punto_venta_fecha (23505 -> 409 sin_pedido_repetido)
-- Marcar en un punto de venta no oculta el pedido pendiente en otro. Una orden de compra del proveedor ese día gana: la marca solo cuenta mientras ninguna de sus entregas tiene orden.
-- La baja lógica del proveedor da de baja sus marcas. RLS por id_tenant con FORCE.

personal (                    -- [catálogo]
    id_personal,
    nombre citext, documento citext NULL, telefono citext NULL, observaciones,
    valor_hora          numeric(14,2) NOT NULL DEFAULT 0,  -- CHECK >= 0; valor por defecto de la
                                             -- próxima carga de horas, no el de cargas ya hechas
    horario_habitual    numeric(4,2)[] NULL,  -- 7 horas lunes→domingo (ISO), cada una en [0, 24];
                                             -- 0 = franco; NULL = sin horario. CHECK
                                             -- ck_personal_horario_habitual. Solo precarga la carga
    saldo               numeric(14,2) NOT NULL DEFAULT 0,  -- cache; positivo: la empresa le debe al
                                             -- empleado. El libro es movimientos_personal (§8c)
    id_usuario          integer NULL,        -- FK simple a usuarios; único entre filas vivas
    id_cliente          integer NULL         -- FK compuesta (id_cliente, id_tenant) a clientes;
                                             -- único entre filas vivas; nunca el Consumidor Final
);
-- Los dos vínculos son opcionales e independientes. El nombre evita "empleado" porque
-- `id_empleado` ya significa el usuario que opera. Unicidad: `ux_personal_usuario` y
-- `ux_personal_cliente`, parciales `WHERE deleted_at IS NULL`.
```

**Pedidos y entregas de un proveedor.** `ReglaDePedidos` (dominio puro) valida el conjunto: con `se_pide_cualquier_dia`
no hay filas y la demora es una de 0, 1, 2, 3, 5 o 7 (`demora_entrega_invalida`, `dias_pedido_no_corresponden`); sin él
hay al menos una fila, ningún par (`dia_pedido`, `dia_entrega`) repetido (un `dia_pedido` admite varias entregas) y todos los días entre 1 y 7 (`dias_pedido_requeridos`,
`dia_pedido_repetido`, `dia_invalido`). Con `se_compra_personalmente` no hay entrega aparte: cada fila tiene `dia_entrega = dia_pedido`
y, con cualquier día, la demora es 0 (omitida = 0); otra cosa se rechaza con `entrega_en_compra_personal` y nunca se reescribe. La edición reemplaza el conjunto en una transacción bajo el `FOR UPDATE` del
proveedor: da de baja los pares que ya no están y agrega los nuevos; los que siguen conservan su fila. Un
proveedor coincide con el día D (filtro `diaPedido` del listado) si se le pide cualquier día o tiene una fila viva con
`dia_pedido = D`; `hoy` es el día ISO en la zona horaria de la empresa. La baja del proveedor no se bloquea por sus días:
los da de baja con él.

---
