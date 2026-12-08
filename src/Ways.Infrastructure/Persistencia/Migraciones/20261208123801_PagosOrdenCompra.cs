using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class PagosOrdenCompra : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "id_orden_compra",
                table: "pagos",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "ix_pagos_orden_compra",
                table: "pagos",
                columns: new[] { "id_orden_compra", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ux_pagos_orden_compra_viva",
                table: "pagos",
                columns: new[] { "id_tenant", "id_orden_compra" },
                unique: true,
                filter: "id_orden_compra IS NOT NULL AND deleted_at IS NULL");

            migrationBuilder.AddForeignKey(
                name: "fk_pagos_orden_compra",
                table: "pagos",
                columns: new[] { "id_orden_compra", "id_tenant" },
                principalTable: "ordenes_compra",
                principalColumns: new[] { "id_orden_compra", "id_tenant" },
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "fk_pagos_orden_compra",
                table: "pagos");

            migrationBuilder.DropIndex(
                name: "ux_pagos_orden_compra_viva",
                table: "pagos");

            migrationBuilder.DropIndex(
                name: "ix_pagos_orden_compra",
                table: "pagos");

            migrationBuilder.DropColumn(
                name: "id_orden_compra",
                table: "pagos");
        }
    }
}
