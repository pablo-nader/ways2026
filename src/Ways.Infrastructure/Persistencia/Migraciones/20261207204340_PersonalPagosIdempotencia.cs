using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class PersonalPagosIdempotencia : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "clave_de_idempotencia",
                table: "movimientos_personal",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "huella_de_solicitud",
                table: "movimientos_personal",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "ux_movimientos_personal_clave",
                table: "movimientos_personal",
                columns: new[] { "id_tenant", "clave_de_idempotencia" },
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ux_movimientos_personal_clave",
                table: "movimientos_personal");

            migrationBuilder.DropColumn(
                name: "clave_de_idempotencia",
                table: "movimientos_personal");

            migrationBuilder.DropColumn(
                name: "huella_de_solicitud",
                table: "movimientos_personal");
        }
    }
}
