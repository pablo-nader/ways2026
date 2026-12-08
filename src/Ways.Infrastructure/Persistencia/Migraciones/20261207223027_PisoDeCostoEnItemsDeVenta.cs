using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class PisoDeCostoEnItemsDeVenta : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<decimal>(
                name: "ajuste_por_piso",
                table: "items_comprobante_venta",
                type: "numeric(14,2)",
                nullable: false,
                defaultValue: 0m);

            migrationBuilder.AddColumn<decimal>(
                name: "ajuste_por_piso_total",
                table: "comprobantes_venta",
                type: "numeric(14,2)",
                nullable: false,
                defaultValue: 0m);

            migrationBuilder.AddCheckConstraint(
                name: "ck_items_comprobante_venta_ajuste_por_piso_no_negativo",
                table: "items_comprobante_venta",
                sql: "ajuste_por_piso >= 0");

            migrationBuilder.AddCheckConstraint(
                name: "ck_comprobantes_venta_ajuste_por_piso_total_no_negativo",
                table: "comprobantes_venta",
                sql: "ajuste_por_piso_total >= 0");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "ck_items_comprobante_venta_ajuste_por_piso_no_negativo",
                table: "items_comprobante_venta");

            migrationBuilder.DropCheckConstraint(
                name: "ck_comprobantes_venta_ajuste_por_piso_total_no_negativo",
                table: "comprobantes_venta");

            migrationBuilder.DropColumn(
                name: "ajuste_por_piso",
                table: "items_comprobante_venta");

            migrationBuilder.DropColumn(
                name: "ajuste_por_piso_total",
                table: "comprobantes_venta");
        }
    }
}
