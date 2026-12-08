using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;
using Ways.Infrastructure.Multitenancy;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class ProveedoresDiasSinPedido : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "proveedores_dias_sin_pedido",
                columns: table => new
                {
                    id_proveedor_dia_sin_pedido = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    id_proveedor = table.Column<int>(type: "integer", nullable: false),
                    id_punto_venta = table.Column<int>(type: "integer", nullable: false),
                    fecha = table.Column<DateOnly>(type: "date", nullable: false),
                    id_usuario = table.Column<int>(type: "integer", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_proveedores_dias_sin_pedido", x => x.id_proveedor_dia_sin_pedido);
                    table.ForeignKey(
                        name: "fk_proveedores_dias_sin_pedido_proveedor",
                        columns: x => new { x.id_proveedor, x.id_tenant },
                        principalTable: "proveedores",
                        principalColumns: new[] { "id_proveedor", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_proveedores_dias_sin_pedido_punto_venta",
                        columns: x => new { x.id_punto_venta, x.id_tenant },
                        principalTable: "puntos_venta",
                        principalColumns: new[] { "id_punto_venta", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_proveedores_dias_sin_pedido_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_proveedores_dias_sin_pedido_usuario",
                        column: x => x.id_usuario,
                        principalTable: "usuarios",
                        principalColumn: "id_usuario",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_proveedores_dias_sin_pedido_punto_venta",
                table: "proveedores_dias_sin_pedido",
                columns: new[] { "id_punto_venta", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_proveedores_dias_sin_pedido_tenant",
                table: "proveedores_dias_sin_pedido",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ix_proveedores_dias_sin_pedido_usuario",
                table: "proveedores_dias_sin_pedido",
                column: "id_usuario");

            migrationBuilder.CreateIndex(
                name: "ux_proveedores_dias_sin_pedido_proveedor_punto_venta_fecha",
                table: "proveedores_dias_sin_pedido",
                columns: new[] { "id_proveedor", "id_tenant", "id_punto_venta", "fecha" },
                unique: true,
                filter: "deleted_at IS NULL");

            // Tabla de tenant como proveedores_dias_pedido: RLS por id_tenant y FORCE. Sin backfill: arranca vacía.
            migrationBuilder.HabilitarRlsDeTenant("proveedores_dias_sin_pedido");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "proveedores_dias_sin_pedido");
        }
    }
}
