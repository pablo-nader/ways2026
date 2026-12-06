using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;
using Ways.Infrastructure.Multitenancy;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class ProveedoresPedidosYEntregas : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<short>(
                name: "demora_entrega_dias",
                table: "proveedores",
                type: "smallint",
                nullable: false,
                defaultValue: (short)1);

            migrationBuilder.AddColumn<bool>(
                name: "se_pide_cualquier_dia",
                table: "proveedores",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.CreateTable(
                name: "proveedores_dias_pedido",
                columns: table => new
                {
                    id_proveedor_dia_pedido = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    id_proveedor = table.Column<int>(type: "integer", nullable: false),
                    dia_pedido = table.Column<short>(type: "smallint", nullable: false),
                    dia_entrega = table.Column<short>(type: "smallint", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_proveedores_dias_pedido", x => x.id_proveedor_dia_pedido);
                    table.CheckConstraint("ck_proveedores_dias_pedido_dia_entrega", "dia_entrega BETWEEN 1 AND 7");
                    table.CheckConstraint("ck_proveedores_dias_pedido_dia_pedido", "dia_pedido BETWEEN 1 AND 7");
                    table.ForeignKey(
                        name: "fk_proveedores_dias_pedido_proveedor",
                        columns: x => new { x.id_proveedor, x.id_tenant },
                        principalTable: "proveedores",
                        principalColumns: new[] { "id_proveedor", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_proveedores_dias_pedido_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.AddCheckConstraint(
                name: "ck_proveedores_demora_entrega",
                table: "proveedores",
                sql: "demora_entrega_dias IN (0, 1, 2, 3, 5, 7)");

            migrationBuilder.CreateIndex(
                name: "ix_proveedores_dias_pedido_tenant",
                table: "proveedores_dias_pedido",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ux_proveedores_dias_pedido_proveedor_dia",
                table: "proveedores_dias_pedido",
                columns: new[] { "id_proveedor", "id_tenant", "dia_pedido" },
                unique: true,
                filter: "deleted_at IS NULL");

            // Tabla de tenant como codigos_proveedor: RLS por id_tenant y FORCE. Sin backfill: las filas existentes de
            // proveedores toman los defaults (se pide cualquier día, entrega a 1 día) y no tienen días cargados.
            migrationBuilder.HabilitarRlsDeTenant("proveedores_dias_pedido");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "proveedores_dias_pedido");

            migrationBuilder.DropCheckConstraint(
                name: "ck_proveedores_demora_entrega",
                table: "proveedores");

            migrationBuilder.DropColumn(
                name: "demora_entrega_dias",
                table: "proveedores");

            migrationBuilder.DropColumn(
                name: "se_pide_cualquier_dia",
                table: "proveedores");
        }
    }
}
