using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <summary>
    /// Las líneas de una orden de compra con la forma de las de una compra: bultos y unidades por bulto, descuento en
    /// porcentaje, alícuota de IVA y artículo opcional (línea por concepto).
    ///
    /// Mapeo, determinista y sin depender de datos de producción: cada línea existente queda con unidades sueltas = su cantidad
    /// pedida (bultos y unidades por bulto nulos), descuento 0 y la alícuota de IVA de su artículo (porcentaje congelado de
    /// <c>alicuotas_iva</c>); sin artículo —no ocurre hoy, la columna era NOT NULL— sería la del 21%, o la de menor id si ese
    /// catálogo no la tiene. El costo estimado existente no se convierte: la orden lo guarda SIN IVA, y los valores previos eran
    /// el que el usuario cargó a mano, que el sistema no puede saber con o sin IVA.
    /// </summary>
    public partial class OrdenesDeCompraLineasDeCompra : Migration
    {
        /// <summary>Backfill de las dos columnas nuevas, después nullables. Se prueba bajo <c>ways_app</c> en
        /// <c>OrdenesDeCompraLineasDeCompraMigracionTests</c>: sin la primera línea no toca ninguna fila.</summary>
        public const string BackfillDeAlicuotas = @"
-- items_orden_compra y articulos son tablas de tenant bajo FORCE ROW LEVEL SECURITY: sin este GUC los UPDATE tocan 0 filas y
-- reportan éxito (rls-migration-backfills).
SET LOCAL app.acceso = 'plataforma';

UPDATE items_orden_compra i
SET id_alicuota_iva = a.id_alicuota_iva
FROM articulos a
WHERE i.id_alicuota_iva IS NULL AND a.id_articulo = i.id_articulo AND a.id_tenant = i.id_tenant;

UPDATE items_orden_compra
SET id_alicuota_iva = COALESCE(
    (SELECT id_alicuota_iva FROM alicuotas_iva WHERE porcentaje = 21 ORDER BY activo DESC, id_alicuota_iva LIMIT 1),
    (SELECT MIN(id_alicuota_iva) FROM alicuotas_iva))
WHERE id_alicuota_iva IS NULL;

UPDATE items_orden_compra i
SET porcentaje_iva = al.porcentaje
FROM alicuotas_iva al
WHERE i.porcentaje_iva IS NULL AND al.id_alicuota_iva = i.id_alicuota_iva;
";

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<int>(
                name: "id_articulo",
                table: "items_orden_compra",
                type: "integer",
                nullable: true,
                oldClrType: typeof(int),
                oldType: "integer");

            migrationBuilder.AddColumn<decimal>(
                name: "bultos",
                table: "items_orden_compra",
                type: "numeric(10,2)",
                nullable: true);

            migrationBuilder.AddColumn<decimal>(
                name: "descuento_porcentaje",
                table: "items_orden_compra",
                type: "numeric(5,2)",
                nullable: false,
                defaultValue: 0m);

            migrationBuilder.AddColumn<int>(
                name: "id_alicuota_iva",
                table: "items_orden_compra",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<decimal>(
                name: "porcentaje_iva",
                table: "items_orden_compra",
                type: "numeric(5,2)",
                nullable: true);

            migrationBuilder.AddColumn<decimal>(
                name: "unidades_por_bulto",
                table: "items_orden_compra",
                type: "numeric(10,2)",
                nullable: true);

            migrationBuilder.Sql(BackfillDeAlicuotas);

            migrationBuilder.AlterColumn<int>(
                name: "id_alicuota_iva",
                table: "items_orden_compra",
                type: "integer",
                nullable: false,
                oldClrType: typeof(int),
                oldType: "integer",
                oldNullable: true);

            migrationBuilder.AlterColumn<decimal>(
                name: "porcentaje_iva",
                table: "items_orden_compra",
                type: "numeric(5,2)",
                nullable: false,
                oldClrType: typeof(decimal),
                oldType: "numeric(5,2)",
                oldNullable: true);

            migrationBuilder.CreateIndex(
                name: "ix_items_orden_compra_alicuota_iva",
                table: "items_orden_compra",
                column: "id_alicuota_iva");

            migrationBuilder.AddCheckConstraint(
                name: "ck_items_orden_compra_bultos_no_negativos",
                table: "items_orden_compra",
                sql: "(bultos IS NULL OR bultos >= 0) AND (unidades_por_bulto IS NULL OR unidades_por_bulto >= 0)");

            migrationBuilder.AddCheckConstraint(
                name: "ck_items_orden_compra_concepto_sin_bultos",
                table: "items_orden_compra",
                sql: "id_articulo IS NOT NULL OR (bultos IS NULL AND unidades_por_bulto IS NULL)");

            migrationBuilder.AddCheckConstraint(
                name: "ck_items_orden_compra_descuento_porcentaje",
                table: "items_orden_compra",
                sql: "descuento_porcentaje >= 0 AND descuento_porcentaje <= 100");

            migrationBuilder.AddForeignKey(
                name: "fk_items_orden_compra_alicuota_iva",
                table: "items_orden_compra",
                column: "id_alicuota_iva",
                principalTable: "alicuotas_iva",
                principalColumn: "id_alicuota_iva",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "fk_items_orden_compra_alicuota_iva",
                table: "items_orden_compra");

            migrationBuilder.DropIndex(
                name: "ix_items_orden_compra_alicuota_iva",
                table: "items_orden_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_items_orden_compra_bultos_no_negativos",
                table: "items_orden_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_items_orden_compra_concepto_sin_bultos",
                table: "items_orden_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_items_orden_compra_descuento_porcentaje",
                table: "items_orden_compra");

            // Las líneas por concepto no caben en el esquema anterior (id_articulo NOT NULL): volver atrás con alguna es perder
            // datos, así que se frena en vez de borrarlas.
            migrationBuilder.Sql(@"
-- Tabla de tenant bajo FORCE ROW LEVEL SECURITY: ver el GUC de Up (rls-migration-backfills).
SET LOCAL app.acceso = 'plataforma';
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM items_orden_compra WHERE id_articulo IS NULL) THEN
        RAISE EXCEPTION 'Hay líneas por concepto en órdenes de compra: no se puede volver al esquema que exige artículo.';
    END IF;
END
$$;
");

            migrationBuilder.DropColumn(
                name: "bultos",
                table: "items_orden_compra");

            migrationBuilder.DropColumn(
                name: "descuento_porcentaje",
                table: "items_orden_compra");

            migrationBuilder.DropColumn(
                name: "id_alicuota_iva",
                table: "items_orden_compra");

            migrationBuilder.DropColumn(
                name: "porcentaje_iva",
                table: "items_orden_compra");

            migrationBuilder.DropColumn(
                name: "unidades_por_bulto",
                table: "items_orden_compra");

            migrationBuilder.AlterColumn<int>(
                name: "id_articulo",
                table: "items_orden_compra",
                type: "integer",
                nullable: false,
                defaultValue: 0,
                oldClrType: typeof(int),
                oldType: "integer",
                oldNullable: true);
        }
    }
}
