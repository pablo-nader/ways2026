using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class OrdenesDeCompraRecibidaManual : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "fecha_recibida_manual",
                table: "ordenes_compra",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "id_usuario_recibio_manual",
                table: "ordenes_compra",
                type: "integer",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "ix_ordenes_compra_usuario_recibio_manual",
                table: "ordenes_compra",
                column: "id_usuario_recibio_manual");

            migrationBuilder.AddCheckConstraint(
                name: "ck_ordenes_compra_recibida_manual_estado",
                table: "ordenes_compra",
                sql: "fecha_recibida_manual IS NULL OR estado = 'recibida'");

            migrationBuilder.AddCheckConstraint(
                name: "ck_ordenes_compra_recibida_manual_par",
                table: "ordenes_compra",
                sql: "(fecha_recibida_manual IS NULL) = (id_usuario_recibio_manual IS NULL)");

            migrationBuilder.AddForeignKey(
                name: "fk_ordenes_compra_usuario_recibio_manual",
                table: "ordenes_compra",
                column: "id_usuario_recibio_manual",
                principalTable: "usuarios",
                principalColumn: "id_usuario",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "fk_ordenes_compra_usuario_recibio_manual",
                table: "ordenes_compra");

            migrationBuilder.DropIndex(
                name: "ix_ordenes_compra_usuario_recibio_manual",
                table: "ordenes_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_ordenes_compra_recibida_manual_estado",
                table: "ordenes_compra");

            migrationBuilder.DropCheckConstraint(
                name: "ck_ordenes_compra_recibida_manual_par",
                table: "ordenes_compra");

            migrationBuilder.DropColumn(
                name: "fecha_recibida_manual",
                table: "ordenes_compra");

            migrationBuilder.DropColumn(
                name: "id_usuario_recibio_manual",
                table: "ordenes_compra");
        }
    }
}
