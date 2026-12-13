using Ways.Infrastructure.Multitenancy;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class ArticulosCompuestos : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddUniqueConstraint(
                name: "ak_items_remito_id_item_id_tenant",
                table: "items_remito",
                columns: new[] { "id_item", "id_tenant" });

            migrationBuilder.CreateTable(
                name: "articulos_componentes",
                columns: table => new
                {
                    id_articulo_componente = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    id_tenant = table.Column<int>(type: "integer", nullable: false),
                    id_articulo = table.Column<int>(type: "integer", nullable: false),
                    id_componente = table.Column<int>(type: "integer", nullable: true),
                    concepto = table.Column<string>(type: "character varying(150)", maxLength: 150, nullable: true),
                    costo_unitario = table.Column<decimal>(type: "numeric(14,2)", nullable: true),
                    cantidad = table.Column<decimal>(type: "numeric(12,3)", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_articulos_componentes", x => x.id_articulo_componente);
                    table.CheckConstraint("ck_articulos_componentes_alcance_exclusivo", "num_nonnulls(id_componente, concepto) = 1");
                    table.CheckConstraint("ck_articulos_componentes_cantidad_positiva", "cantidad > 0");
                    table.CheckConstraint("ck_articulos_componentes_concepto_valido", "concepto IS NULL OR (concepto = btrim(concepto) AND concepto <> '')");
                    table.CheckConstraint("ck_articulos_componentes_costo_de_concepto", "(costo_unitario IS NOT NULL) = (concepto IS NOT NULL)");
                    table.CheckConstraint("ck_articulos_componentes_costo_no_negativo", "costo_unitario IS NULL OR costo_unitario >= 0");
                    table.CheckConstraint("ck_articulos_componentes_no_si_mismo", "id_componente IS NULL OR id_componente <> id_articulo");
                    table.ForeignKey(
                        name: "fk_articulos_componentes_articulo",
                        columns: x => new { x.id_articulo, x.id_tenant },
                        principalTable: "articulos",
                        principalColumns: new[] { "id_articulo", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_articulos_componentes_componente",
                        columns: x => new { x.id_componente, x.id_tenant },
                        principalTable: "articulos",
                        principalColumns: new[] { "id_articulo", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_articulos_componentes_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "items_comprobante_venta_consumos",
                columns: table => new
                {
                    id_consumo = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    id_tenant = table.Column<int>(type: "integer", nullable: false),
                    id_item_comprobante_venta = table.Column<int>(type: "integer", nullable: false),
                    id_articulo = table.Column<int>(type: "integer", nullable: false),
                    id_lote = table.Column<int>(type: "integer", nullable: true),
                    cantidad = table.Column<decimal>(type: "numeric(12,3)", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_items_comprobante_venta_consumos", x => x.id_consumo);
                    table.CheckConstraint("ck_items_comprobante_venta_consumos_cantidad_no_negativa", "cantidad >= 0");
                    table.ForeignKey(
                        name: "fk_items_comprobante_venta_consumos_articulo",
                        columns: x => new { x.id_articulo, x.id_tenant },
                        principalTable: "articulos",
                        principalColumns: new[] { "id_articulo", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_items_comprobante_venta_consumos_item",
                        columns: x => new { x.id_item_comprobante_venta, x.id_tenant },
                        principalTable: "items_comprobante_venta",
                        principalColumns: new[] { "id_item", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_items_comprobante_venta_consumos_lote",
                        columns: x => new { x.id_lote, x.id_articulo, x.id_tenant },
                        principalTable: "lotes",
                        principalColumns: new[] { "id_lote", "id_articulo", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_items_comprobante_venta_consumos_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "items_remito_consumos",
                columns: table => new
                {
                    id_consumo = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    id_tenant = table.Column<int>(type: "integer", nullable: false),
                    id_item_remito = table.Column<int>(type: "integer", nullable: false),
                    id_articulo = table.Column<int>(type: "integer", nullable: false),
                    id_lote = table.Column<int>(type: "integer", nullable: true),
                    cantidad = table.Column<decimal>(type: "numeric(12,3)", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_items_remito_consumos", x => x.id_consumo);
                    table.CheckConstraint("ck_items_remito_consumos_cantidad_no_negativa", "cantidad >= 0");
                    table.ForeignKey(
                        name: "fk_items_remito_consumos_articulo",
                        columns: x => new { x.id_articulo, x.id_tenant },
                        principalTable: "articulos",
                        principalColumns: new[] { "id_articulo", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_items_remito_consumos_item",
                        columns: x => new { x.id_item_remito, x.id_tenant },
                        principalTable: "items_remito",
                        principalColumns: new[] { "id_item", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_items_remito_consumos_lote",
                        columns: x => new { x.id_lote, x.id_articulo, x.id_tenant },
                        principalTable: "lotes",
                        principalColumns: new[] { "id_lote", "id_articulo", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_items_remito_consumos_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_articulos_componentes_articulo",
                table: "articulos_componentes",
                columns: new[] { "id_articulo", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_articulos_componentes_componente",
                table: "articulos_componentes",
                columns: new[] { "id_componente", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_articulos_componentes_tenant",
                table: "articulos_componentes",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ux_articulos_componentes_componente",
                table: "articulos_componentes",
                columns: new[] { "id_articulo", "id_componente" },
                unique: true,
                filter: "id_componente IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "ix_items_comprobante_venta_consumos_id_articulo",
                table: "items_comprobante_venta_consumos",
                columns: new[] { "id_articulo", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_items_comprobante_venta_consumos_item",
                table: "items_comprobante_venta_consumos",
                columns: new[] { "id_item_comprobante_venta", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_items_comprobante_venta_consumos_lote",
                table: "items_comprobante_venta_consumos",
                columns: new[] { "id_lote", "id_articulo", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_items_comprobante_venta_consumos_tenant",
                table: "items_comprobante_venta_consumos",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ux_items_comprobante_venta_consumos_articulo",
                table: "items_comprobante_venta_consumos",
                columns: new[] { "id_item_comprobante_venta", "id_articulo" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_items_remito_consumos_id_articulo",
                table: "items_remito_consumos",
                columns: new[] { "id_articulo", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_items_remito_consumos_item",
                table: "items_remito_consumos",
                columns: new[] { "id_item_remito", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_items_remito_consumos_lote",
                table: "items_remito_consumos",
                columns: new[] { "id_lote", "id_articulo", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_items_remito_consumos_tenant",
                table: "items_remito_consumos",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ux_items_remito_consumos_articulo",
                table: "items_remito_consumos",
                columns: new[] { "id_item_remito", "id_articulo" },
                unique: true);

            migrationBuilder.HabilitarRlsDeTenant("articulos_componentes");
            migrationBuilder.HabilitarRlsDeTenant("items_comprobante_venta_consumos");
            migrationBuilder.HabilitarRlsDeTenant("items_remito_consumos");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "articulos_componentes");

            migrationBuilder.DropTable(
                name: "items_comprobante_venta_consumos");

            migrationBuilder.DropTable(
                name: "items_remito_consumos");

            migrationBuilder.DropUniqueConstraint(
                name: "ak_items_remito_id_item_id_tenant",
                table: "items_remito");
        }
    }
}
