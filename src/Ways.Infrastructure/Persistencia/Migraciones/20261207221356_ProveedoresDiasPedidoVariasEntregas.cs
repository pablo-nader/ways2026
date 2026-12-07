using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class ProveedoresDiasPedidoVariasEntregas : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ux_proveedores_dias_pedido_proveedor_dia",
                table: "proveedores_dias_pedido");

            migrationBuilder.CreateIndex(
                name: "ux_proveedores_dias_pedido_proveedor_dia_entrega",
                table: "proveedores_dias_pedido",
                columns: new[] { "id_proveedor", "id_tenant", "dia_pedido", "dia_entrega" },
                unique: true,
                filter: "deleted_at IS NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ux_proveedores_dias_pedido_proveedor_dia_entrega",
                table: "proveedores_dias_pedido");

            migrationBuilder.CreateIndex(
                name: "ux_proveedores_dias_pedido_proveedor_dia",
                table: "proveedores_dias_pedido",
                columns: new[] { "id_proveedor", "id_tenant", "dia_pedido" },
                unique: true,
                filter: "deleted_at IS NULL");
        }
    }
}
