using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Ways.Domain.Articulos;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Clientes;
using Ways.Domain.Compras;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Fiscal;
using Ways.Domain.Organizacion;
using Ways.Domain.Pagos;
using Ways.Domain.Plantel;
using Ways.Domain.Stock;
using Ways.Domain.Usuarios;
using Ways.Domain.Ventas;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;
using Ways.Infrastructure.Persistencia.Migraciones;

namespace Ways.IntegrationTests;

/// <summary>
/// La migración <c>OrdenesDeCompraLineasDeCompra</c> sobre una base AISLADA con líneas de orden del esquema anterior, sembradas
/// por SQL crudo (las FKs se desactivan: lo que se prueba es el mapeo de las columnas nuevas, no la integridad referencial).
///
/// Dos pruebas. La primera corre la migración real (dueño de la base): la línea de un artículo toma su alícuota de IVA y el
/// porcentaje congelado, la que no tiene artículo en el catálogo toma el 21%, las demás columnas nuevas quedan en su valor neutro, y
/// Down y Up de nuevo siguen andando. La segunda corre el bloque de datos sobre <c>ways_app</c> (NOSUPERUSER NOBYPASSRLS, sin
/// interceptor de tenant): sin su primera línea (<c>SET LOCAL app.acceso = 'plataforma'</c>) no toca ninguna fila.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class OrdenesDeCompraLineasDeCompraMigracionTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string MigracionAnterior = "20261206233740_OrdenesDeCompraSinBorrador";
    private const string MigracionAnteriorALotes = "20261207003751_OrdenesDeCompraLineasDeCompra";
    private const string MigracionDeLotes = "20261207030610_OrdenesDeCompraRecurrentes";
    private const string PrefijoDelGuc = "SET LOCAL app.acceso = 'plataforma';";

    private static readonly DateTimeOffset Dia1 = new(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);

    private sealed record Sembrado(long Iva105, long Iva21, long ConArticulo, long SinArticulo);

    [Fact]
    public async Task CadaLineaTomaLaAlicuotaDeSuArticuloOElVeintiunoPorCientoYConservaSusDatos()
    {
        await using var entorno = await EntornoAislado.CrearAsync(fixture);
        await using var owner = new NpgsqlConnection(entorno.CadenaOwner);
        await owner.OpenAsync();

        await entorno.MigrarAsync(MigracionAnterior);
        var s = await SembrarAsync(owner);

        await entorno.MigrarAsync();

        Assert.Equal((s.Iva105, 10.5m), await AlicuotaDe(owner, s.ConArticulo));
        Assert.Equal((s.Iva21, 21m), await AlicuotaDe(owner, s.SinArticulo));
        Assert.Equal(
            (7m, 12.5m, 0m),
            await Fila<(decimal, decimal, decimal)>(
                owner, "SELECT cantidad_pedida, costo_unitario_estimado, descuento_porcentaje FROM items_orden_compra WHERE id_item = $1",
                s.ConArticulo));
        Assert.Equal(
            0L,
            await Escalar<long>(
                owner, "SELECT count(*) FROM items_orden_compra WHERE bultos IS NOT NULL OR unidades_por_bulto IS NOT NULL"));
        Assert.Equal(
            "YES",
            await Escalar<string>(
                owner,
                "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'items_orden_compra' AND column_name = 'id_articulo'"));
        Assert.Equal(
            3L,
            await Escalar<long>(
                owner,
                "SELECT count(*) FROM pg_constraint WHERE conname IN ('ck_items_orden_compra_descuento_porcentaje', " +
                "'ck_items_orden_compra_bultos_no_negativos', 'ck_items_orden_compra_concepto_sin_bultos')"));

        // Down y Up de nuevo: el esquema vuelve a ser migrable y el mapeo se repite.
        await entorno.MigrarAsync(MigracionAnterior);
        await entorno.MigrarAsync();
        Assert.Equal((s.Iva105, 10.5m), await AlicuotaDe(owner, s.ConArticulo));
    }

    [Fact]
    public async Task ElDownSeNiegaAPerderLineasPorConcepto()
    {
        await using var entorno = await EntornoAislado.CrearAsync(fixture);
        await using var owner = new NpgsqlConnection(entorno.CadenaOwner);
        await owner.OpenAsync();

        await entorno.MigrarAsync(MigracionAnterior);
        var s = await SembrarAsync(owner);
        await entorno.MigrarAsync();
        await Ejecutar(owner, "ALTER TABLE items_orden_compra DISABLE TRIGGER ALL; UPDATE items_orden_compra SET id_articulo = NULL WHERE id_item = " + s.SinArticulo);

        var error = await Assert.ThrowsAnyAsync<Exception>(() => entorno.MigrarAsync(MigracionAnterior));

        Assert.Contains("líneas por concepto", error.ToString());
    }

    /// <summary>Mutation-proof (rls-migration-backfills): sin <c>SET LOCAL app.acceso = 'plataforma'</c> el bloque de datos no
    /// toca ninguna fila bajo <c>ways_app</c> y no revienta; con él, completa las dos columnas.</summary>
    [Fact]
    public async Task ElBloqueDeDatosSoloAlcanzaLasFilasEnModoPlataformaBajoWaysApp()
    {
        await using var entorno = await EntornoAislado.CrearAsync(fixture);
        await using var owner = new NpgsqlConnection(entorno.CadenaOwner);
        await owner.OpenAsync();

        await entorno.MigrarAsync(MigracionAnterior);
        var s = await SembrarAsync(owner);
        await entorno.MigrarAsync();

        // Se devuelve el esquema al estado en que el bloque de datos corre: las dos columnas existen y están vacías.
        await Ejecutar(
            owner,
            """
            ALTER TABLE items_orden_compra ALTER COLUMN id_alicuota_iva DROP NOT NULL;
            ALTER TABLE items_orden_compra ALTER COLUMN porcentaje_iva DROP NOT NULL;
            UPDATE items_orden_compra SET id_alicuota_iva = NULL, porcentaje_iva = NULL;
            GRANT USAGE ON SCHEMA public TO ways_app;
            GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ways_app;
            """);

        Assert.Contains(PrefijoDelGuc, OrdenesDeCompraLineasDeCompra.BackfillDeAlicuotas);
        var sinGuc = OrdenesDeCompraLineasDeCompra.BackfillDeAlicuotas.Replace(PrefijoDelGuc, string.Empty);

        await using (var app = new NpgsqlConnection(entorno.CadenaApp))
        {
            await app.OpenAsync();
            await Ejecutar(app, sinGuc);
        }

        Assert.Equal(
            2L, await Escalar<long>(owner, "SELECT count(*) FROM items_orden_compra WHERE id_alicuota_iva IS NULL"));

        await using (var app = new NpgsqlConnection(entorno.CadenaApp))
        {
            await app.OpenAsync();
            await Ejecutar(app, OrdenesDeCompraLineasDeCompra.BackfillDeAlicuotas);
        }

        Assert.Equal(
            0L, await Escalar<long>(owner, "SELECT count(*) FROM items_orden_compra WHERE id_alicuota_iva IS NULL OR porcentaje_iva IS NULL"));
        Assert.Equal((s.Iva105, 10.5m), await AlicuotaDe(owner, s.ConArticulo));
        Assert.Equal((s.Iva21, 21m), await AlicuotaDe(owner, s.SinArticulo));
    }

    /// <summary>Migración <c>OrdenesDeCompraRecurrentes</c>: aditiva y sin backfill. Una orden que ya existía queda sin lote, la tabla
    /// nueva nace con RLS forzado y su política, las dos CHECKs y la FK compuesta sin cascada, y Down y Up de nuevo siguen andando.</summary>
    [Fact]
    public async Task LaMigracionDeLotesDejaLasOrdenesViejasSinLoteYCreaLaTablaConRlsChecksYFk()
    {
        await using var entorno = await EntornoAislado.CrearAsync(fixture);
        await using var owner = new NpgsqlConnection(entorno.CadenaOwner);
        await owner.OpenAsync();

        await entorno.MigrarAsync(MigracionAnteriorALotes);
        await Ejecutar(owner, "ALTER TABLE ordenes_compra DISABLE TRIGGER ALL;");
        var orden = await Insertar(
            owner, "ordenes_compra",
            new()
            {
                ["id_tenant"] = 1, ["id_punto_venta"] = 10, ["id_proveedor"] = 1, ["id_empleado"] = 1, ["numero"] = 1L,
                ["fecha_emision"] = Dia1, ["estado"] = new Enumerado("pendiente", "estado_orden_compra"),
                ["created_at"] = Dia1, ["updated_at"] = Dia1
            },
            "id_orden_compra");

        await entorno.MigrarAsync();

        async Task VerificarAsync()
        {
            Assert.Equal(
                1L, await Escalar<long>(owner, "SELECT count(*) FROM ordenes_compra WHERE id_orden_compra = $1 AND id_orden_compra_recurrente IS NULL", orden));
            Assert.Equal(
                (true, true),
                await TuplaAsync(owner, "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'ordenes_compra_recurrentes'"));
            Assert.True(
                await Escalar<long>(owner, "SELECT count(*) FROM pg_policies WHERE tablename = 'ordenes_compra_recurrentes'") >= 1);
            Assert.Equal(
                2L,
                await Escalar<long>(
                    owner,
                    "SELECT count(*) FROM pg_constraint WHERE contype = 'c' AND conname IN " +
                    "('ck_ordenes_compra_recurrentes_dias', 'ck_ordenes_compra_recurrentes_rango')"));
            Assert.Equal(
                "r",
                await Escalar<string>(
                    owner, "SELECT confdeltype::text FROM pg_constraint WHERE conname = 'fk_ordenes_compra_orden_compra_recurrente'"));
        }

        await VerificarAsync();

        await entorno.MigrarAsync(MigracionAnteriorALotes);
        Assert.Equal(
            0L, await Escalar<long>(owner, "SELECT count(*) FROM information_schema.tables WHERE table_name = 'ordenes_compra_recurrentes'"));
        await entorno.MigrarAsync();
        await VerificarAsync();
    }

    /// <summary>Migración <c>OrdenesDeCompraRecurrentesIdempotencia</c>: aditiva y sin backfill. Un lote anterior queda con clave y
    /// huella NULL, dos de ellos conviven bajo el índice único y Down y Up de nuevo siguen andando.</summary>
    [Fact]
    public async Task LaMigracionDeIdempotenciaDejaLosLotesViejosSinClaveYCreaElIndiceUnico()
    {
        await using var entorno = await EntornoAislado.CrearAsync(fixture);
        await using var owner = new NpgsqlConnection(entorno.CadenaOwner);
        await owner.OpenAsync();

        await entorno.MigrarAsync(MigracionDeLotes);
        await Ejecutar(owner, "ALTER TABLE ordenes_compra_recurrentes DISABLE TRIGGER ALL;");
        for (var i = 0; i < 2; i++)
        {
            await Insertar(
                owner, "ordenes_compra_recurrentes",
                new()
                {
                    ["id_tenant"] = 1, ["id_punto_venta"] = 10, ["id_proveedor"] = 1, ["id_empleado"] = 1,
                    ["desde"] = new DateOnly(2030, 1, 1), ["hasta"] = new DateOnly(2030, 1, 2), ["dias_semana"] = (short)1,
                    ["created_at"] = Dia1, ["updated_at"] = Dia1
                },
                "id_orden_compra_recurrente");
        }

        await entorno.MigrarAsync();

        async Task VerificarAsync()
        {
            Assert.Equal(
                2L, await Escalar<long>(
                    owner,
                    "SELECT count(*) FROM ordenes_compra_recurrentes WHERE clave_de_idempotencia IS NULL AND huella_de_solicitud IS NULL"));
            Assert.Equal(
                1L, await Escalar<long>(
                    owner,
                    "SELECT count(*) FROM pg_indexes WHERE indexname = 'ux_ordenes_compra_recurrentes_clave' AND indexdef LIKE 'CREATE UNIQUE INDEX%'"));
        }

        await VerificarAsync();

        await entorno.MigrarAsync(MigracionDeLotes);
        Assert.Equal(
            0L, await Escalar<long>(
                owner, "SELECT count(*) FROM information_schema.columns WHERE table_name = 'ordenes_compra_recurrentes' AND column_name = 'clave_de_idempotencia'"));
        await entorno.MigrarAsync();
        await VerificarAsync();
    }

    private static async Task<(bool, bool)> TuplaAsync(NpgsqlConnection conexion, string sql)
    {
        await using var comando = conexion.CreateCommand();
        comando.CommandText = sql;
        await using var lector = await comando.ExecuteReaderAsync();
        await lector.ReadAsync();
        return (lector.GetBoolean(0), lector.GetBoolean(1));
    }

    // ---- sembrado -------------------------------------------------------------------------------------

    private static async Task<Sembrado> SembrarAsync(NpgsqlConnection owner)
    {
        await Ejecutar(
            owner,
            "ALTER TABLE ordenes_compra DISABLE TRIGGER ALL; ALTER TABLE items_orden_compra DISABLE TRIGGER ALL; " +
            "ALTER TABLE articulos DISABLE TRIGGER ALL;");

        var iva105 = await Insertar(owner, "alicuotas_iva", new() { ["nombre"] = "10.5%", ["porcentaje"] = 10.5m }, "id_alicuota_iva");
        var iva21 = await Insertar(owner, "alicuotas_iva", new() { ["nombre"] = "21%", ["porcentaje"] = 21m }, "id_alicuota_iva");
        var articulo = await Insertar(
            owner, "articulos", new() { ["id_tenant"] = 1, ["id_alicuota_iva"] = (int)iva105 }, "id_articulo");

        var orden = await Insertar(
            owner, "ordenes_compra",
            new()
            {
                ["id_tenant"] = 1, ["id_punto_venta"] = 10, ["id_proveedor"] = 1, ["id_empleado"] = 1, ["numero"] = 1L,
                ["fecha_emision"] = Dia1, ["estado"] = new Enumerado("pendiente", "estado_orden_compra"),
                ["created_at"] = Dia1, ["updated_at"] = Dia1
            },
            "id_orden_compra");

        var conArticulo = await Insertar(
            owner, "items_orden_compra",
            new()
            {
                ["id_tenant"] = 1, ["id_orden_compra"] = (int)orden, ["orden"] = 1, ["id_articulo"] = (int)articulo,
                ["descripcion"] = "con artículo", ["cantidad_pedida"] = 7m, ["costo_unitario_estimado"] = 12.5m,
                ["created_at"] = Dia1, ["updated_at"] = Dia1
            },
            "id_item");

        // Un artículo que el catálogo no tiene (la FK está desactivada): no hay alícuota de la que partir.
        var sinArticulo = await Insertar(
            owner, "items_orden_compra",
            new()
            {
                ["id_tenant"] = 1, ["id_orden_compra"] = (int)orden, ["orden"] = 2, ["id_articulo"] = 999_999,
                ["descripcion"] = "sin artículo", ["cantidad_pedida"] = 3m, ["costo_unitario_estimado"] = null,
                ["created_at"] = Dia1, ["updated_at"] = Dia1
            },
            "id_item");

        return new Sembrado(iva105, iva21, conArticulo, sinArticulo);
    }

    private static async Task<(long Id, decimal Porcentaje)> AlicuotaDe(NpgsqlConnection owner, long idItem)
    {
        await using var comando = owner.CreateCommand();
        comando.CommandText = "SELECT id_alicuota_iva, porcentaje_iva FROM items_orden_compra WHERE id_item = $1";
        comando.Parameters.Add(new NpgsqlParameter { Value = (int)idItem });
        await using var lector = await comando.ExecuteReaderAsync();
        await lector.ReadAsync();
        return (lector.GetInt32(0), lector.GetDecimal(1));
    }

    private static async Task<T> Fila<T>(NpgsqlConnection owner, string sql, long idItem)
        where T : struct, System.Runtime.CompilerServices.ITuple
    {
        await using var comando = owner.CreateCommand();
        comando.CommandText = sql;
        comando.Parameters.Add(new NpgsqlParameter { Value = (int)idItem });
        await using var lector = await comando.ExecuteReaderAsync();
        await lector.ReadAsync();
        return (T)(object)(lector.GetDecimal(0), lector.GetDecimal(1), lector.GetDecimal(2));
    }

    private sealed record Enumerado(string Valor, string Tipo);

    /// <summary>Inserta una fila completando con un valor neutro toda columna NOT NULL sin default que no se haya dado: lo que
    /// importa de cada tabla son sus pocas columnas de la prueba, no el resto de su esquema.</summary>
    private static async Task<long> Insertar(
        NpgsqlConnection owner, string tabla, Dictionary<string, object?> valores, string? columnaId = null)
    {
        var requeridas = new List<(string Nombre, string Tipo, string Udt)>();
        await using (var consulta = owner.CreateCommand())
        {
            consulta.CommandText =
                "SELECT column_name, data_type, udt_name FROM information_schema.columns " +
                "WHERE table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO' " +
                "AND is_generated = 'NEVER'";
            consulta.Parameters.Add(new NpgsqlParameter { Value = tabla });
            await using var lector = await consulta.ExecuteReaderAsync();
            while (await lector.ReadAsync())
            {
                requeridas.Add((lector.GetString(0), lector.GetString(1), lector.GetString(2)));
            }
        }

        var columnas = new List<string>();
        var marcadores = new List<string>();
        var parametros = new List<object?>();

        void Agregar(string columna, object? valor, string? tipoEnum = null)
        {
            columnas.Add(columna);
            parametros.Add(valor ?? DBNull.Value);
            marcadores.Add(tipoEnum is null ? $"${parametros.Count}" : $"${parametros.Count}::{tipoEnum}");
        }

        foreach (var (clave, valor) in valores)
        {
            if (valor is Enumerado e)
            {
                Agregar(clave, e.Valor, e.Tipo);
            }
            else
            {
                Agregar(clave, valor);
            }
        }

        foreach (var (nombre, tipo, udt) in requeridas.Where(r => !valores.ContainsKey(r.Nombre)))
        {
            switch (tipo)
            {
                case "integer": Agregar(nombre, 1); break;
                case "smallint": Agregar(nombre, (short)1); break;
                case "bigint": Agregar(nombre, 1L); break;
                case "numeric": Agregar(nombre, 0m); break;
                case "boolean": Agregar(nombre, false); break;
                case "text":
                case "character varying":
                case "USER-DEFINED" when udt == "citext": Agregar(nombre, "x"); break;
                case "timestamp with time zone": Agregar(nombre, Dia1); break;
                case "date": Agregar(nombre, DateOnly.FromDateTime(Dia1.Date)); break;
                case "USER-DEFINED":
                    var etiqueta = await EscalarSinParametros<string>(
                        owner,
                        $"SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = '{udt}' " +
                        "ORDER BY e.enumsortorder LIMIT 1");
                    Agregar(nombre, etiqueta, udt);
                    break;
                default:
                    throw new InvalidOperationException($"Sin valor neutro para {tabla}.{nombre} ({tipo}).");
            }
        }

        await using var insertar = owner.CreateCommand();
        insertar.CommandText =
            $"INSERT INTO {tabla} ({string.Join(", ", columnas)}) VALUES ({string.Join(", ", marcadores)})" +
            (columnaId is null ? string.Empty : $" RETURNING {columnaId}");
        foreach (var p in parametros)
        {
            insertar.Parameters.Add(new NpgsqlParameter { Value = p });
        }

        var resultado = await insertar.ExecuteScalarAsync();
        return resultado is null or DBNull ? 0L : Convert.ToInt64(resultado);
    }

    private static async Task Ejecutar(NpgsqlConnection conexion, string sql)
    {
        await using var comando = conexion.CreateCommand();
        comando.CommandText = sql;
        await comando.ExecuteNonQueryAsync();
    }

    private static Task<T> EscalarSinParametros<T>(NpgsqlConnection conexion, string sql) => Escalar<T>(conexion, sql);

    private static async Task<T> Escalar<T>(NpgsqlConnection conexion, string sql, params object?[] parametros)
    {
        await using var comando = conexion.CreateCommand();
        comando.CommandText = sql;
        foreach (var valor in parametros)
        {
            comando.Parameters.Add(new NpgsqlParameter { Value = valor is long l && l is <= int.MaxValue ? (int)l : valor ?? DBNull.Value });
        }

        var resultado = await comando.ExecuteScalarAsync();
        return resultado is null or DBNull ? default! : (T)resultado;
    }

    /// <summary>Una base propia, migrada hasta el último estado, que se descarta al final.</summary>
    private sealed class EntornoAislado : IAsyncDisposable
    {
        private readonly string _cadenaAdmin;
        private readonly string _nombreBase;

        private EntornoAislado(string cadenaAdmin, string nombreBase, string cadenaOwner, string cadenaApp)
        {
            _cadenaAdmin = cadenaAdmin;
            _nombreBase = nombreBase;
            CadenaOwner = cadenaOwner;
            CadenaApp = cadenaApp;
        }

        public string CadenaOwner { get; }

        public string CadenaApp { get; }

        public static async Task<EntornoAislado> CrearAsync(WaysApiFixture fixture)
        {
            var nombreBase = $"ways_oc_lineas_{Guid.NewGuid():N}";
            var cadenaAdmin = new NpgsqlConnectionStringBuilder(fixture.OwnerConnectionString) { Database = "postgres" }
                .ConnectionString;
            var entorno = new EntornoAislado(
                cadenaAdmin,
                nombreBase,
                new NpgsqlConnectionStringBuilder(fixture.OwnerConnectionString) { Database = nombreBase }.ConnectionString,
                new NpgsqlConnectionStringBuilder(fixture.AppConnectionString) { Database = nombreBase }.ConnectionString);

            await using (var admin = new NpgsqlConnection(cadenaAdmin))
            {
                await admin.OpenAsync();
                await using var crear = admin.CreateCommand();
                crear.CommandText = $"CREATE DATABASE \"{nombreBase}\"";
                await crear.ExecuteNonQueryAsync();
            }

            return entorno;
        }

        /// <summary>Migra hasta <paramref name="destino"/>, o hasta la última migración si es <c>null</c>.</summary>
        public async Task MigrarAsync(string? destino = null)
        {
            await using var contexto = new WaysDbContext(ConstruirOpciones(CadenaOwner), TenantActualFijo.Plataforma);
            var migrador = contexto.Database.GetInfrastructure().GetRequiredService<IMigrator>();
            await migrador.MigrateAsync(destino);
        }

        public async ValueTask DisposeAsync()
        {
            NpgsqlConnection.ClearAllPools();
            await using var admin = new NpgsqlConnection(_cadenaAdmin);
            await admin.OpenAsync();
            await using var dropear = admin.CreateCommand();
            dropear.CommandText = $"DROP DATABASE IF EXISTS \"{_nombreBase}\" WITH (FORCE)";
            await dropear.ExecuteNonQueryAsync();
        }

        private static DbContextOptions<WaysDbContext> ConstruirOpciones(string cadena) =>
            new DbContextOptionsBuilder<WaysDbContext>()
                .UseNpgsql(cadena, npgsql =>
                {
                    npgsql.MapEnum<EstadoUsuario>("estado_usuario");
                    npgsql.MapEnum<EstadoTenant>("estado_tenant");
                    npgsql.MapEnum<ComportamientoMedioPago>("comportamiento_medio_pago");
                    npgsql.MapEnum<ClaseComprobante>("clase_comprobante");
                    npgsql.MapEnum<TipoDocumento>("tipo_documento");
                    npgsql.MapEnum<ModoLista>("modo_lista");
                    npgsql.MapEnum<UnidadVenta>("unidad_venta");
                    npgsql.MapEnum<EstadoComprobante>("estado_comprobante");
                    npgsql.MapEnum<MotivoStock>("motivo_stock");
                    npgsql.MapEnum<TipoMovimientoCc>("tipo_movimiento_cc");
                    npgsql.MapEnum<EstadoTurno>("estado_turno");
                    npgsql.MapEnum<TipoMovimientoCaja>("tipo_movimiento_caja");
                    npgsql.MapEnum<TipoMovimientoTesoreria>("tipo_movimiento_tesoreria");
                    npgsql.MapEnum<CategoriaPago>("categoria_pago");
                    npgsql.MapEnum<EstadoCompra>("estado_compra");
                    npgsql.MapEnum<OrigenCompra>("origen_compra");
                    npgsql.MapEnum<TipoMovimientoCcProveedor>("tipo_movimiento_cc_proveedor");
                    npgsql.MapEnum<TipoMovimientoPersonal>("tipo_movimiento_personal");
                    npgsql.MapEnum<TipoMovimientoCuenta>("tipo_movimiento_cuenta");
                    npgsql.MapEnum<EstadoOrdenCompra>("estado_orden_compra");
                    npgsql.MapEnum<EstadoPresupuesto>("estado_presupuesto");
                    npgsql.MapEnum<EstadoRemito>("estado_remito");
                    npgsql.MapEnum<ResultadoFiscal>("resultado_fiscal");
                    npgsql.MapEnum<AmbienteFiscal>("ambiente_fiscal");
                    npgsql.MapEnum<MotivoDeFacturacion>("motivo_facturacion");
                    npgsql.MapEnum<EstadoFacturacionDeVenta>("estado_facturacion_venta");
                    npgsql.MapEnum<ModoPuntoVenta>("modo_punto_venta");
                    npgsql.MapEnum<OrigenFondosPago>("origen_fondos_pago");
                    npgsql.MapEnum<OrigenAplicacionPago>("origen_aplicacion_pago");
                    npgsql.MapEnum<OrigenAplicacionCobro>("origen_aplicacion_cobro");
                })
                .ConfigureWarnings(w => w.Ignore(RelationalEventId.PendingModelChangesWarning))
                .Options;
    }
}
