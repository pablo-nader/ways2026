using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;
using Ways.Infrastructure.Multitenancy;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class Faltantes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "faltantes",
                columns: table => new
                {
                    id_faltante = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    id_empresa = table.Column<int>(type: "integer", nullable: false),
                    id_punto_venta = table.Column<int>(type: "integer", nullable: false),
                    id_dispositivo = table.Column<int>(type: "integer", nullable: false),
                    id_usuario = table.Column<int>(type: "integer", nullable: false),
                    id_articulo = table.Column<int>(type: "integer", nullable: true),
                    descripcion = table.Column<string>(type: "character varying(150)", maxLength: 150, nullable: false),
                    observacion = table.Column<string>(type: "character varying(255)", maxLength: 255, nullable: true),
                    fecha = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    fecha_repuesto = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_usuario_repuso = table.Column<int>(type: "integer", nullable: true),
                    id_local = table.Column<Guid>(type: "uuid", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_faltantes", x => x.id_faltante);
                    table.CheckConstraint("ck_faltantes_repuesto_completo", "(fecha_repuesto IS NULL) = (id_usuario_repuso IS NULL)");
                    table.ForeignKey(
                        name: "fk_faltantes_articulo",
                        columns: x => new { x.id_articulo, x.id_tenant },
                        principalTable: "articulos",
                        principalColumns: new[] { "id_articulo", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_faltantes_dispositivo",
                        columns: x => new { x.id_dispositivo, x.id_tenant },
                        principalTable: "dispositivos",
                        principalColumns: new[] { "id_dispositivo", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_faltantes_empresa",
                        columns: x => new { x.id_empresa, x.id_tenant },
                        principalTable: "empresas",
                        principalColumns: new[] { "id_empresa", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_faltantes_punto_venta",
                        columns: x => new { x.id_punto_venta, x.id_tenant },
                        principalTable: "puntos_venta",
                        principalColumns: new[] { "id_punto_venta", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_faltantes_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_faltantes_usuario",
                        column: x => x.id_usuario,
                        principalTable: "usuarios",
                        principalColumn: "id_usuario",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_faltantes_usuario_repuso",
                        column: x => x.id_usuario_repuso,
                        principalTable: "usuarios",
                        principalColumn: "id_usuario",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_faltantes_articulo",
                table: "faltantes",
                columns: new[] { "id_articulo", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_faltantes_dispositivo",
                table: "faltantes",
                columns: new[] { "id_dispositivo", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_faltantes_empresa_fecha",
                table: "faltantes",
                columns: new[] { "id_empresa", "id_tenant", "fecha" });

            migrationBuilder.CreateIndex(
                name: "ix_faltantes_punto_venta",
                table: "faltantes",
                columns: new[] { "id_punto_venta", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_faltantes_tenant",
                table: "faltantes",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ix_faltantes_usuario",
                table: "faltantes",
                column: "id_usuario");

            migrationBuilder.CreateIndex(
                name: "ix_faltantes_usuario_repuso",
                table: "faltantes",
                column: "id_usuario_repuso");

            migrationBuilder.CreateIndex(
                name: "ux_faltantes_id_local",
                table: "faltantes",
                columns: new[] { "id_tenant", "id_local" },
                unique: true);

            migrationBuilder.HabilitarRlsDeTenant("faltantes");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "faltantes");
        }
    }
}
