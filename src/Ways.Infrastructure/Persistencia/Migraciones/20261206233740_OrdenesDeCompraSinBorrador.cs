using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <summary>
    /// Ciclo de vida de la orden de compra sin borrador: estados pendiente/parcial/recibida/anulada, la orden nace numerada y
    /// desaparecen el envío y el cierre manual (columnas fecha_envio, fecha_cierre e id_empleado_cierre).
    ///
    /// Mapeo, determinista y sin depender de datos de producción: borrador → pendiente numerado (en orden de creación, por
    /// punto de venta, desde el contador de la serie 'OC'; un borrador dado de baja lógica pasa a anulada sin número);
    /// enviada → pendiente; recibida_parcial → parcial; cerrada → lo que proyectaría el libro de recepción: pendiente si
    /// ninguna compra confirmada ligada recibió mercadería (cierre manual sin recepción, solo un borrador ligado o sin
    /// líneas), recibida si las compras confirmadas ligadas cubren todo lo pedido, parcial si recibieron algo y no cubren.
    /// Un parcial sin recepción sería un estado muerto (no se edita, no se liga y no se anula). Una orden con 2 o más
    /// compras ligadas se resuelve con la misma regla y conserva todas sus ligaduras: "una sola recepción" rige hacia
    /// adelante.
    /// </summary>
    public partial class OrdenesDeCompraSinBorrador : Migration
    {
        /// <summary>El estado pasa a texto para poder reescribirlo; solo DDL, sin datos de tenant.</summary>
        public const string EstadoComoTexto = @"
ALTER TABLE ordenes_compra ALTER COLUMN estado TYPE text USING estado::text;
DROP TYPE estado_orden_compra;
";

        /// <summary>Mapeo de estados y numeración de borradores (datos de tenant). Se prueba bajo <c>ways_app</c> en
        /// <c>OrdenesDeCompraSinBorradorMigracionTests</c>: sin la primera línea no toca ninguna fila.</summary>
        public const string MapeoDeEstadosYNumeracion = @"
-- ordenes_compra, numeraciones_comprobante y comprobantes_compra son tablas de tenant bajo FORCE ROW LEVEL SECURITY: sin
-- este GUC los UPDATE/INSERT tocan 0 filas y reportan éxito (rls-migration-backfills).
SET LOCAL app.acceso = 'plataforma';

UPDATE ordenes_compra SET estado = 'anulada' WHERE estado = 'borrador' AND deleted_at IS NOT NULL;

INSERT INTO numeraciones_comprobante (id_tenant, id_punto_venta, tipo_comprobante, proximo_numero)
SELECT DISTINCT id_tenant, id_punto_venta, 'OC', 1
FROM ordenes_compra
WHERE estado = 'borrador'
ON CONFLICT (id_punto_venta, tipo_comprobante) DO NOTHING;

DO $numeracion$
DECLARE
    numerados integer;
BEGIN
    WITH borradores AS (
        SELECT o.id_orden_compra,
               nc.proximo_numero
                   + ROW_NUMBER() OVER (PARTITION BY o.id_punto_venta ORDER BY o.fecha_emision, o.id_orden_compra) - 1 AS numero
        FROM ordenes_compra o
        JOIN numeraciones_comprobante nc
          ON nc.id_punto_venta = o.id_punto_venta AND nc.tipo_comprobante = 'OC'
        WHERE o.estado = 'borrador'
    )
    UPDATE ordenes_compra o
    SET numero = b.numero
    FROM borradores b
    WHERE o.id_orden_compra = b.id_orden_compra;
    GET DIAGNOSTICS numerados = ROW_COUNT;

    UPDATE numeraciones_comprobante nc
    SET proximo_numero = nc.proximo_numero + c.cantidad
    FROM (SELECT id_punto_venta, COUNT(*) AS cantidad
          FROM ordenes_compra WHERE estado = 'borrador' GROUP BY id_punto_venta) c
    WHERE nc.id_punto_venta = c.id_punto_venta AND nc.tipo_comprobante = 'OC';

    RAISE NOTICE 'ordenes_compra: % borradores recibieron número', numerados;
END
$numeracion$;

UPDATE ordenes_compra o
SET estado = CASE
    WHEN NOT EXISTS (
        SELECT 1
        FROM items_comprobante_compra ic
        JOIN comprobantes_compra c
          ON c.id_comprobante_compra = ic.id_comprobante_compra AND c.id_tenant = ic.id_tenant
        WHERE c.id_orden_compra = o.id_orden_compra AND c.id_tenant = o.id_tenant
          AND c.estado = 'confirmada'::estado_compra
          AND c.deleted_at IS NULL AND ic.deleted_at IS NULL AND ic.id_articulo IS NOT NULL
        GROUP BY ic.id_articulo
        HAVING SUM(ic.cantidad) > 0)
    THEN 'pendiente'
    WHEN NOT EXISTS (
        SELECT 1
        FROM (SELECT i.id_articulo, SUM(i.cantidad_pedida) AS pedida
              FROM items_orden_compra i
              WHERE i.id_orden_compra = o.id_orden_compra AND i.deleted_at IS NULL
              GROUP BY i.id_articulo) p
        WHERE p.pedida > COALESCE((
            SELECT SUM(ic.cantidad)
            FROM items_comprobante_compra ic
            JOIN comprobantes_compra c
              ON c.id_comprobante_compra = ic.id_comprobante_compra AND c.id_tenant = ic.id_tenant
            WHERE c.id_orden_compra = o.id_orden_compra AND c.id_tenant = o.id_tenant
              AND c.estado = 'confirmada'::estado_compra
              AND c.deleted_at IS NULL AND ic.deleted_at IS NULL
              AND ic.id_articulo = p.id_articulo), 0))
    THEN 'recibida' ELSE 'parcial' END
WHERE o.estado = 'cerrada';

UPDATE ordenes_compra SET estado = 'parcial' WHERE estado = 'recibida_parcial';
UPDATE ordenes_compra SET estado = 'pendiente' WHERE estado IN ('borrador', 'enviada');
";

        /// <summary>El tipo nuevo y la columna de vuelta al enum; solo DDL.</summary>
        public const string EnumNuevo = @"
CREATE TYPE estado_orden_compra AS ENUM ('pendiente', 'parcial', 'recibida', 'anulada');
ALTER TABLE ordenes_compra ALTER COLUMN estado TYPE estado_orden_compra USING estado::estado_orden_compra;
";

        private const string RestaurarEstadosAnteriores = @"
-- Tabla de tenant bajo FORCE ROW LEVEL SECURITY: ver el GUC de Up (rls-migration-backfills).
SET LOCAL app.acceso = 'plataforma';

ALTER TABLE ordenes_compra ALTER COLUMN estado TYPE text USING estado::text;
DROP TYPE estado_orden_compra;

UPDATE ordenes_compra SET estado = 'enviada' WHERE estado = 'pendiente';
UPDATE ordenes_compra SET estado = 'recibida_parcial' WHERE estado = 'parcial';
UPDATE ordenes_compra SET estado = 'cerrada', fecha_cierre = updated_at WHERE estado = 'recibida';
UPDATE ordenes_compra SET fecha_envio = fecha_emision WHERE numero IS NOT NULL;

CREATE TYPE estado_orden_compra AS ENUM ('borrador', 'enviada', 'recibida_parcial', 'cerrada', 'anulada');
ALTER TABLE ordenes_compra ALTER COLUMN estado TYPE estado_orden_compra USING estado::estado_orden_compra;
";

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "fk_ordenes_compra_empleado_cierre",
                table: "ordenes_compra");

            migrationBuilder.DropIndex(
                name: "ix_ordenes_compra_empleado_cierre",
                table: "ordenes_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_ordenes_compra_cierre",
                table: "ordenes_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_ordenes_compra_envio_completo",
                table: "ordenes_compra");

            migrationBuilder.Sql(EstadoComoTexto);
            migrationBuilder.Sql(MapeoDeEstadosYNumeracion);
            migrationBuilder.Sql(EnumNuevo);

            migrationBuilder.DropColumn(
                name: "fecha_cierre",
                table: "ordenes_compra");

            migrationBuilder.DropColumn(
                name: "fecha_envio",
                table: "ordenes_compra");

            migrationBuilder.DropColumn(
                name: "id_empleado_cierre",
                table: "ordenes_compra");

            migrationBuilder.AddCheckConstraint(
                name: "ck_ordenes_compra_numero_asignado",
                table: "ordenes_compra",
                sql: "estado = 'anulada' OR numero IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "ck_ordenes_compra_numero_asignado",
                table: "ordenes_compra");

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "fecha_cierre",
                table: "ordenes_compra",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "fecha_envio",
                table: "ordenes_compra",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "id_empleado_cierre",
                table: "ordenes_compra",
                type: "integer",
                nullable: true);

            migrationBuilder.Sql(RestaurarEstadosAnteriores);

            migrationBuilder.CreateIndex(
                name: "ix_ordenes_compra_empleado_cierre",
                table: "ordenes_compra",
                column: "id_empleado_cierre");

            migrationBuilder.AddCheckConstraint(
                name: "ck_ordenes_compra_cierre",
                table: "ordenes_compra",
                sql: "((fecha_cierre IS NULL) = (estado <> 'cerrada')) AND (id_empleado_cierre IS NULL OR fecha_cierre IS NOT NULL)");

            migrationBuilder.AddCheckConstraint(
                name: "ck_ordenes_compra_envio_completo",
                table: "ordenes_compra",
                sql: "((numero IS NULL) = (fecha_envio IS NULL)) AND (estado IN ('borrador','anulada') OR numero IS NOT NULL)");

            migrationBuilder.AddForeignKey(
                name: "fk_ordenes_compra_empleado_cierre",
                table: "ordenes_compra",
                column: "id_empleado_cierre",
                principalTable: "usuarios",
                principalColumn: "id_usuario",
                onDelete: ReferentialAction.Restrict);
        }
    }
}
