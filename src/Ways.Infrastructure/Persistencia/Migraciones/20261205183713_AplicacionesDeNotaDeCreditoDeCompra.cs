using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;
using Ways.Infrastructure.Multitenancy;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class AplicacionesDeNotaDeCreditoDeCompra : Migration
    {
        /// <summary>Invariantes de las aplicaciones de notas de crédito, como constraint triggers DIFERIDOS (la nota, la
        /// factura y las aplicaciones pueden escribirse en cualquier orden dentro de la misma transacción). Todos fallan con
        /// 23514 y <c>CONSTRAINT</c> igual al nombre del trigger, que es lo que traduce <c>ManejadorDeErrores</c>.
        /// <list type="bullet">
        /// <item><c>tg_aplicaciones_nota_credito_no_excede_nota</c>: la suma de las aplicaciones vivas de una nota no supera
        /// su total y la nota está confirmada y es de un tipo de signo negativo. Dispara en las tres operaciones sobre
        /// <c>aplicaciones_nota_credito_compra</c>.</item>
        /// <item><c>tg_aplicaciones_nota_credito_no_excede_compra</c>: de cada factura con notas aplicadas, la suma de las
        /// aplicaciones vivas de pagos MÁS las de notas no supera su total, está confirmada, no es una nota y es del
        /// proveedor de cada nota aplicada. Es la misma función que ya validaba las aplicaciones de pago, ampliada para
        /// sumar las dos tablas: así el tope combinado se mide desde cualquiera de los dos lados. Los errores de suma salen
        /// con el nombre de <c>tg_aplicaciones_pago_no_excede_compra</c> (<c>aplicacion_excede_compra</c>).</item>
        /// <item><c>tg_comprobantes_compra_admiten_aplicaciones_de_nota</c>: el update de <c>total</c>/<c>estado</c>/
        /// <c>id_proveedor</c>/<c>id_tipo_comprobante</c> de un comprobante vuelve a medir las dos funciones (anular una nota
        /// con aplicaciones vivas, o mover de proveedor una factura con notas aplicadas, falla al comitear).</item>
        /// </list></summary>
        public const string SqlDeLosTriggers =
            """
            CREATE OR REPLACE FUNCTION fn_aplicaciones_pago_exigir_compra(p_id_compra integer, p_id_tenant integer) RETURNS void
            LANGUAGE plpgsql AS $fn$
            DECLARE
                v_total numeric;
                v_estado text;
                v_id_proveedor integer;
                v_signo smallint;
                v_suma_pagos numeric;
                v_cantidad_pagos integer;
                v_suma_notas numeric;
                v_cantidad_notas integer;
            BEGIN
                SELECT c.total, c.estado::text, c.id_proveedor, t.signo
                INTO v_total, v_estado, v_id_proveedor, v_signo
                FROM comprobantes_compra c
                JOIN tipos_comprobante t ON t.id_tipo_comprobante = c.id_tipo_comprobante
                WHERE c.id_comprobante_compra = p_id_compra AND c.id_tenant = p_id_tenant;
                IF NOT FOUND THEN
                    RETURN;
                END IF;

                SELECT count(*), COALESCE(sum(importe), 0) INTO v_cantidad_pagos, v_suma_pagos
                FROM aplicaciones_pago
                WHERE id_comprobante_compra = p_id_compra AND id_tenant = p_id_tenant AND deleted_at IS NULL;

                SELECT count(*), COALESCE(sum(importe), 0) INTO v_cantidad_notas, v_suma_notas
                FROM aplicaciones_nota_credito_compra
                WHERE id_comprobante_compra = p_id_compra AND id_tenant = p_id_tenant AND deleted_at IS NULL;

                IF v_cantidad_pagos + v_cantidad_notas = 0 THEN
                    RETURN;
                END IF;

                IF v_estado <> 'confirmada' THEN
                    RAISE EXCEPTION 'La compra % esta en estado % y no admite aplicaciones vivas.', p_id_compra, v_estado
                        USING ERRCODE = 'check_violation', CONSTRAINT = 'tg_aplicaciones_pago_no_excede_compra';
                END IF;

                IF v_suma_pagos + v_suma_notas > v_total THEN
                    RAISE EXCEPTION 'Las aplicaciones de la compra % (% de pagos y % de notas de credito) superan su total (%).',
                        p_id_compra, v_suma_pagos, v_suma_notas, v_total
                        USING ERRCODE = 'check_violation', CONSTRAINT = 'tg_aplicaciones_pago_no_excede_compra';
                END IF;

                IF v_cantidad_pagos > 0 AND EXISTS (
                    SELECT 1
                    FROM aplicaciones_pago a
                    JOIN pagos p ON p.id_pago = a.id_pago AND p.id_tenant = a.id_tenant
                    WHERE a.id_comprobante_compra = p_id_compra AND a.id_tenant = p_id_tenant AND a.deleted_at IS NULL
                      AND (p.categoria <> 'proveedor'
                           OR p.id_proveedor IS DISTINCT FROM v_id_proveedor)) THEN
                    RAISE EXCEPTION 'La compra % tiene aplicaciones de pagos que no son de proveedor o de su proveedor.',
                        p_id_compra
                        USING ERRCODE = 'check_violation', CONSTRAINT = 'tg_aplicaciones_pago_no_excede_compra';
                END IF;

                IF v_cantidad_notas > 0 THEN
                    IF v_signo < 0 THEN
                        RAISE EXCEPTION 'La compra % es una nota de credito y no admite aplicaciones de notas.', p_id_compra
                            USING ERRCODE = 'check_violation', CONSTRAINT = 'tg_aplicaciones_nota_credito_no_excede_compra';
                    END IF;

                    IF EXISTS (
                        SELECT 1
                        FROM aplicaciones_nota_credito_compra a
                        JOIN comprobantes_compra n ON n.id_comprobante_compra = a.id_nota_credito AND n.id_tenant = a.id_tenant
                        WHERE a.id_comprobante_compra = p_id_compra AND a.id_tenant = p_id_tenant AND a.deleted_at IS NULL
                          AND n.id_proveedor IS DISTINCT FROM v_id_proveedor) THEN
                        RAISE EXCEPTION 'La compra % tiene aplicaciones de notas de credito de otro proveedor.', p_id_compra
                            USING ERRCODE = 'check_violation', CONSTRAINT = 'tg_aplicaciones_nota_credito_no_excede_compra';
                    END IF;
                END IF;
            END
            $fn$;

            CREATE FUNCTION fn_aplicaciones_nota_credito_exigir_nota(p_id_nota integer, p_id_tenant integer) RETURNS void
            LANGUAGE plpgsql AS $fn$
            DECLARE
                v_total numeric;
                v_estado text;
                v_id_proveedor integer;
                v_signo smallint;
                v_suma numeric;
                v_cantidad integer;
            BEGIN
                SELECT c.total, c.estado::text, c.id_proveedor, t.signo
                INTO v_total, v_estado, v_id_proveedor, v_signo
                FROM comprobantes_compra c
                JOIN tipos_comprobante t ON t.id_tipo_comprobante = c.id_tipo_comprobante
                WHERE c.id_comprobante_compra = p_id_nota AND c.id_tenant = p_id_tenant;
                IF NOT FOUND THEN
                    RETURN;
                END IF;

                SELECT count(*), COALESCE(sum(importe), 0) INTO v_cantidad, v_suma
                FROM aplicaciones_nota_credito_compra
                WHERE id_nota_credito = p_id_nota AND id_tenant = p_id_tenant AND deleted_at IS NULL;

                IF v_cantidad = 0 THEN
                    RETURN;
                END IF;

                IF v_estado <> 'confirmada' OR v_signo >= 0 THEN
                    RAISE EXCEPTION 'El comprobante % no es una nota de credito confirmada y no admite aplicaciones vivas.', p_id_nota
                        USING ERRCODE = 'check_violation', CONSTRAINT = 'tg_aplicaciones_nota_credito_no_excede_nota';
                END IF;

                IF v_suma > v_total THEN
                    RAISE EXCEPTION 'Las aplicaciones de la nota de credito % (%) superan su total (%).', p_id_nota, v_suma, v_total
                        USING ERRCODE = 'check_violation', CONSTRAINT = 'tg_aplicaciones_nota_credito_no_excede_nota';
                END IF;

                IF EXISTS (
                    SELECT 1
                    FROM aplicaciones_nota_credito_compra a
                    JOIN comprobantes_compra f ON f.id_comprobante_compra = a.id_comprobante_compra AND f.id_tenant = a.id_tenant
                    WHERE a.id_nota_credito = p_id_nota AND a.id_tenant = p_id_tenant AND a.deleted_at IS NULL
                      AND f.id_proveedor IS DISTINCT FROM v_id_proveedor) THEN
                    RAISE EXCEPTION 'La nota de credito % tiene aplicaciones a facturas de otro proveedor.', p_id_nota
                        USING ERRCODE = 'check_violation', CONSTRAINT = 'tg_aplicaciones_nota_credito_no_excede_compra';
                END IF;
            END
            $fn$;

            CREATE FUNCTION fn_aplicaciones_nota_credito_validar_nota_desde_aplicacion() RETURNS trigger
            LANGUAGE plpgsql AS $fn$
            BEGIN
                IF TG_OP <> 'DELETE' THEN
                    PERFORM fn_aplicaciones_nota_credito_exigir_nota(NEW.id_nota_credito, NEW.id_tenant);
                END IF;
                IF TG_OP = 'DELETE'
                   OR (TG_OP = 'UPDATE' AND (OLD.id_nota_credito, OLD.id_tenant) IS DISTINCT FROM (NEW.id_nota_credito, NEW.id_tenant)) THEN
                    PERFORM fn_aplicaciones_nota_credito_exigir_nota(OLD.id_nota_credito, OLD.id_tenant);
                END IF;
                RETURN NULL;
            END
            $fn$;

            CREATE FUNCTION fn_aplicaciones_nota_credito_validar_compra_desde_aplicacion() RETURNS trigger
            LANGUAGE plpgsql AS $fn$
            BEGIN
                IF TG_OP <> 'DELETE' THEN
                    PERFORM fn_aplicaciones_pago_exigir_compra(NEW.id_comprobante_compra, NEW.id_tenant);
                END IF;
                IF TG_OP = 'DELETE'
                   OR (TG_OP = 'UPDATE'
                       AND (OLD.id_comprobante_compra, OLD.id_tenant) IS DISTINCT FROM (NEW.id_comprobante_compra, NEW.id_tenant)) THEN
                    PERFORM fn_aplicaciones_pago_exigir_compra(OLD.id_comprobante_compra, OLD.id_tenant);
                END IF;
                RETURN NULL;
            END
            $fn$;

            CREATE FUNCTION fn_aplicaciones_nota_credito_validar_desde_compra() RETURNS trigger
            LANGUAGE plpgsql AS $fn$
            BEGIN
                PERFORM fn_aplicaciones_nota_credito_exigir_nota(NEW.id_comprobante_compra, NEW.id_tenant);
                PERFORM fn_aplicaciones_pago_exigir_compra(NEW.id_comprobante_compra, NEW.id_tenant);
                RETURN NULL;
            END
            $fn$;

            CREATE CONSTRAINT TRIGGER tg_aplicaciones_nota_credito_no_excede_nota
                AFTER INSERT OR UPDATE OR DELETE ON aplicaciones_nota_credito_compra
                DEFERRABLE INITIALLY DEFERRED
                FOR EACH ROW EXECUTE FUNCTION fn_aplicaciones_nota_credito_validar_nota_desde_aplicacion();

            CREATE CONSTRAINT TRIGGER tg_aplicaciones_nota_credito_no_excede_compra
                AFTER INSERT OR UPDATE OR DELETE ON aplicaciones_nota_credito_compra
                DEFERRABLE INITIALLY DEFERRED
                FOR EACH ROW EXECUTE FUNCTION fn_aplicaciones_nota_credito_validar_compra_desde_aplicacion();

            CREATE CONSTRAINT TRIGGER tg_comprobantes_compra_admiten_aplicaciones_de_nota
                AFTER UPDATE OF total, estado, id_proveedor, id_tipo_comprobante ON comprobantes_compra
                DEFERRABLE INITIALLY DEFERRED
                FOR EACH ROW
                WHEN (OLD.total IS DISTINCT FROM NEW.total OR OLD.estado IS DISTINCT FROM NEW.estado
                      OR OLD.id_proveedor IS DISTINCT FROM NEW.id_proveedor
                      OR OLD.id_tipo_comprobante IS DISTINCT FROM NEW.id_tipo_comprobante)
                EXECUTE FUNCTION fn_aplicaciones_nota_credito_validar_desde_compra();
            """;

        /// <summary>Quita los triggers y las funciones nuevas y restituye <c>fn_aplicaciones_pago_exigir_compra</c> tal cual
        /// la dejó <c>AplicacionesEntreEmpresas</c> (sin sumar notas).</summary>
        public const string SqlDeBajaDeLosTriggers =
            """
            DROP TRIGGER IF EXISTS tg_comprobantes_compra_admiten_aplicaciones_de_nota ON comprobantes_compra;
            DROP TRIGGER IF EXISTS tg_aplicaciones_nota_credito_no_excede_compra ON aplicaciones_nota_credito_compra;
            DROP TRIGGER IF EXISTS tg_aplicaciones_nota_credito_no_excede_nota ON aplicaciones_nota_credito_compra;
            DROP FUNCTION IF EXISTS fn_aplicaciones_nota_credito_validar_desde_compra();
            DROP FUNCTION IF EXISTS fn_aplicaciones_nota_credito_validar_compra_desde_aplicacion();
            DROP FUNCTION IF EXISTS fn_aplicaciones_nota_credito_validar_nota_desde_aplicacion();
            DROP FUNCTION IF EXISTS fn_aplicaciones_nota_credito_exigir_nota(integer, integer);
            """;
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "aplicaciones_nota_credito_compra",
                columns: table => new
                {
                    id_aplicacion_nota_credito_compra = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    id_nota_credito = table.Column<int>(type: "integer", nullable: false),
                    id_comprobante_compra = table.Column<int>(type: "integer", nullable: false),
                    importe = table.Column<decimal>(type: "numeric(14,2)", nullable: false),
                    origen = table.Column<string>(type: "text", nullable: false),
                    id_empleado = table.Column<int>(type: "integer", nullable: false),
                    fecha = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    id_tenant = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_aplicaciones_nota_credito_compra", x => x.id_aplicacion_nota_credito_compra);
                    table.CheckConstraint("ck_aplicaciones_nota_credito_compra_comprobantes_distintos", "id_nota_credito <> id_comprobante_compra");
                    table.CheckConstraint("ck_aplicaciones_nota_credito_compra_importe_positivo", "importe > 0");
                    table.CheckConstraint("ck_aplicaciones_nota_credito_compra_origen", "origen IN ('manual', 'automatica')");
                    table.ForeignKey(
                        name: "fk_aplicaciones_nota_credito_compra_compra",
                        columns: x => new { x.id_comprobante_compra, x.id_tenant },
                        principalTable: "comprobantes_compra",
                        principalColumns: new[] { "id_comprobante_compra", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_aplicaciones_nota_credito_compra_empleado",
                        column: x => x.id_empleado,
                        principalTable: "usuarios",
                        principalColumn: "id_usuario",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_aplicaciones_nota_credito_compra_nota",
                        columns: x => new { x.id_nota_credito, x.id_tenant },
                        principalTable: "comprobantes_compra",
                        principalColumns: new[] { "id_comprobante_compra", "id_tenant" },
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "fk_aplicaciones_nota_credito_compra_tenant",
                        column: x => x.id_tenant,
                        principalTable: "tenants",
                        principalColumn: "id_tenant",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_aplicaciones_nota_credito_compra_compra",
                table: "aplicaciones_nota_credito_compra",
                columns: new[] { "id_comprobante_compra", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_aplicaciones_nota_credito_compra_empleado",
                table: "aplicaciones_nota_credito_compra",
                column: "id_empleado");

            migrationBuilder.CreateIndex(
                name: "ix_aplicaciones_nota_credito_compra_nota",
                table: "aplicaciones_nota_credito_compra",
                columns: new[] { "id_nota_credito", "id_tenant" });

            migrationBuilder.CreateIndex(
                name: "ix_aplicaciones_nota_credito_compra_tenant",
                table: "aplicaciones_nota_credito_compra",
                column: "id_tenant");

            migrationBuilder.CreateIndex(
                name: "ux_aplicaciones_nota_credito_compra_par",
                table: "aplicaciones_nota_credito_compra",
                columns: new[] { "id_nota_credito", "id_comprobante_compra", "id_tenant" },
                unique: true,
                filter: "deleted_at IS NULL");

            migrationBuilder.HabilitarRlsDeTenant("aplicaciones_nota_credito_compra");

            migrationBuilder.Sql(SqlDeLosTriggers);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(SqlDeBajaDeLosTriggers);
            migrationBuilder.Sql(AplicacionesEntreEmpresas.SqlDeLaFuncionSinEmpresa);

            migrationBuilder.DropTable(
                name: "aplicaciones_nota_credito_compra");
        }
    }
}
