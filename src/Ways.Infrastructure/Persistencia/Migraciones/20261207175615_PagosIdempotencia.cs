using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class PagosIdempotencia : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "clave_de_idempotencia",
                table: "pagos",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "huella_de_solicitud",
                table: "pagos",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "ux_pagos_clave",
                table: "pagos",
                columns: new[] { "id_tenant", "clave_de_idempotencia" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ux_pagos_clave",
                table: "pagos");

            migrationBuilder.DropColumn(
                name: "clave_de_idempotencia",
                table: "pagos");

            migrationBuilder.DropColumn(
                name: "huella_de_solicitud",
                table: "pagos");
        }
    }
}
