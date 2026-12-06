using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class ComprasCantidadesNegativas : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "ck_items_comprobante_compra_cantidad_positiva",
                table: "items_comprobante_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_items_comprobante_compra_importes_no_negativos",
                table: "items_comprobante_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_comprobantes_compra_totales_no_negativos",
                table: "comprobantes_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_alicuotas_comprobante_compra_importes_no_negativos",
                table: "alicuotas_comprobante_compra");

            migrationBuilder.AddCheckConstraint(
                name: "ck_items_comprobante_compra_cantidad_no_cero",
                table: "items_comprobante_compra",
                sql: "cantidad <> 0");

            migrationBuilder.AddCheckConstraint(
                name: "ck_items_comprobante_compra_descuento_no_negativo",
                table: "items_comprobante_compra",
                sql: "descuento >= 0");

            migrationBuilder.AddCheckConstraint(
                name: "ck_comprobantes_compra_total_no_negativo",
                table: "comprobantes_compra",
                sql: "descuento_total >= 0 AND total >= 0");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "ck_items_comprobante_compra_cantidad_no_cero",
                table: "items_comprobante_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_items_comprobante_compra_descuento_no_negativo",
                table: "items_comprobante_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_comprobantes_compra_total_no_negativo",
                table: "comprobantes_compra");

            migrationBuilder.AddCheckConstraint(
                name: "ck_items_comprobante_compra_cantidad_positiva",
                table: "items_comprobante_compra",
                sql: "cantidad > 0");

            migrationBuilder.AddCheckConstraint(
                name: "ck_items_comprobante_compra_importes_no_negativos",
                table: "items_comprobante_compra",
                sql: "descuento >= 0 AND total >= 0");

            migrationBuilder.AddCheckConstraint(
                name: "ck_comprobantes_compra_totales_no_negativos",
                table: "comprobantes_compra",
                sql: "subtotal >= 0 AND descuento_total >= 0 AND total >= 0 AND (iva_total IS NULL OR iva_total >= 0)");

            migrationBuilder.AddCheckConstraint(
                name: "ck_alicuotas_comprobante_compra_importes_no_negativos",
                table: "alicuotas_comprobante_compra",
                sql: "neto >= 0 AND iva >= 0");
        }
    }
}
