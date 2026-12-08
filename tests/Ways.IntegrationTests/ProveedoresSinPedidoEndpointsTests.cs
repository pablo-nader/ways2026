using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc.Testing;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Compras;
using Ways.Application.Usuarios;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDePadrones;

namespace Ways.IntegrationTests;

/// <summary>
/// Marca "sin pedido" de un día de pedido (<c>POST/DELETE /api/ordenes-compra/calendario/sin-pedido</c>) contra Postgres real:
/// idempotencia, desmarcar, 404, aislamiento por punto de venta y por tenant (RLS bajo <c>ways_app</c>), la carrera de dos
/// marcas simultáneas, el único parcial con su SQLSTATE y el efecto en el calendario y en el contador de pendientes.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ProveedoresSinPedidoEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string Ruta = "/api/ordenes-compra/calendario/sin-pedido";
    private const string RutaCalendario = "/api/ordenes-compra/calendario";
    private const string RutaDeHoy = "/api/ordenes-compra/calendario/por-hacer-hoy";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() }
    };

    /// <summary>Miércoles 2 de diciembre de 2026 a las 15:00 UTC: hoy en cualquier zona razonable.</summary>
    private static readonly DateTimeOffset Ahora = new(2026, 12, 2, 15, 0, 0, TimeSpan.Zero);

    private static readonly DateOnly Miercoles = new(2026, 12, 2);

    private sealed class RelojFijo(DateTimeOffset ahora) : IRelojDelSistema
    {
        public DateTimeOffset Ahora { get; } = ahora;
    }

    private sealed record Marca(int IdProveedor, int IdPuntoVenta, DateOnly Fecha, string? MarcadoPor, DateTimeOffset MarcadoEn, bool Repetido);

    private sealed record Semilla(
        Escenario E, string NombreAdmin, int IdProveedor, int IdPv, int IdPv2, int IdAlicuota, WebApplicationFactory<Program> Fabrica);

    private async Task<Semilla> SembrarAsync(string nombre, bool conActivo = true)
    {
        var e = await AprovisionarAsync(nombre, fixture);
        var momento = new DateTimeOffset(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var pv = await db.PuntosVenta.Where(x => x.IdTenant == e.IdTenant).SingleAsync();
        var pv2 = new PuntoVenta
        {
            IdTenant = e.IdTenant, IdEmpresa = pv.IdEmpresa, Nombre = $"{nombre}-PV2", CreatedAt = momento, UpdatedAt = momento
        };
        db.PuntosVenta.Add(pv2);

        // Pide los miércoles (ISO 3) y entrega los jueves: dos entregas el mismo día de pedido.
        var proveedor = new Proveedor
        {
            IdTenant = e.IdTenant, RazonSocial = $"{nombre} SRL", IdCondicionFiscal = e.IdCondicionFiscalCf,
            SePideCualquierDia = false, Activo = conActivo, CreatedAt = momento, UpdatedAt = momento
        };
        foreach (var entrega in new[] { 4, 5 })
        {
            proveedor.DiasDePedido.Add(new ProveedorDiaPedido
            {
                IdTenant = e.IdTenant, DiaPedido = 3, DiaEntrega = entrega, CreatedAt = momento, UpdatedAt = momento
            });
        }

        db.Proveedores.Add(proveedor);
        await db.SaveChangesAsync();

        var idAlicuota = await db.AlicuotasIva.Where(a => a.Porcentaje == 0m).Select(a => a.Id).FirstAsync();
        var nombreAdmin = await db.Usuarios.Where(u => u.Id == e.IdAdmin).Select(u => u.NombreUsuario).SingleAsync();

        var fabrica = fixture.WithWebHostBuilder(builder =>
            builder.ConfigureServices(servicios => servicios.AddSingleton<IRelojDelSistema>(new RelojFijo(Ahora))));

        return new Semilla(e, nombreAdmin, proveedor.Id, pv.Id, pv2.Id, idAlicuota, fabrica);
    }

    private static async Task<HttpClient> LoguearAsync(WebApplicationFactory<Program> fabrica, Escenario e)
    {
        var cliente = fabrica.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(e.MailAdmin, e.PasswordAdmin));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private static Task<HttpResponseMessage> MarcarAsync(HttpClient cliente, int idProveedor, int idPuntoVenta, DateOnly fecha) =>
        cliente.PostAsJsonAsync(Ruta, new { idProveedor, idPuntoVenta, fecha });

    private static Task<HttpResponseMessage> DesmarcarAsync(HttpClient cliente, int idProveedor, int idPuntoVenta, DateOnly fecha) =>
        cliente.DeleteAsync($"{Ruta}?idProveedor={idProveedor}&idPuntoVenta={idPuntoVenta}&fecha={fecha:yyyy-MM-dd}");

    private static async Task<T> LeerAsync<T>(HttpClient cliente, string url)
    {
        var respuesta = await cliente.GetAsync(url);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<T>(cuerpo, Json)!;
    }

    private static async Task<Marca> ComoMarcaAsync(HttpResponseMessage respuesta) =>
        JsonSerializer.Deserialize<Marca>(await respuesta.Content.ReadAsStringAsync(), Json)!;

    private static async Task<int> PendientesAsync(HttpClient cliente, int? idPuntoVenta)
    {
        var query = idPuntoVenta is { } pv ? $"?idPuntoVenta={pv}" : string.Empty;
        return (await LeerAsync<PedidosPorHacerHoy>(cliente, RutaDeHoy + query)).Cantidad;
    }

    private static async Task<IReadOnlyList<PedidoDelCalendario>> PedidosDelMiercolesAsync(HttpClient cliente, int? idPuntoVenta)
    {
        var query = idPuntoVenta is { } pv ? $"&idPuntoVenta={pv}" : string.Empty;
        var semana = await LeerAsync<CalendarioDePedidosSemanal>(cliente, $"{RutaCalendario}?fecha=2026-12-02{query}");
        return semana.Dias.Single(d => d.Fecha == Miercoles).Pedidos;
    }

    private static async Task<long> EscalarAsync(NpgsqlConnection conexion, string sql, params object[] parametros)
    {
        await using var comando = conexion.CreateCommand();
        comando.CommandText = sql;
        foreach (var valor in parametros)
        {
            comando.Parameters.Add(new NpgsqlParameter { Value = valor });
        }

        return (long)(await comando.ExecuteScalarAsync())!;
    }

    private Task<long> FilasAsync(int idProveedor, bool soloVivas)
    {
        return ContarAsync();

        async Task<long> ContarAsync()
        {
            await using var owner = new NpgsqlConnection(fixture.OwnerConnectionString);
            await owner.OpenAsync();
            return await EscalarAsync(
                owner,
                "SELECT count(*) FROM proveedores_dias_sin_pedido WHERE id_proveedor = $1 AND ($2 = false OR deleted_at IS NULL)",
                idProveedor, soloVivas);
        }
    }

    [Fact]
    public async Task MarcarDevuelve201YElCalendarioYElContadorDelPuntoDeVentaLaReflejan()
    {
        var s = await SembrarAsync(nameof(MarcarDevuelve201YElCalendarioYElContadorDelPuntoDeVentaLaReflejan));
        using var admin = await LoguearAsync(s.Fabrica, s.E);
        Assert.Equal(1, await PendientesAsync(admin, s.IdPv));

        var respuesta = await MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles);

        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var marca = await ComoMarcaAsync(respuesta);
        Assert.Equal(s.NombreAdmin, marca.MarcadoPor);
        Assert.False(marca.Repetido);
        Assert.Equal(0, await PendientesAsync(admin, s.IdPv));

        var pedidos = await PedidosDelMiercolesAsync(admin, s.IdPv);
        Assert.Equal(2, pedidos.Count);
        Assert.All(pedidos, p =>
        {
            Assert.NotNull(p.SinPedido);
            Assert.Equal(s.NombreAdmin, p.SinPedido!.MarcadoPor);
            Assert.Equal(marca.MarcadoEn, p.SinPedido.MarcadoEn);
        });
    }

    [Fact]
    public async Task LaMarcaDeUnPuntoDeVentaNoOcultaElPedidoPendienteEnOtro()
    {
        var s = await SembrarAsync(nameof(LaMarcaDeUnPuntoDeVentaNoOcultaElPedidoPendienteEnOtro));
        using var admin = await LoguearAsync(s.Fabrica, s.E);

        await MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles);

        Assert.Equal(0, await PendientesAsync(admin, s.IdPv));
        Assert.Equal(1, await PendientesAsync(admin, s.IdPv2));
        Assert.All(await PedidosDelMiercolesAsync(admin, s.IdPv2), p => Assert.Null(p.SinPedido));
        Assert.All(await PedidosDelMiercolesAsync(admin, s.IdPv), p => Assert.NotNull(p.SinPedido));
        // Sin punto de venta se ve igual que las órdenes: las de cualquiera.
        Assert.Equal(0, await PendientesAsync(admin, null));
        Assert.All(await PedidosDelMiercolesAsync(admin, null), p => Assert.NotNull(p.SinPedido));
    }

    [Fact]
    public async Task MarcarUnDiaYaMarcadoEsIdempotenteYNoEscribeOtraFila()
    {
        var s = await SembrarAsync(nameof(MarcarUnDiaYaMarcadoEsIdempotenteYNoEscribeOtraFila));
        using var admin = await LoguearAsync(s.Fabrica, s.E);
        var primera = await ComoMarcaAsync(await MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles));

        var segunda = await MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles);

        Assert.Equal(HttpStatusCode.OK, segunda.StatusCode);
        var repetida = await ComoMarcaAsync(segunda);
        Assert.True(repetida.Repetido);
        Assert.Equal(primera.MarcadoEn, repetida.MarcadoEn);
        Assert.Equal(1L, await FilasAsync(s.IdProveedor, soloVivas: false));
    }

    [Fact]
    public async Task DesmarcarVuelveAContarElPedidoYMarcarDeNuevoInsertaOtraFila()
    {
        var s = await SembrarAsync(nameof(DesmarcarVuelveAContarElPedidoYMarcarDeNuevoInsertaOtraFila));
        using var admin = await LoguearAsync(s.Fabrica, s.E);
        await MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles);

        var baja = await DesmarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles);

        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);
        Assert.Equal(1, await PendientesAsync(admin, s.IdPv));
        Assert.All(await PedidosDelMiercolesAsync(admin, s.IdPv), p => Assert.Null(p.SinPedido));

        var otra = await MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles);

        Assert.Equal(HttpStatusCode.Created, otra.StatusCode);
        Assert.Equal(2L, await FilasAsync(s.IdProveedor, soloVivas: false));
        Assert.Equal(1L, await FilasAsync(s.IdProveedor, soloVivas: true));
    }

    [Fact]
    public async Task DesmarcarUnDiaNoMarcadoOUnPuntoDeVentaAjenoEs404()
    {
        var s = await SembrarAsync(nameof(DesmarcarUnDiaNoMarcadoOUnPuntoDeVentaAjenoEs404));
        var otro = await SembrarAsync(nameof(DesmarcarUnDiaNoMarcadoOUnPuntoDeVentaAjenoEs404) + "B");
        using var admin = await LoguearAsync(s.Fabrica, s.E);
        await MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles);

        Assert.Equal(HttpStatusCode.NotFound, (await DesmarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles.AddDays(7))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await DesmarcarAsync(admin, s.IdProveedor, s.IdPv2, Miercoles)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await DesmarcarAsync(admin, int.MaxValue, s.IdPv, Miercoles)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await DesmarcarAsync(admin, otro.IdProveedor, otro.IdPv, Miercoles)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await DesmarcarAsync(admin, s.IdProveedor, otro.IdPv, Miercoles)).StatusCode);
        Assert.Equal(1L, await FilasAsync(s.IdProveedor, soloVivas: true));

        Assert.Equal(HttpStatusCode.NoContent, (await DesmarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await DesmarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles)).StatusCode);
    }

    [Fact]
    public async Task MarcarConProveedorOPuntoDeVentaDeOtroTenantOInexistenteEs404Y409SiElProveedorEstaInactivo()
    {
        var s = await SembrarAsync(nameof(MarcarConProveedorOPuntoDeVentaDeOtroTenantOInexistenteEs404Y409SiElProveedorEstaInactivo));
        var otro = await SembrarAsync(nameof(MarcarConProveedorOPuntoDeVentaDeOtroTenantOInexistenteEs404Y409SiElProveedorEstaInactivo) + "B");
        var inactivo = await SembrarAsync(nameof(MarcarConProveedorOPuntoDeVentaDeOtroTenantOInexistenteEs404Y409SiElProveedorEstaInactivo) + "I", conActivo: false);
        using var admin = await LoguearAsync(s.Fabrica, s.E);
        using var adminInactivo = await LoguearAsync(inactivo.Fabrica, inactivo.E);

        Assert.Equal(HttpStatusCode.NotFound, (await MarcarAsync(admin, otro.IdProveedor, s.IdPv, Miercoles)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await MarcarAsync(admin, s.IdProveedor, otro.IdPv, Miercoles)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await MarcarAsync(admin, s.IdProveedor, int.MaxValue, Miercoles)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await MarcarAsync(admin, int.MaxValue, s.IdPv, Miercoles)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await MarcarAsync(adminInactivo, inactivo.IdProveedor, inactivo.IdPv, Miercoles)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await MarcarAsync(admin, s.IdProveedor, s.IdPv, new DateOnly(1999, 1, 1))).StatusCode);
        Assert.Equal(0L, await FilasAsync(s.IdProveedor, soloVivas: false));
        Assert.Equal(0L, await FilasAsync(otro.IdProveedor, soloVivas: false));
    }

    [Fact]
    public async Task UnaOrdenDelProveedorEseDiaGanaSobreLaMarcaYLaCuentaComoHecha()
    {
        var s = await SembrarAsync(nameof(UnaOrdenDelProveedorEseDiaGanaSobreLaMarcaYLaCuentaComoHecha));
        using var admin = await LoguearAsync(s.Fabrica, s.E);
        await MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles);

        var orden = await admin.PostAsJsonAsync("/api/ordenes-compra", new SolicitudDeOrdenDeCompra(
            s.IdProveedor, s.IdPv, Miercoles.AddDays(1), null,
            [new LineaDeOrdenSolicitada(null, "Mercaderia", 1m, 100m, IdAlicuotaIva: s.IdAlicuota)]));
        Assert.Equal(HttpStatusCode.Created, orden.StatusCode);

        var pedidos = await PedidosDelMiercolesAsync(admin, s.IdPv);
        Assert.Contains(pedidos, p => p.Orden is not null);
        Assert.All(pedidos, p => Assert.Null(p.SinPedido));
        Assert.Equal(0, await PendientesAsync(admin, s.IdPv));
    }

    [Fact]
    public async Task DosMarcasSimultaneasDejanUnaSolaFilaViva()
    {
        var s = await SembrarAsync(nameof(DosMarcasSimultaneasDejanUnaSolaFilaViva));
        using var admin = await LoguearAsync(s.Fabrica, s.E);

        var respuestas = await Task.WhenAll(
            Enumerable.Range(0, 6).Select(_ => MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles)));

        Assert.All(respuestas, r => Assert.True(r.StatusCode is HttpStatusCode.Created or HttpStatusCode.OK, r.StatusCode.ToString()));
        Assert.Contains(respuestas, r => r.StatusCode == HttpStatusCode.Created);
        Assert.Equal(1L, await FilasAsync(s.IdProveedor, soloVivas: true));
    }

    /// <summary>Antes del INSERT de la marca del servicio, otra conexión inserta la misma marca: el INSERT del servicio choca
    /// de verdad con el único parcial (23505), que es el camino que la carrera por HTTP no fuerza de manera determinista.</summary>
    private sealed class InterceptorQueGanaLaCarrera(string cadenaOwner, int idTenant, int idProveedor, int idPuntoVenta, int idUsuario)
        : DbCommandInterceptor
    {
        public int Ganadas { get; private set; }

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand comando, CommandEventData datos, InterceptionResult<int> resultado, CancellationToken ct = default) =>
            await GanarAsync(comando, resultado, ct);

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand comando, CommandEventData datos, InterceptionResult<DbDataReader> resultado, CancellationToken ct = default) =>
            await GanarAsync(comando, resultado, ct);

        private async ValueTask<InterceptionResult<T>> GanarAsync<T>(DbCommand comando, InterceptionResult<T> resultado, CancellationToken ct)
        {
            if (Ganadas == 0 && comando.CommandText.Contains("INSERT INTO proveedores_dias_sin_pedido", StringComparison.Ordinal))
            {
                Ganadas++;
                await using var owner = new NpgsqlConnection(cadenaOwner);
                await owner.OpenAsync(ct);
                await EjecutarAsync(owner, InsertarMarca, idTenant, idProveedor, idPuntoVenta, idUsuario);
            }

            return resultado;
        }
    }

    private sealed class ContextoDelAdmin(int idTenant, int usuarioId) : IContextoDeUsuario
    {
        public bool EstaAutenticado => true;
        public int UsuarioId => usuarioId;
        public string NombreUsuario => "actor-de-prueba";
        public RolConocido Rol => RolConocido.Admin;
        public int? IdTenant { get; } = idTenant;
    }

    [Fact]
    public async Task SiOtraMarcaGanaLaCarreraEnElInsertElServicioDevuelveLaSuyaSinErrorNiFilaDuplicada()
    {
        var s = await SembrarAsync(nameof(SiOtraMarcaGanaLaCarreraEnElInsertElServicioDevuelveLaSuyaSinErrorNiFilaDuplicada));
        var interceptor = new InterceptorQueGanaLaCarrera(fixture.OwnerConnectionString, s.E.IdTenant, s.IdProveedor, s.IdPv, s.E.IdAdmin);
        var db = fixture.CrearContextoDeAplicacionConReintentos(new TenantActualFijo(ModoDeAcceso.Tenant, s.E.IdTenant), interceptor);
        var servicio = new ServicioDeOrdenesDeCompra(db, new RelojFijo(Ahora), new ContextoDelAdmin(s.E.IdTenant, s.E.IdAdmin));

        var marca = await servicio.MarcarSinPedidoAsync(new SolicitudDeSinPedido(s.IdProveedor, s.IdPv, Miercoles));

        Assert.Equal(1, interceptor.Ganadas);
        Assert.True(marca.Repetido);
        Assert.Equal(s.NombreAdmin, marca.MarcadoPor);
        Assert.Equal(1L, await FilasAsync(s.IdProveedor, soloVivas: false));
    }

    private const string InsertarMarca =
        "INSERT INTO proveedores_dias_sin_pedido (id_tenant, id_proveedor, id_punto_venta, fecha, id_usuario, created_at, updated_at) " +
        "VALUES ($1, $2, $3, '2026-12-02', $4, now(), now())";

    private static async Task EjecutarAsync(NpgsqlConnection conexion, string sql, params object[] parametros)
    {
        await using var comando = conexion.CreateCommand();
        comando.CommandText = sql;
        foreach (var valor in parametros)
        {
            comando.Parameters.Add(new NpgsqlParameter { Value = valor });
        }

        await comando.ExecuteNonQueryAsync();
    }

    [Fact]
    public async Task UnaSegundaMarcaVivaDelMismoProveedorPuntoDeVentaYFechaViolaElUnicoConSqlstate23505()
    {
        var s = await SembrarAsync(nameof(UnaSegundaMarcaVivaDelMismoProveedorPuntoDeVentaYFechaViolaElUnicoConSqlstate23505));
        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", s.E.IdTenant);
        await EjecutarAsync(cruda, InsertarMarca, s.E.IdTenant, s.IdProveedor, s.IdPv, s.E.IdAdmin);
        // El mismo día en otro punto de venta es válido.
        await EjecutarAsync(cruda, InsertarMarca, s.E.IdTenant, s.IdProveedor, s.IdPv2, s.E.IdAdmin);

        var excepcion = await Assert.ThrowsAsync<PostgresException>(
            () => EjecutarAsync(cruda, InsertarMarca, s.E.IdTenant, s.IdProveedor, s.IdPv, s.E.IdAdmin));

        Assert.Equal("23505", excepcion.SqlState);
        Assert.Equal("ux_proveedores_dias_sin_pedido_proveedor_punto_venta_fecha", excepcion.ConstraintName);

        // Dada de baja la primera, el mismo día vuelve a poder marcarse: el único es parcial sobre las filas vivas.
        await EjecutarAsync(
            cruda, "UPDATE proveedores_dias_sin_pedido SET deleted_at = now() WHERE id_proveedor = $1 AND id_punto_venta = $2",
            s.IdProveedor, s.IdPv);
        await EjecutarAsync(cruda, InsertarMarca, s.E.IdTenant, s.IdProveedor, s.IdPv, s.E.IdAdmin);
    }

    [Fact]
    public async Task LasMarcasDeUnTenantNoSeVenNiSeEscribenDesdeOtroBajoWaysApp()
    {
        var a = await SembrarAsync(nameof(LasMarcasDeUnTenantNoSeVenNiSeEscribenDesdeOtroBajoWaysApp) + "A");
        var b = await SembrarAsync(nameof(LasMarcasDeUnTenantNoSeVenNiSeEscribenDesdeOtroBajoWaysApp) + "B");
        using var adminA = await LoguearAsync(a.Fabrica, a.E);
        await MarcarAsync(adminA, a.IdProveedor, a.IdPv, Miercoles);

        await using var comoA = await fixture.AbrirConexionCrudaAsync("tenant", a.E.IdTenant);
        await using var comoB = await fixture.AbrirConexionCrudaAsync("tenant", b.E.IdTenant);

        Assert.Equal(1L, await EscalarAsync(comoA, "SELECT count(*) FROM proveedores_dias_sin_pedido WHERE id_proveedor = $1", a.IdProveedor));
        Assert.Equal(0L, await EscalarAsync(comoB, "SELECT count(*) FROM proveedores_dias_sin_pedido"));
        Assert.Equal(
            0L,
            await EscalarAsync(
                comoB,
                "WITH borradas AS (DELETE FROM proveedores_dias_sin_pedido WHERE id_proveedor = $1 RETURNING 1) SELECT count(*) FROM borradas",
                a.IdProveedor));

        var intrusion = await Assert.ThrowsAsync<PostgresException>(
            () => EjecutarAsync(comoB, InsertarMarca, a.E.IdTenant, a.IdProveedor, a.IdPv, a.E.IdAdmin));
        Assert.Equal("42501", intrusion.SqlState);
    }

    [Fact]
    public async Task DarDeBajaUnProveedorConMarcasNoSeBloqueaYLasDaDeBaja()
    {
        var s = await SembrarAsync(nameof(DarDeBajaUnProveedorConMarcasNoSeBloqueaYLasDaDeBaja));
        using var admin = await LoguearAsync(s.Fabrica, s.E);
        await MarcarAsync(admin, s.IdProveedor, s.IdPv, Miercoles);

        var baja = await admin.DeleteAsync($"/api/proveedores/{s.IdProveedor}");

        Assert.Equal(HttpStatusCode.NoContent, baja.StatusCode);
        Assert.Equal(0L, await FilasAsync(s.IdProveedor, soloVivas: true));
        Assert.Equal(1L, await FilasAsync(s.IdProveedor, soloVivas: false));
    }
}
