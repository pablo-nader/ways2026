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
/// La migración <c>OrdenesDeCompraSinBorrador</c> sobre una base AISLADA con órdenes en todos los estados del modelo anterior,
/// sembradas por SQL crudo (las FKs se desactivan con <c>session_replication_role</c>: lo que se prueba son los estados y la
/// numeración, no la integridad referencial).
///
/// Dos pruebas. La primera corre la migración real (dueño de la base) y verifica el mapeo de cada estado, la numeración de los
/// borradores en orden de creación por punto de venta con el contador de la serie 'OC', y el caso de 2+ compras ligadas
/// (todas las ligaduras se conservan); además ejerce Down y Up de nuevo. La segunda corre el bloque de datos de la migración
/// sobre <c>ways_app</c> (NOSUPERUSER NOBYPASSRLS, sin interceptor de tenant): sin su primera línea
/// (<c>SET LOCAL app.acceso = 'plataforma'</c>) no toca ninguna fila.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class OrdenesDeCompraSinBorradorMigracionTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string MigracionAnterior = "20261205222418_ProveedoresPedidosYEntregas";
    private const string PrefijoDelGuc = "SET LOCAL app.acceso = 'plataforma';";

    private static readonly DateTimeOffset Dia1 = new(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);

    private sealed record Sembrado(
        long Borrador1, long Borrador2, long BorradorOtroPv, long BorradorDeBaja, long Enviada, long RecibidaParcial,
        long CerradaCubierta, long CerradaSinCubrir, long CerradaCubiertaPorDos, long CerradaSinCubrirPorDos,
        long CerradaConBorradorLigado, long CerradaSinCompras, long CerradaSinItems, long Anulada);

    [Fact]
    public async Task ElMapeoDeEstadosLaNumeracionDeBorradoresYLasDosCompras()
    {
        await using var entorno = await EntornoAislado.CrearAsync(fixture);
        await using var owner = new NpgsqlConnection(entorno.CadenaOwner);
        await owner.OpenAsync();

        await entorno.MigrarAsync(MigracionAnterior);
        await SinIntegridadReferencialAsync(owner);
        var s = await SembrarAsync(owner);

        await entorno.MigrarAsync();

        Assert.Equal("pendiente", await EstadoDe(owner, s.Borrador1));
        Assert.Equal("pendiente", await EstadoDe(owner, s.Borrador2));
        Assert.Equal("pendiente", await EstadoDe(owner, s.BorradorOtroPv));
        Assert.Equal("anulada", await EstadoDe(owner, s.BorradorDeBaja));
        Assert.Equal("pendiente", await EstadoDe(owner, s.Enviada));
        Assert.Equal("parcial", await EstadoDe(owner, s.RecibidaParcial));
        Assert.Equal("recibida", await EstadoDe(owner, s.CerradaCubierta));
        Assert.Equal("parcial", await EstadoDe(owner, s.CerradaSinCubrir));
        Assert.Equal("recibida", await EstadoDe(owner, s.CerradaCubiertaPorDos));
        Assert.Equal("parcial", await EstadoDe(owner, s.CerradaSinCubrirPorDos));

        // Sin compra confirmada con mercadería recibida el libro diría pendiente: un parcial sería un estado muerto.
        Assert.Equal("pendiente", await EstadoDe(owner, s.CerradaConBorradorLigado));
        Assert.Equal("pendiente", await EstadoDe(owner, s.CerradaSinCompras));
        Assert.Equal("pendiente", await EstadoDe(owner, s.CerradaSinItems));
        Assert.Equal("anulada", await EstadoDe(owner, s.Anulada));

        // Los borradores se numeran en orden de creación, por punto de venta, a continuación del contador de la serie 'OC'.
        Assert.Equal(10L, await NumeroDe(owner, s.Borrador1));
        Assert.Equal(11L, await NumeroDe(owner, s.Borrador2));
        Assert.Equal(1L, await NumeroDe(owner, s.BorradorOtroPv));
        Assert.Null(await NumeroDe(owner, s.BorradorDeBaja));
        Assert.Equal(12L, await Contador(owner, puntoVenta: 10));
        Assert.Equal(2L, await Contador(owner, puntoVenta: 11));

        // Las órdenes que ya tenían número lo conservan.
        Assert.Equal(7L, await NumeroDe(owner, s.Enviada));
        Assert.Equal(8L, await NumeroDe(owner, s.RecibidaParcial));

        // Con dos compras ligadas se conservan las dos ligaduras.
        Assert.Equal(2L, await Escalar<long>(owner, "SELECT count(*) FROM comprobantes_compra WHERE id_orden_compra = $1", s.CerradaCubiertaPorDos));
        Assert.Equal(2L, await Escalar<long>(owner, "SELECT count(*) FROM comprobantes_compra WHERE id_orden_compra = $1", s.CerradaSinCubrirPorDos));

        Assert.Equal(
            0L,
            await Escalar<long>(
                owner,
                "SELECT count(*) FROM information_schema.columns WHERE table_name = 'ordenes_compra' " +
                "AND column_name IN ('fecha_envio', 'fecha_cierre', 'id_empleado_cierre')"));
        Assert.Equal(
            "pendiente,parcial,recibida,anulada",
            await Escalar<string>(
                owner,
                "SELECT string_agg(enumlabel, ',' ORDER BY enumsortorder) FROM pg_enum e " +
                "JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'estado_orden_compra'"));

        // Down y Up de nuevo: el esquema vuelve a ser migrable.
        await entorno.MigrarAsync(MigracionAnterior);
        Assert.Equal("enviada", await EstadoDe(owner, s.Borrador1));
        await entorno.MigrarAsync();
        Assert.Equal("pendiente", await EstadoDe(owner, s.Borrador1));
    }

    /// <summary>Mutation-proof (rls-migration-backfills): sin <c>SET LOCAL app.acceso = 'plataforma'</c> el bloque de datos no
    /// toca ninguna fila bajo <c>ways_app</c> y no revienta; con él, mapea y numera.</summary>
    [Fact]
    public async Task ElBloqueDeDatosSoloAlcanzaLasFilasEnModoPlataformaBajoWaysApp()
    {
        await using var entorno = await EntornoAislado.CrearAsync(fixture);
        await using var owner = new NpgsqlConnection(entorno.CadenaOwner);
        await owner.OpenAsync();

        await entorno.MigrarAsync(MigracionAnterior);
        await SinIntegridadReferencialAsync(owner);
        var s = await SembrarAsync(owner);
        await Ejecutar(
            owner,
            """
            GRANT USAGE ON SCHEMA public TO ways_app;
            GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ways_app;
            ALTER TABLE ordenes_compra DROP CONSTRAINT ck_ordenes_compra_cierre;
            ALTER TABLE ordenes_compra DROP CONSTRAINT ck_ordenes_compra_envio_completo;
            """);
        await Ejecutar(owner, OrdenesDeCompraSinBorrador.EstadoComoTexto);

        Assert.Contains(PrefijoDelGuc, OrdenesDeCompraSinBorrador.MapeoDeEstadosYNumeracion);
        var sinGuc = OrdenesDeCompraSinBorrador.MapeoDeEstadosYNumeracion.Replace(PrefijoDelGuc, string.Empty);

        await using (var app = new NpgsqlConnection(entorno.CadenaApp))
        {
            await app.OpenAsync();
            await Ejecutar(app, sinGuc);
        }

        Assert.Equal("borrador", await EstadoDe(owner, s.Borrador1));
        Assert.Equal("cerrada", await EstadoDe(owner, s.CerradaCubierta));
        Assert.Null(await NumeroDe(owner, s.Borrador1));
        Assert.Equal(0L, await Escalar<long>(owner, "SELECT count(*) FROM numeraciones_comprobante WHERE id_punto_venta = 11"));

        await using (var app = new NpgsqlConnection(entorno.CadenaApp))
        {
            await app.OpenAsync();
            await Ejecutar(app, OrdenesDeCompraSinBorrador.MapeoDeEstadosYNumeracion);
        }

        Assert.Equal("pendiente", await EstadoDe(owner, s.Borrador1));
        Assert.Equal("recibida", await EstadoDe(owner, s.CerradaCubierta));
        Assert.Equal(10L, await NumeroDe(owner, s.Borrador1));
        Assert.Equal(12L, await Contador(owner, puntoVenta: 10));
    }

    /// <summary>Desactiva los triggers de FK de las tablas sembradas: el sembrado usa ids sueltos, y un UPDATE posterior dentro
    /// de la misma transacción de la migración volvería a verificar la FK de la fila (la sesión de la migración no es la de
    /// esta conexión, así que <c>session_replication_role</c> no alcanza).</summary>
    private static Task SinIntegridadReferencialAsync(NpgsqlConnection owner) =>
        Ejecutar(
            owner,
            "ALTER TABLE ordenes_compra DISABLE TRIGGER ALL; ALTER TABLE items_orden_compra DISABLE TRIGGER ALL; " +
            "ALTER TABLE comprobantes_compra DISABLE TRIGGER ALL; ALTER TABLE items_comprobante_compra DISABLE TRIGGER ALL; " +
            "ALTER TABLE numeraciones_comprobante DISABLE TRIGGER ALL;");

    // ---- sembrado -------------------------------------------------------------------------------------

    private static async Task<Sembrado> SembrarAsync(NpgsqlConnection owner)
    {
        // Las líneas existentes toman una alícuota de IVA al migrar al esquema siguiente: el catálogo no puede estar vacío.
        await Insertar(owner, "alicuotas_iva", new() { ["nombre"] = "21%", ["porcentaje"] = 21m }, "id_alicuota_iva");

        // Contador de la serie 'OC' del punto de venta 10: la próxima numeración es 10. El 11 no tiene contador.
        await Insertar(owner, "numeraciones_comprobante", new()
        {
            ["id_tenant"] = 1, ["id_punto_venta"] = 10, ["tipo_comprobante"] = "OC", ["proximo_numero"] = 10L
        });

        // Los borradores nacen en orden: la fecha de emisión (y el id) define el orden de numeración.
        var borrador1 = await Orden(owner, 10, "borrador", null, Dia1.AddHours(1));
        var borrador2 = await Orden(owner, 10, "borrador", null, Dia1.AddHours(2));
        var borradorOtroPv = await Orden(owner, 11, "borrador", null, Dia1.AddHours(3));
        var borradorDeBaja = await Orden(owner, 10, "borrador", null, Dia1.AddHours(4), eliminada: true);
        var enviada = await Orden(owner, 10, "enviada", 7, Dia1.AddHours(5));
        var parcial = await Orden(owner, 10, "recibida_parcial", 8, Dia1.AddHours(6));
        var anulada = await Orden(owner, 10, "anulada", 9, Dia1.AddHours(7));

        var cerradaCubierta = await Orden(owner, 10, "cerrada", 1, Dia1.AddHours(8));
        await Pedido(owner, cerradaCubierta, articulo: 1, cantidad: 10m);
        await Recepcion(owner, cerradaCubierta, "confirmada", (1, 10m));

        var cerradaSinCubrir = await Orden(owner, 10, "cerrada", 2, Dia1.AddHours(9));
        await Pedido(owner, cerradaSinCubrir, articulo: 1, cantidad: 10m);
        await Recepcion(owner, cerradaSinCubrir, "confirmada", (1, 4m));

        // Dos compras confirmadas: ninguna cubre sola, entre las dos sí.
        var cerradaCubiertaPorDos = await Orden(owner, 10, "cerrada", 3, Dia1.AddHours(10));
        await Pedido(owner, cerradaCubiertaPorDos, articulo: 1, cantidad: 10m);
        await Recepcion(owner, cerradaCubiertaPorDos, "confirmada", (1, 6m));
        await Recepcion(owner, cerradaCubiertaPorDos, "confirmada", (1, 4m));

        // Dos compras confirmadas que juntas tampoco alcanzan.
        var cerradaSinCubrirPorDos = await Orden(owner, 10, "cerrada", 4, Dia1.AddHours(11));
        await Pedido(owner, cerradaSinCubrirPorDos, articulo: 1, cantidad: 10m);
        await Recepcion(owner, cerradaSinCubrirPorDos, "confirmada", (1, 3m));
        await Recepcion(owner, cerradaSinCubrirPorDos, "confirmada", (1, 4m));

        // Solo una compra en borrador (no cuenta como recepción) cubriría todo: pendiente, como diría el libro.
        var cerradaConBorradorLigado = await Orden(owner, 10, "cerrada", 5, Dia1.AddHours(12));
        await Pedido(owner, cerradaConBorradorLigado, articulo: 1, cantidad: 10m);
        await Recepcion(owner, cerradaConBorradorLigado, "borrador", (1, 10m));

        // Cierre manual sin ninguna recepción.
        var cerradaSinCompras = await Orden(owner, 10, "cerrada", 6, Dia1.AddHours(13));
        await Pedido(owner, cerradaSinCompras, articulo: 1, cantidad: 10m);

        // Sin líneas y sin compras.
        var cerradaSinItems = await Orden(owner, 10, "cerrada", 12, Dia1.AddHours(14));

        return new Sembrado(
            borrador1, borrador2, borradorOtroPv, borradorDeBaja, enviada, parcial, cerradaCubierta, cerradaSinCubrir,
            cerradaCubiertaPorDos, cerradaSinCubrirPorDos, cerradaConBorradorLigado, cerradaSinCompras, cerradaSinItems, anulada);
    }

    private static async Task<long> Orden(
        NpgsqlConnection owner, int puntoVenta, string estado, long? numero, DateTimeOffset emision, bool eliminada = false)
    {
        // El modelo anterior exigía número y fecha de envío juntos, y fecha de cierre con el estado cerrada.
        var valores = new Dictionary<string, object?>
        {
            ["id_tenant"] = 1, ["id_punto_venta"] = puntoVenta, ["id_proveedor"] = 1, ["id_empleado"] = 1,
            ["numero"] = numero, ["fecha_emision"] = emision, ["fecha_envio"] = numero is null ? null : emision,
            ["fecha_cierre"] = estado == "cerrada" ? emision : null, ["estado"] = new Enumerado(estado, "estado_orden_compra"),
            ["created_at"] = emision, ["updated_at"] = emision, ["deleted_at"] = eliminada ? emision : null
        };
        return await Insertar(owner, "ordenes_compra", valores, "id_orden_compra");
    }

    private static Task<long> Pedido(NpgsqlConnection owner, long orden, int articulo, decimal cantidad) =>
        Insertar(owner, "items_orden_compra", new()
        {
            ["id_tenant"] = 1, ["id_orden_compra"] = (int)orden, ["orden"] = 1, ["id_articulo"] = articulo,
            ["descripcion"] = "pedido", ["cantidad_pedida"] = cantidad, ["created_at"] = Dia1, ["updated_at"] = Dia1
        }, "id_item");

    private static async Task Recepcion(
        NpgsqlConnection owner, long orden, string estado, params (int Articulo, decimal Cantidad)[] lineas)
    {
        var idCompra = await Insertar(owner, "comprobantes_compra", new()
        {
            ["id_tenant"] = 1, ["id_orden_compra"] = (int)orden, ["estado"] = new Enumerado(estado, "estado_compra"),
            ["numero_externo"] = $"0001-{Guid.NewGuid():N}"[..20], ["fecha_comprobante"] = DateOnly.FromDateTime(Dia1.Date),
            ["fecha_recepcion"] = Dia1, ["created_at"] = Dia1, ["updated_at"] = Dia1
        }, "id_comprobante_compra");

        var n = 1;
        foreach (var (articulo, cantidad) in lineas)
        {
            await Insertar(owner, "items_comprobante_compra", new()
            {
                ["id_tenant"] = 1, ["id_comprobante_compra"] = (int)idCompra, ["orden"] = n++, ["id_articulo"] = articulo,
                ["cantidad"] = cantidad, ["created_at"] = Dia1, ["updated_at"] = Dia1
            }, "id_item");
        }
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

    // ---- consultas ------------------------------------------------------------------------------------

    private static Task<string> EstadoDe(NpgsqlConnection owner, long id) =>
        Escalar<string>(owner, "SELECT estado::text FROM ordenes_compra WHERE id_orden_compra = $1", id);

    private static async Task<long?> NumeroDe(NpgsqlConnection owner, long id)
    {
        await using var comando = owner.CreateCommand();
        comando.CommandText = "SELECT numero FROM ordenes_compra WHERE id_orden_compra = $1";
        comando.Parameters.Add(new NpgsqlParameter { Value = (int)id });
        var resultado = await comando.ExecuteScalarAsync();
        return resultado is null or DBNull ? null : Convert.ToInt64(resultado);
    }

    private static Task<long> Contador(NpgsqlConnection owner, int puntoVenta) =>
        Escalar<long>(
            owner, "SELECT proximo_numero FROM numeraciones_comprobante WHERE id_punto_venta = $1 AND tipo_comprobante = 'OC'",
            puntoVenta);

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
            var nombreBase = $"ways_oc_sin_borrador_{Guid.NewGuid():N}";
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
