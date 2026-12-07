using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;
using Ways.Infrastructure.Multitenancy;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <summary>
    /// El lote de una orden recurrente (<c>ordenes_compra_recurrentes</c>, con RLS de tenant) y la columna nullable
    /// <c>ordenes_compra.id_orden_compra_recurrente</c> que liga cada orden a su lote. Aditiva: las órdenes que ya existen
    /// quedan sin lote (NULL), así que no hay backfill.
    /// </summary>
    public partial class OrdenesDeCompraRecurrentes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "id_orden_compra_recurrente",
                table: "ordenes_compra",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "ordenes_compra_recurrentes",
                columns: table => new
                {
                    id_orden_compra_recurrente = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    id_punto_venta = table.Column<int>(type: "integer", nullable: false),
                    id_proveedor = table.Column<int>(type: "integer", nullable: false),
                    id_empleado = table.Column<int>(type: "integer", nullable: false),
                    desde = table.Column<DateOnly>(type: "date", nullable: false),
                    hasta = table.Column<DateOnly>(type: "date", nullable: false),
                    dias_semana = table.Column<short>(type: "smallint", nullable: false),
                    observaciones = table.Column<string>(type: "text", nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_ordenes_compra_recurrentes", x => x.id_orden_compra_recurrente);
                    table.UniqueConstraint("ak_ordenes_compra_recurrentes_id_orden_compra_recurrente_id_tenant", x => new { x.id_orden_compra_recurrente, x.id_tenant });
                    table.CheckConstraint("ck_ordenes_compra_recurrentes_dias", "dias_semana BETWEEN 1 AND 127");
                    table.CheckConstraint("ck_ordenes_compra_recurrentes_rango", "desde <= hasta");
                    table.ForeignKey(
                        name: "fk_ordenes_compra_recurrentes_empleado",
                        column: x => x.id_empleado,
                        principalTable: "usuarios",
                        principalColumn: "id_usuario",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_ordenes_compra_recurrentes_proveedor",
                        columns: x => new { x.id_proveedor, x.id_tenant },
                        principalTable: "proveedores",
                        principalColumns: new[] { "id_proveedor", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_ordenes_compra_recurrentes_punto_venta",
                        columns: x => new { x.id_punto_venta, x.id_tenant },
                        principalTable: "puntos_venta",
                        principalColumns: new[] { "id_punto_venta", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_ordenes_compra_recurrentes_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_ordenes_compra_orden_compra_recurrente",
                table: "ordenes_compra",
                columns: new[] { "id_orden_compra_recurrente", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_ordenes_compra_recurrentes_empleado",
                table: "ordenes_compra_recurrentes",
                column: "id_empleado");

            migrationBuilder.CreateIndex(
                name: "ix_ordenes_compra_recurrentes_proveedor",
                table: "ordenes_compra_recurrentes",
                columns: new[] { "id_proveedor", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_ordenes_compra_recurrentes_punto_venta",
                table: "ordenes_compra_recurrentes",
                columns: new[] { "id_punto_venta", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_ordenes_compra_recurrentes_tenant",
                table: "ordenes_compra_recurrentes",
                column: "id_tenant");

            migrationBuilder.AddForeignKey(
                name: "fk_ordenes_compra_orden_compra_recurrente",
                table: "ordenes_compra",
                columns: new[] { "id_orden_compra_recurrente", "id_tenant" },
                principalTable: "ordenes_compra_recurrentes",
                principalColumns: new[] { "id_orden_compra_recurrente", "id_tenant" },
                onDelete: ReferentialAction.Restrict);

            // RLS al final: la tabla nace vacía y la migración no lleva ningún dato que dependa de activarla antes.
            migrationBuilder.HabilitarRlsDeTenant("ordenes_compra_recurrentes");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "fk_ordenes_compra_orden_compra_recurrente",
                table: "ordenes_compra");

            migrationBuilder.DropTable(
                name: "ordenes_compra_recurrentes");

            migrationBuilder.DropIndex(
                name: "ix_ordenes_compra_orden_compra_recurrente",
                table: "ordenes_compra");

            migrationBuilder.DropColumn(
                name: "id_orden_compra_recurrente",
                table: "ordenes_compra");
        }
    }
}
