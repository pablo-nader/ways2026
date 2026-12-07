using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <summary>
    /// Idempotencia de la creación de un lote recurrente (S19): <c>clave_de_idempotencia</c> (uuid) y <c>huella_de_solicitud</c>
    /// nullable, con el índice único por tenant y clave. Aditiva y sin backfill a propósito: los lotes que ya existen quedan con
    /// NULL (no tuvieron clave del cliente) y, como en Postgres los NULL no chocan en un índice único, no se inventa ningún valor.
    /// </summary>
    public partial class OrdenesDeCompraRecurrentesIdempotencia : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "clave_de_idempotencia",
                table: "ordenes_compra_recurrentes",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "huella_de_solicitud",
                table: "ordenes_compra_recurrentes",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "ux_ordenes_compra_recurrentes_clave",
                table: "ordenes_compra_recurrentes",
                columns: new[] { "id_tenant", "clave_de_idempotencia" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ux_ordenes_compra_recurrentes_clave",
                table: "ordenes_compra_recurrentes");

            migrationBuilder.DropColumn(
                name: "clave_de_idempotencia",
                table: "ordenes_compra_recurrentes");

            migrationBuilder.DropColumn(
                name: "huella_de_solicitud",
                table: "ordenes_compra_recurrentes");
        }
    }
}
