using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;
using Ways.Infrastructure.Multitenancy;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class PropuestasAsistente : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "propuestas_asistente",
                columns: table => new
                {
                    id_propuesta_asistente = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    tipo = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    payload = table.Column<string>(type: "jsonb", nullable: false),
                    resumen = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: false),
                    estado = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    id_usuario_autor = table.Column<int>(type: "integer", nullable: false),
                    vence_el = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    id_usuario_resolvio = table.Column<int>(type: "integer", nullable: true),
                    resuelta_el = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_entidad_resultante = table.Column<int>(type: "integer", nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_propuestas_asistente", x => x.id_propuesta_asistente);
                    table.CheckConstraint("ck_propuestas_asistente_estado", "estado IN ('pendiente', 'confirmada', 'descartada', 'vencida')");
                    table.CheckConstraint("ck_propuestas_asistente_resolucion", "(estado = 'pendiente' AND id_usuario_resolvio IS NULL AND resuelta_el IS NULL) OR (estado IN ('confirmada', 'descartada') AND id_usuario_resolvio IS NOT NULL AND resuelta_el IS NOT NULL) OR (estado = 'vencida' AND resuelta_el IS NOT NULL)");
                    table.ForeignKey(
                        name: "fk_propuestas_asistente_autor",
                        column: x => x.id_usuario_autor,
                        principalTable: "usuarios",
                        principalColumn: "id_usuario",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_propuestas_asistente_resolutor",
                        column: x => x.id_usuario_resolvio,
                        principalTable: "usuarios",
                        principalColumn: "id_usuario",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_propuestas_asistente_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_propuestas_asistente_autor",
                table: "propuestas_asistente",
                column: "id_usuario_autor");

            migrationBuilder.CreateIndex(
                name: "ix_propuestas_asistente_estado",
                table: "propuestas_asistente",
                columns: new[] { "id_tenant", "estado", "created_at" });

            migrationBuilder.CreateIndex(
                name: "ix_propuestas_asistente_resolutor",
                table: "propuestas_asistente",
                column: "id_usuario_resolvio");

            migrationBuilder.HabilitarRlsDeTenant("propuestas_asistente");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "propuestas_asistente");
        }
    }
}
