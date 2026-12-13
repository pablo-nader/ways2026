using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;
using Ways.Infrastructure.Multitenancy;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class ArticulosBaseYNombresAutomaticos : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "id_articulo_base",
                table: "articulos",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "id_presentacion",
                table: "articulos",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "id_producto",
                table: "articulos",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "id_unidad_medida",
                table: "articulos",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "id_variante",
                table: "articulos",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "nombre_personalizado",
                table: "articulos",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<decimal>(
                name: "tamano",
                table: "articulos",
                type: "numeric(12,3)",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "presentaciones",
                columns: table => new
                {
                    id_presentacion = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    abreviatura = table.Column<string>(type: "character varying(20)", maxLength: 20, nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false),
                    nombre = table.Column<string>(type: "citext", maxLength: 150, nullable: false),
                    activo = table.Column<bool>(type: "boolean", nullable: false, defaultValue: true),
                    id_empresa = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_presentaciones", x => x.id_presentacion);
                    table.UniqueConstraint("ak_presentaciones_id_presentacion_id_tenant", x => new { x.id_presentacion, x.id_tenant });
                    table.ForeignKey(
                        name: "fk_presentaciones_empresa",
                        columns: x => new { x.id_empresa, x.id_tenant },
                        principalTable: "empresas",
                        principalColumns: new[] { "id_empresa", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_presentaciones_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "productos",
                columns: table => new
                {
                    id_producto = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false),
                    nombre = table.Column<string>(type: "citext", maxLength: 150, nullable: false),
                    activo = table.Column<bool>(type: "boolean", nullable: false, defaultValue: true),
                    id_empresa = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_productos", x => x.id_producto);
                    table.UniqueConstraint("ak_productos_id_producto_id_tenant", x => new { x.id_producto, x.id_tenant });
                    table.ForeignKey(
                        name: "fk_productos_empresa",
                        columns: x => new { x.id_empresa, x.id_tenant },
                        principalTable: "empresas",
                        principalColumns: new[] { "id_empresa", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_productos_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "unidades_medida",
                columns: table => new
                {
                    id_unidad_medida = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    abreviatura = table.Column<string>(type: "character varying(20)", maxLength: 20, nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false),
                    nombre = table.Column<string>(type: "citext", maxLength: 150, nullable: false),
                    activo = table.Column<bool>(type: "boolean", nullable: false, defaultValue: true),
                    id_empresa = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_unidades_medida", x => x.id_unidad_medida);
                    table.UniqueConstraint("ak_unidades_medida_id_unidad_medida_id_tenant", x => new { x.id_unidad_medida, x.id_tenant });
                    table.ForeignKey(
                        name: "fk_unidades_medida_empresa",
                        columns: x => new { x.id_empresa, x.id_tenant },
                        principalTable: "empresas",
                        principalColumns: new[] { "id_empresa", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_unidades_medida_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "variantes",
                columns: table => new
                {
                    id_variante = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false),
                    nombre = table.Column<string>(type: "citext", maxLength: 150, nullable: false),
                    activo = table.Column<bool>(type: "boolean", nullable: false, defaultValue: true),
                    id_empresa = table.Column<int>(type: "integer", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_variantes", x => x.id_variante);
                    table.UniqueConstraint("ak_variantes_id_variante_id_tenant", x => new { x.id_variante, x.id_tenant });
                    table.ForeignKey(
                        name: "fk_variantes_empresa",
                        columns: x => new { x.id_empresa, x.id_tenant },
                        principalTable: "empresas",
                        principalColumns: new[] { "id_empresa", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_variantes_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "articulos_base",
                columns: table => new
                {
                    id_articulo_base = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    id_producto = table.Column<int>(type: "integer", nullable: true),
                    id_marca = table.Column<int>(type: "integer", nullable: true),
                    id_variante = table.Column<int>(type: "integer", nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_articulos_base", x => x.id_articulo_base);
                    table.UniqueConstraint("ak_articulos_base_id_articulo_base_id_tenant", x => new { x.id_articulo_base, x.id_tenant });
                    table.CheckConstraint("ck_articulos_base_al_menos_uno", "id_producto IS NOT NULL OR id_marca IS NOT NULL OR id_variante IS NOT NULL");
                    table.ForeignKey(
                        name: "fk_articulos_base_marca",
                        columns: x => new { x.id_marca, x.id_tenant },
                        principalTable: "marcas",
                        principalColumns: new[] { "id_marca", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_articulos_base_producto",
                        columns: x => new { x.id_producto, x.id_tenant },
                        principalTable: "productos",
                        principalColumns: new[] { "id_producto", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_articulos_base_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_articulos_base_variante",
                        columns: x => new { x.id_variante, x.id_tenant },
                        principalTable: "variantes",
                        principalColumns: new[] { "id_variante", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_articulos_articulo_base",
                table: "articulos",
                columns: new[] { "id_articulo_base", "id_tenant" },
                filter: "id_articulo_base IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "ix_articulos_presentacion",
                table: "articulos",
                columns: new[] { "id_presentacion", "id_tenant" },
                filter: "id_presentacion IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "ix_articulos_producto",
                table: "articulos",
                columns: new[] { "id_producto", "id_tenant" },
                filter: "id_producto IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "ix_articulos_unidad_medida",
                table: "articulos",
                columns: new[] { "id_unidad_medida", "id_tenant" },
                filter: "id_unidad_medida IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "ix_articulos_variante",
                table: "articulos",
                columns: new[] { "id_variante", "id_tenant" },
                filter: "id_variante IS NOT NULL");

            migrationBuilder.AddCheckConstraint(
                name: "ck_articulos_tamano",
                table: "articulos",
                sql: "tamano IS NULL OR tamano > 0");

            migrationBuilder.CreateIndex(
                name: "ix_articulos_base_marca",
                table: "articulos_base",
                columns: new[] { "id_marca", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_articulos_base_producto",
                table: "articulos_base",
                columns: new[] { "id_producto", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_articulos_base_variante",
                table: "articulos_base",
                columns: new[] { "id_variante", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ux_articulos_base_combinacion",
                table: "articulos_base",
                columns: new[] { "id_tenant", "id_producto", "id_marca", "id_variante" },
                unique: true,
                filter: "deleted_at IS NULL")
                .Annotation("Npgsql:NullsDistinct", false);

            migrationBuilder.CreateIndex(
                name: "ix_presentaciones_empresa",
                table: "presentaciones",
                columns: new[] { "id_empresa", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_presentaciones_tenant",
                table: "presentaciones",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ux_presentaciones_nombre_compartido",
                table: "presentaciones",
                columns: new[] { "id_tenant", "nombre" },
                unique: true,
                filter: "id_empresa IS NULL AND deleted_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ux_presentaciones_nombre_empresa",
                table: "presentaciones",
                columns: new[] { "id_tenant", "id_empresa", "nombre" },
                unique: true,
                filter: "id_empresa IS NOT NULL AND deleted_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ix_productos_empresa",
                table: "productos",
                columns: new[] { "id_empresa", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_productos_tenant",
                table: "productos",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ux_productos_nombre_compartido",
                table: "productos",
                columns: new[] { "id_tenant", "nombre" },
                unique: true,
                filter: "id_empresa IS NULL AND deleted_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ux_productos_nombre_empresa",
                table: "productos",
                columns: new[] { "id_tenant", "id_empresa", "nombre" },
                unique: true,
                filter: "id_empresa IS NOT NULL AND deleted_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ix_unidades_medida_empresa",
                table: "unidades_medida",
                columns: new[] { "id_empresa", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_unidades_medida_tenant",
                table: "unidades_medida",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ux_unidades_medida_nombre_compartido",
                table: "unidades_medida",
                columns: new[] { "id_tenant", "nombre" },
                unique: true,
                filter: "id_empresa IS NULL AND deleted_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ux_unidades_medida_nombre_empresa",
                table: "unidades_medida",
                columns: new[] { "id_tenant", "id_empresa", "nombre" },
                unique: true,
                filter: "id_empresa IS NOT NULL AND deleted_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ix_variantes_empresa",
                table: "variantes",
                columns: new[] { "id_empresa", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_variantes_tenant",
                table: "variantes",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ux_variantes_nombre_compartido",
                table: "variantes",
                columns: new[] { "id_tenant", "nombre" },
                unique: true,
                filter: "id_empresa IS NULL AND deleted_at IS NULL");

            migrationBuilder.CreateIndex(
                name: "ux_variantes_nombre_empresa",
                table: "variantes",
                columns: new[] { "id_tenant", "id_empresa", "nombre" },
                unique: true,
                filter: "id_empresa IS NOT NULL AND deleted_at IS NULL");

            migrationBuilder.AddForeignKey(
                name: "fk_articulos_articulo_base",
                table: "articulos",
                columns: new[] { "id_articulo_base", "id_tenant" },
                principalTable: "articulos_base",
                principalColumns: new[] { "id_articulo_base", "id_tenant" },
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "fk_articulos_presentacion",
                table: "articulos",
                columns: new[] { "id_presentacion", "id_tenant" },
                principalTable: "presentaciones",
                principalColumns: new[] { "id_presentacion", "id_tenant" },
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "fk_articulos_producto",
                table: "articulos",
                columns: new[] { "id_producto", "id_tenant" },
                principalTable: "productos",
                principalColumns: new[] { "id_producto", "id_tenant" },
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "fk_articulos_unidad_medida",
                table: "articulos",
                columns: new[] { "id_unidad_medida", "id_tenant" },
                principalTable: "unidades_medida",
                principalColumns: new[] { "id_unidad_medida", "id_tenant" },
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "fk_articulos_variante",
                table: "articulos",
                columns: new[] { "id_variante", "id_tenant" },
                principalTable: "variantes",
                principalColumns: new[] { "id_variante", "id_tenant" },
                onDelete: ReferentialAction.Restrict);

            // Tablas de tenant: RLS por id_tenant y FORCE. Sin backfill: arrancan vacías y el default de
            // nombre_personalizado deja a todos los artículos existentes con su nombre.
            migrationBuilder.HabilitarRlsDeTenant("productos");
            migrationBuilder.HabilitarRlsDeTenant("variantes");
            migrationBuilder.HabilitarRlsDeTenant("presentaciones");
            migrationBuilder.HabilitarRlsDeTenant("unidades_medida");
            migrationBuilder.HabilitarRlsDeTenant("articulos_base");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "fk_articulos_articulo_base",
                table: "articulos");

            migrationBuilder.DropForeignKey(
                name: "fk_articulos_presentacion",
                table: "articulos");

            migrationBuilder.DropForeignKey(
                name: "fk_articulos_producto",
                table: "articulos");

            migrationBuilder.DropForeignKey(
                name: "fk_articulos_unidad_medida",
                table: "articulos");

            migrationBuilder.DropForeignKey(
                name: "fk_articulos_variante",
                table: "articulos");

            migrationBuilder.DropTable(
                name: "articulos_base");

            migrationBuilder.DropTable(
                name: "presentaciones");

            migrationBuilder.DropTable(
                name: "unidades_medida");

            migrationBuilder.DropTable(
                name: "productos");

            migrationBuilder.DropTable(
                name: "variantes");

            migrationBuilder.DropIndex(
                name: "ix_articulos_articulo_base",
                table: "articulos");

            migrationBuilder.DropIndex(
                name: "ix_articulos_presentacion",
                table: "articulos");

            migrationBuilder.DropIndex(
                name: "ix_articulos_producto",
                table: "articulos");

            migrationBuilder.DropIndex(
                name: "ix_articulos_unidad_medida",
                table: "articulos");

            migrationBuilder.DropIndex(
                name: "ix_articulos_variante",
                table: "articulos");

            migrationBuilder.DropCheckConstraint(
                name: "ck_articulos_tamano",
                table: "articulos");

            migrationBuilder.DropColumn(
                name: "id_articulo_base",
                table: "articulos");

            migrationBuilder.DropColumn(
                name: "id_presentacion",
                table: "articulos");

            migrationBuilder.DropColumn(
                name: "id_producto",
                table: "articulos");

            migrationBuilder.DropColumn(
                name: "id_unidad_medida",
                table: "articulos");

            migrationBuilder.DropColumn(
                name: "id_variante",
                table: "articulos");

            migrationBuilder.DropColumn(
                name: "nombre_personalizado",
                table: "articulos");

            migrationBuilder.DropColumn(
                name: "tamano",
                table: "articulos");
        }
    }
}
