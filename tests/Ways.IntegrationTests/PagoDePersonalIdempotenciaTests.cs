using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Caja;
using Ways.Application.CuentaCorriente;
using Ways.Application.Organizacion;
using Ways.Application.Plantel;
using Ways.Application.Usuarios;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Clientes;
using Ways.Domain.Organizacion;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.IntegrationTests;

/// <summary>
/// Idempotencia de <c>POST /api/personal/{id}/pagos</c> y <c>POST /api/pos/personal/{id}/pagos</c>: la clave opcional
/// <c>claveDeIdempotencia</c> hace que el reintento de un pago cuya respuesta se perdió responda el mismo pago sin escribir
/// nada. Requieren Docker.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class PagoDePersonalIdempotenciaTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordOtroRol = "otro-rol-password-larga";

    private sealed record Contexto(
        int IdTenant, int IdEmpresa, int IdPuntoVenta, int IdMedioEfectivo, int IdMedioTransferencia,
        HttpClient Admin, HttpClient Supervisor, HttpClient Vendedor);

    private sealed record Linea(int IdMedioPago, decimal Importe, string? Referencia);

    private sealed record Cuerpo(
        string? Fecha, int? IdEmpresa, int? IdPuntoVenta, string? OrigenFondos, decimal? DescuentoDeCuentaCorriente,
        Linea[]? Lineas, string? Detalle, string? ClaveDeIdempotencia);

    /// <summary>Todo lo que un pago de personal puede escribir, contado sobre el tenant, bajas incluidas.</summary>
    private sealed record Escrituras(
        int Asientos, int AsientosDeCuentaCorriente, int Pagos, int Items, int Tesoreria, int CuentaDeTesoreria, int Auditoria,
        decimal SaldoDelPersonal, decimal SaldoDeClientes);

    private async Task<Contexto> PrepararAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin("test@test.com", "root"));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var solicitud = new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web);
        var respuesta = await root.PostAsJsonAsync("/api/plataforma/tenants", solicitud);
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        var loginAdmin = await admin.PostAsJsonAsync(
            "/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal));
        Assert.Equal(HttpStatusCode.OK, loginAdmin.StatusCode);

        var supervisor = await CrearYLoguearAsync(admin, nombre, "supervisor", RolConocido.Supervisor);
        var vendedor = await CrearYLoguearAsync(admin, nombre, "vendedor", RolConocido.Vendedor);

        var ahora = DateTimeOffset.UtcNow;
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, resultado.IdTenant));
        var idEfectivo = await db.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();
        var banco = new CuentaTesoreria
        {
            IdTenant = resultado.IdTenant, IdEmpresa = resultado.IdEmpresa, Nombre = "Banco", SaldoInicial = 100000m,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.CuentasTesoreria.Add(banco);
        await db.SaveChangesAsync();
        var transferencia = await db.MediosPago.FirstAsync(m => m.Nombre == "Transferencia");
        transferencia.IdCuentaTesoreria = banco.Id;
        await db.SaveChangesAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, idEfectivo, transferencia.Id, admin, supervisor,
            vendedor);
    }

    private async Task<HttpClient> CrearYLoguearAsync(HttpClient admin, string nombre, string sufijo, RolConocido rol)
    {
        var mail = $"{nombre.ToLowerInvariant()}-{sufijo}@ways.test";
        var alta = await admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario($"{sufijo}-{Guid.NewGuid().ToString("N")[..8]}", mail, (int)rol, PasswordOtroRol));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);

        var cliente = fixture.CreateClient();
        var login = await cliente.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, PasswordOtroRol));
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        return cliente;
    }

    private WaysDbContext Db(Contexto ctx) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));

    private static int _numeroDeCliente = 1000;

    private async Task<int> CrearClienteConDeudaAsync(Contexto ctx, decimal deuda)
    {
        int idCliente;
        await using (var db = Db(ctx))
        {
            var ahora = DateTimeOffset.UtcNow;
            var cliente = new Cliente
            {
                IdTenant = ctx.IdTenant, Numero = Interlocked.Increment(ref _numeroDeCliente), Nombre = "Cliente empleado",
                IdCondicionFiscal = await db.CondicionesFiscales.Select(c => c.Id).FirstAsync(),
                IdListaPrecio = await db.Clientes.Select(c => c.IdListaPrecio).FirstAsync(),
                LimiteCredito = 0m, CreditoIlimitado = true, Activo = true, CreatedAt = ahora, UpdatedAt = ahora
            };
            db.Clientes.Add(cliente);
            await db.SaveChangesAsync();
            idCliente = cliente.Id;
        }

        var ajuste = await ctx.Admin.PostAsJsonAsync(
            $"/api/clientes/{idCliente}/cuenta-corriente/ajustes",
            new SolicitudDeAjuste(ctx.IdPuntoVenta, deuda, "Deuda inicial de la prueba"));
        Assert.Equal(HttpStatusCode.Created, ajuste.StatusCode);
        return idCliente;
    }

    private static async Task<int> CrearPersonalAsync(Contexto ctx, int? idCliente = null, string nombre = "Ana")
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync(
            "/api/personal", new DatosDePersonal(nombre, null, null, null, 1000m, null, null, idCliente));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        return (await respuesta.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();
    }

    private static async Task<int> AbrirTurnoAsync(Contexto ctx)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync(
            "/api/caja/turnos", new SolicitudDeApertura(ctx.IdPuntoVenta, 5000m, "Apertura de prueba"));
        return (await CuerpoAsync(respuesta, HttpStatusCode.Created)).GetProperty("id").GetInt32();
    }

    private static string Dia(int diasAtras = 0) => FechaDelNegocio.Hoy().AddDays(-diasAtras).ToString("yyyy-MM-dd");

    private static string NuevaClave() => Guid.NewGuid().ToString();

    private static Cuerpo DelCajon(Contexto ctx, string? clave, decimal importe = 100m) =>
        new(Dia(), null, ctx.IdPuntoVenta, "CajaTurno", null, [new Linea(ctx.IdMedioEfectivo, importe, null)], "Sueldo", clave);

    private static Cuerpo DeTesoreria(Contexto ctx, string? clave, decimal importe = 100m) =>
        new(Dia(), ctx.IdEmpresa, null, "Tesoreria", null, [new Linea(ctx.IdMedioEfectivo, importe, null)], "Sueldo", clave);

    /// <summary>Toca todo lo que el pago escribe: asiento, descuento, un pago con dos ítems, egreso y débito en cuenta.</summary>
    private static Cuerpo Completo(Contexto ctx, string? clave, decimal descuento = 150m) =>
        new(
            Dia(), ctx.IdEmpresa, ctx.IdPuntoVenta, "Tesoreria", descuento,
            [new Linea(ctx.IdMedioEfectivo, 200m, null), new Linea(ctx.IdMedioTransferencia, 300m, "TR-1")], "Sueldo", clave);

    private static Cuerpo SoloDescuento(Contexto ctx, string? clave, decimal descuento) =>
        new(Dia(), null, ctx.IdPuntoVenta, null, descuento, null, "Descuento", clave);

    private static Task<HttpResponseMessage> PagarAsync(HttpClient cliente, int idPersonal, Cuerpo cuerpo) =>
        cliente.PostAsJsonAsync($"/api/personal/{idPersonal}/pagos", cuerpo);

    private static Task<HttpResponseMessage> PagarEnElPosAsync(HttpClient cliente, int idPersonal, Cuerpo cuerpo) =>
        cliente.PostAsJsonAsync($"/api/pos/personal/{idPersonal}/pagos", cuerpo);

    private static async Task<JsonElement> CuerpoAsync(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        var texto = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, $"{respuesta.StatusCode}: {texto}");
        return JsonDocument.Parse(texto).RootElement.Clone();
    }

    private static async Task RechazadaAsync(HttpResponseMessage respuesta, HttpStatusCode estado, string codigo) =>
        Assert.Equal(codigo, (await CuerpoAsync(respuesta, estado)).GetProperty("codigo").GetString());

    private static Task ReutilizadaAsync(HttpResponseMessage respuesta) =>
        RechazadaAsync(respuesta, HttpStatusCode.Conflict, "clave_de_idempotencia_reutilizada");

    private static int Id(JsonElement pago) => pago.GetProperty("idMovimiento").GetInt32();

    private static bool Repetido(JsonElement pago) => pago.GetProperty("repetido").GetBoolean();

    private async Task<Escrituras> ContarAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        return new Escrituras(
            await db.MovimientosPersonal.CountAsync(),
            await db.MovimientosCuentaCorriente.CountAsync(),
            await db.Pagos.IgnoreQueryFilters(["BajaLogica"]).CountAsync(),
            await db.ItemsPago.IgnoreQueryFilters(["BajaLogica"]).CountAsync(),
            await db.MovimientosTesoreria.CountAsync(),
            await db.MovimientosCuenta.CountAsync(),
            await db.Auditoria.CountAsync(),
            await db.Personal.SumAsync(p => p.Saldo),
            await db.Clientes.SumAsync(c => c.Saldo));
    }

    private async Task ConciliarHastaMananaAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        var idAdmin = await db.Usuarios.Select(u => u.Id).FirstAsync();
        db.ConciliacionesTesoreria.Add(new ConciliacionTesoreria
        {
            IdTenant = ctx.IdTenant, IdEmpresa = ctx.IdEmpresa, Hasta = DateTimeOffset.UtcNow.AddDays(1),
            IdUsuario = idAdmin, CreadoEl = DateTimeOffset.UtcNow
        });
        await db.SaveChangesAsync();
    }

    private async Task DarDeBajaElMedioAsync(Contexto ctx, int idMedio)
    {
        await using var db = Db(ctx);
        var ahora = DateTimeOffset.UtcNow;
        await db.MediosPago.Where(m => m.Id == idMedio).ExecuteUpdateAsync(s => s.SetProperty(m => m.DeletedAt, ahora));
    }

    private static async Task CerrarTurnoAsync(Contexto ctx, int idTurno)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync(
            $"/api/caja/turnos/{idTurno}/cierre-por-retiro", new SolicitudDeCierrePorRetiro(0m, "Cierre de prueba"));
        Assert.True(respuesta.IsSuccessStatusCode, await respuesta.Content.ReadAsStringAsync());
    }

    private static async Task AnularAsync(Contexto ctx, int idPersonal, int idMovimiento) =>
        await CuerpoAsync(
            await ctx.Admin.PostAsync($"/api/personal/{idPersonal}/pagos/{idMovimiento}/anular", null), HttpStatusCode.OK);

    private async Task<List<(Guid? Clave, string? Huella)>> ClavesGuardadasAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        await db.Database.OpenConnectionAsync();
        await using var comando = db.Database.GetDbConnection().CreateCommand();
        comando.CommandText =
            "SELECT clave_de_idempotencia, huella_de_solicitud FROM movimientos_personal WHERE tipo = 'pago' ORDER BY id_movimiento";
        await using var lector = await comando.ExecuteReaderAsync();
        var filas = new List<(Guid?, string?)>();
        while (await lector.ReadAsync())
        {
            filas.Add((lector.IsDBNull(0) ? null : lector.GetGuid(0), lector.IsDBNull(1) ? null : lector.GetString(1)));
        }

        return filas;
    }

    // ---- reintento ------------------------------------------------------------------------------

    [Fact]
    public async Task ReintentarEnElBackOfficeDevuelveElMismoPagoCon200YNoEscribeNada()
    {
        var ctx = await PrepararAsync("IdemPersReintento");
        var idPersonal = await CrearPersonalAsync(ctx, await CrearClienteConDeudaAsync(ctx, 1000m));
        var cuerpo = Completo(ctx, NuevaClave());

        var creado = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
        var despues = await ContarAsync(ctx);
        var reintento = await PagarAsync(ctx.Admin, idPersonal, cuerpo);
        var repetido = await CuerpoAsync(reintento, HttpStatusCode.OK);

        Assert.False(Repetido(creado));
        Assert.True(Repetido(repetido));
        Assert.Null(reintento.Headers.Location);
        foreach (var campo in new[] { "idMovimiento", "fecha", "tipo", "detalle" })
        {
            Assert.Equal(creado.GetProperty(campo).ToString(), repetido.GetProperty(campo).ToString());
        }

        // La base devuelve los importes con dos decimales: se comparan por valor.
        foreach (var campo in new[] { "importe", "saldoResultante" })
        {
            Assert.Equal(creado.GetProperty(campo).GetDecimal(), repetido.GetProperty(campo).GetDecimal());
        }

        // El instante guardado tiene precisión de microsegundos y el del alta, de ticks.
        Assert.True(
            (creado.GetProperty("creadoEn").GetDateTimeOffset() - repetido.GetProperty("creadoEn").GetDateTimeOffset())
                .Duration() < TimeSpan.FromMilliseconds(1));
        var antesDelDesglose = creado.GetProperty("desglose");
        var delReintento = repetido.GetProperty("desglose");
        Assert.Equal(150m, delReintento.GetProperty("descuentoDeCuentaCorriente").GetDecimal());
        Assert.Equal(
            antesDelDesglose.GetProperty("lineas").EnumerateArray().Select(Resumen).ToList(),
            delReintento.GetProperty("lineas").EnumerateArray().Select(Resumen).ToList());
        Assert.Equal(despues, await ContarAsync(ctx));
        Assert.Equal((1, 2, 1, 2, 1, 1), (despues.Asientos, despues.AsientosDeCuentaCorriente, despues.Pagos, despues.Items, despues.Tesoreria, despues.CuentaDeTesoreria));

        static string Resumen(JsonElement l) =>
            string.Join('|', new[] { "idGasto", "idItem", "idMedioPago", "nombreMedioPago", "origenFondos", "referencia" }
                .Select(campo => l.GetProperty(campo).ToString())) + "|" + l.GetProperty("importe").GetDecimal().ToString("0.##");
    }

    [Fact]
    public async Task ReintentarEnElPosDevuelveElMismoReciboSinElSaldo()
    {
        var ctx = await PrepararAsync("IdemPersPos");
        var idPersonal = await CrearPersonalAsync(ctx);
        await AbrirTurnoAsync(ctx);
        var cuerpo = DelCajon(ctx, NuevaClave()) with { Fecha = null };

        var creado = await CuerpoAsync(await PagarEnElPosAsync(ctx.Vendedor, idPersonal, cuerpo), HttpStatusCode.Created);
        var despues = await ContarAsync(ctx);
        var reintento = await PagarEnElPosAsync(ctx.Vendedor, idPersonal, cuerpo);
        var repetido = await CuerpoAsync(reintento, HttpStatusCode.OK);

        Assert.False(Repetido(creado));
        Assert.True(Repetido(repetido));
        Assert.Null(reintento.Headers.Location);
        Assert.Equal(
            ["fecha", "idMovimiento", "importe", "repetido"], repetido.EnumerateObject().Select(p => p.Name).Order().ToList());
        Assert.Equal((Id(creado), Dia(), -100m), (Id(repetido), repetido.GetProperty("fecha").GetString(), repetido.GetProperty("importe").GetDecimal()));
        Assert.Equal(despues, await ContarAsync(ctx));
        Assert.Equal((1, 1), (despues.Asientos, despues.Pagos));
    }

    [Fact]
    public async Task UnPagoDeSoloDescuentoTambienSeRepiteSinVolverADescontar()
    {
        var ctx = await PrepararAsync("IdemPersDescuento");
        var idPersonal = await CrearPersonalAsync(ctx, await CrearClienteConDeudaAsync(ctx, 400m));
        var cuerpo = SoloDescuento(ctx, NuevaClave(), 100m);

        var creado = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
        var despues = await ContarAsync(ctx);
        var repetido = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.OK);

        Assert.True(Repetido(repetido));
        Assert.Equal(Id(creado), Id(repetido));
        Assert.Equal(100m, repetido.GetProperty("desglose").GetProperty("descuentoDeCuentaCorriente").GetDecimal());
        Assert.Empty(repetido.GetProperty("desglose").GetProperty("lineas").EnumerateArray());
        Assert.Equal(despues, await ContarAsync(ctx));
        Assert.Equal((1, 0, 300m), (despues.Asientos, despues.Pagos, despues.SaldoDeClientes));
    }

    /// <summary>Cada cambio de estado hace que la misma solicitud, enviada por primera vez, se rechace, y el reintento no abre
    /// ninguna transacción. La búsqueda que sigue a un rechazo responde lo mismo: con el período conciliado, que se chequea dentro
    /// de la transacción, ese conteo es lo que exige la búsqueda previa.</summary>
    [Theory]
    [InlineData("medio_dado_de_baja")]
    [InlineData("turno_cerrado")]
    [InlineData("periodo_conciliado")]
    public async Task ElReintentoRespondeAunqueElEstadoActualYaRechazariaLaSolicitud(string cambio)
    {
        var ctx = await PrepararAsync($"IdemPersEstado{cambio.Replace("_", "")}");
        var idPersonal = await CrearPersonalAsync(ctx);
        var idTurno = await AbrirTurnoAsync(ctx);
        var cuerpo = DelCajon(ctx, NuevaClave());
        var creado = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);

        await (cambio switch
        {
            "medio_dado_de_baja" => DarDeBajaElMedioAsync(ctx, ctx.IdMedioEfectivo),
            "turno_cerrado" => CerrarTurnoAsync(ctx, idTurno),
            _ => ConciliarHastaMananaAsync(ctx)
        });

        var antes = await ContarAsync(ctx);
        var transacciones = new InterceptorQueCompiteAntesDeLaTransaccion(() => Task.CompletedTask);
        var repetido = await CuerpoAsync(
            await ConCompetidorAsync(transacciones, () => PagarAsync(ctx.Admin, idPersonal, cuerpo)), HttpStatusCode.OK);

        Assert.Equal(0, transacciones.Transacciones);
        Assert.Equal(Id(creado), Id(repetido));
        Assert.True(Repetido(repetido));
        Assert.Equal(antes, await ContarAsync(ctx));

        // El control: con otra clave, la misma solicitud sí se rechaza.
        var conOtraClave = await PagarAsync(ctx.Admin, idPersonal, cuerpo with { ClaveDeIdempotencia = NuevaClave() });
        Assert.False(conOtraClave.IsSuccessStatusCode, await conOtraClave.Content.ReadAsStringAsync());
        Assert.Equal(antes, await ContarAsync(ctx));
    }

    [Fact]
    public async Task LaMismaClaveConOtraSolicitudUOtroEmpleadoSeRechazaCon409YNoEscribeNada()
    {
        var ctx = await PrepararAsync("IdemPersOtra");
        var idCliente = await CrearClienteConDeudaAsync(ctx, 1000m);
        var idPersonal = await CrearPersonalAsync(ctx, idCliente);
        var idOtro = await CrearPersonalAsync(ctx, nombre: "Beto");
        var cuerpo = Completo(ctx, NuevaClave());
        await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
        var antes = await ContarAsync(ctx);

        var otras = new[]
        {
            cuerpo with { Detalle = "Otro" },
            cuerpo with { DescuentoDeCuentaCorriente = 151m },
            cuerpo with { DescuentoDeCuentaCorriente = null },
            cuerpo with { Lineas = [cuerpo.Lineas![1], cuerpo.Lineas[0]] },
            cuerpo with { Lineas = [cuerpo.Lineas![0]] }
        };

        foreach (var otra in otras)
        {
            await ReutilizadaAsync(await PagarAsync(ctx.Admin, idPersonal, otra));
        }

        await ReutilizadaAsync(await PagarAsync(ctx.Admin, idOtro, cuerpo));
        Assert.Equal(antes, await ContarAsync(ctx));
    }

    [Fact]
    public async Task UnaSolicitudEquivalenteEscritaDeOtraFormaEsUnReintento()
    {
        var ctx = await PrepararAsync("IdemPersEquivalente");
        var idPersonal = await CrearPersonalAsync(ctx, await CrearClienteConDeudaAsync(ctx, 1000m));
        var clave = NuevaClave();
        var cuerpo = Completo(ctx, clave);
        var creado = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);

        var equivalente = cuerpo with
        {
            ClaveDeIdempotencia = $"  {clave.ToUpperInvariant()}  ",
            DescuentoDeCuentaCorriente = 150.00m,
            Detalle = "  Sueldo ",
            Lineas = [new Linea(ctx.IdMedioEfectivo, 200.00m, "  "), new Linea(ctx.IdMedioTransferencia, 300.00m, " TR-1 ")]
        };

        var repetido = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, equivalente), HttpStatusCode.OK);
        Assert.Equal(Id(creado), Id(repetido));
    }

    // ---- el pago original cambió después ------------------------------------------------------------

    [Fact]
    public async Task ConElPagoAnuladoLaMismaClaveRespondeCon409YNoLoRecrea()
    {
        var ctx = await PrepararAsync("IdemPersAnulado");
        var idPersonal = await CrearPersonalAsync(ctx);
        var cuerpo = DeTesoreria(ctx, NuevaClave());
        var creado = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
        await AnularAsync(ctx, idPersonal, Id(creado));
        var antes = await ContarAsync(ctx);

        var respuesta = await PagarAsync(ctx.Admin, idPersonal, cuerpo);

        Assert.Contains("anulado", await respuesta.Content.ReadAsStringAsync());
        await ReutilizadaAsync(respuesta);
        Assert.Equal(antes, await ContarAsync(ctx));
    }

    [Fact]
    public async Task ConElPagoReasignadoAOtroEmpleadoLaMismaClaveRespondeCon409()
    {
        var ctx = await PrepararAsync("IdemPersReasignado");
        var idPersonal = await CrearPersonalAsync(ctx);
        var idOtro = await CrearPersonalAsync(ctx, nombre: "Beto");
        var cuerpo = DeTesoreria(ctx, NuevaClave());
        var creado = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
        var idPago = creado.GetProperty("desglose").GetProperty("lineas")[0].GetProperty("idGasto").GetInt32();
        await CuerpoAsync(
            await ctx.Admin.PostAsJsonAsync($"/api/pagos/administracion/{idPago}/reasignar-personal", new { idPersonal = idOtro }),
            HttpStatusCode.OK);
        var antes = await ContarAsync(ctx);

        var respuesta = await PagarAsync(ctx.Admin, idPersonal, cuerpo);

        Assert.Contains("reasignó", await respuesta.Content.ReadAsStringAsync());
        await ReutilizadaAsync(respuesta);
        Assert.Equal(antes, await ContarAsync(ctx));
    }

    [Fact]
    public async Task ConLosMediosCorregidosElReintentoDevuelveLasLineasActuales()
    {
        var ctx = await PrepararAsync("IdemPersEditado");
        var idPersonal = await CrearPersonalAsync(ctx);
        var cuerpo = DeTesoreria(ctx, NuevaClave());
        var creado = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
        var idPago = creado.GetProperty("desglose").GetProperty("lineas")[0].GetProperty("idGasto").GetInt32();
        await CuerpoAsync(
            await ctx.Admin.PutAsJsonAsync(
                $"/api/pagos/administracion/{idPago}/lineas-de-personal",
                new { lineas = new[] { new Linea(ctx.IdMedioTransferencia, 100m, "corregida") } }),
            HttpStatusCode.OK);
        var antes = await ContarAsync(ctx);

        var repetido = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.OK);

        var linea = Assert.Single(repetido.GetProperty("desglose").GetProperty("lineas").EnumerateArray().ToList());
        Assert.Equal((ctx.IdMedioTransferencia, "corregida"), (linea.GetProperty("idMedioPago").GetInt32(), linea.GetProperty("referencia").GetString()));
        Assert.Equal(antes, await ContarAsync(ctx));
    }

    // ---- las dos rutas ----------------------------------------------------------------------------

    /// <summary>El mismo cuerpo, del mismo empleado y con la misma clave: lo único que cambia es la ruta.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task LaClaveDeUnaRutaNoSeRepiteEnLaOtra(bool primeroEnElPos)
    {
        var ctx = await PrepararAsync($"IdemPersRutas{primeroEnElPos}");
        var idPersonal = await CrearPersonalAsync(ctx);
        await AbrirTurnoAsync(ctx);
        var cuerpo = DelCajon(ctx, NuevaClave());
        var primero = primeroEnElPos
            ? await PagarEnElPosAsync(ctx.Vendedor, idPersonal, cuerpo)
            : await PagarAsync(ctx.Admin, idPersonal, cuerpo);
        await CuerpoAsync(primero, HttpStatusCode.Created);
        var antes = await ContarAsync(ctx);

        var segundo = primeroEnElPos
            ? await PagarAsync(ctx.Admin, idPersonal, cuerpo)
            : await PagarEnElPosAsync(ctx.Vendedor, idPersonal, cuerpo);

        var texto = await segundo.Content.ReadAsStringAsync();
        Assert.DoesNotContain("idMovimiento", texto);
        Assert.DoesNotContain("saldo", texto, StringComparison.OrdinalIgnoreCase);
        await ReutilizadaAsync(segundo);
        Assert.Equal(antes, await ContarAsync(ctx));
    }

    [Fact]
    public async Task LosPermisosDeCadaRutaSeDecidenAntesDeBuscarLaClave()
    {
        var ctx = await PrepararAsync("IdemPersPermisos");
        var idPersonal = await CrearPersonalAsync(ctx);
        var cuerpo = DeTesoreria(ctx, NuevaClave());
        await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);

        await RechazadaAsync(await PagarAsync(ctx.Supervisor, idPersonal, cuerpo), HttpStatusCode.Forbidden, "prohibido");
        await RechazadaAsync(await PagarEnElPosAsync(ctx.Vendedor, idPersonal, cuerpo), HttpStatusCode.Forbidden, "prohibido");
        Assert.Equal(HttpStatusCode.Forbidden, (await PagarAsync(ctx.Vendedor, idPersonal, cuerpo)).StatusCode);
    }

    // ---- clave opcional ---------------------------------------------------------------------------

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SinClaveCadaPedidoPagaYNoGuardaNiClaveNiHuella(bool enElPos)
    {
        var ctx = await PrepararAsync($"IdemPersSinClave{enElPos}");
        var idPersonal = await CrearPersonalAsync(ctx);
        await AbrirTurnoAsync(ctx);
        var cuerpo = DelCajon(ctx, null);
        Task<HttpResponseMessage> Enviar() => enElPos
            ? PagarEnElPosAsync(ctx.Vendedor, idPersonal, cuerpo)
            : PagarAsync(ctx.Admin, idPersonal, cuerpo);

        var primero = await CuerpoAsync(await Enviar(), HttpStatusCode.Created);
        var segundo = await CuerpoAsync(await Enviar(), HttpStatusCode.Created);

        Assert.NotEqual(Id(primero), Id(segundo));
        Assert.False(Repetido(segundo));
        var filas = await ClavesGuardadasAsync(ctx);
        Assert.Equal(2, filas.Count);
        Assert.All(filas, f => Assert.True(f.Clave is null && f.Huella is null));
    }

    [Theory]
    [InlineData("", false)]
    [InlineData("   ", false)]
    [InlineData("no-es-un-guid", false)]
    [InlineData("00000000-0000-0000-0000-000000000000", false)]
    [InlineData("", true)]
    [InlineData("no-es-un-guid", true)]
    public async Task UnaClavePresenteQueNoEsUnGuidSeRechazaCon400YNoPaga(string clave, bool enElPos)
    {
        var ctx = await PrepararAsync($"IdemPersInvalida{clave.Length}{enElPos}");
        var idPersonal = await CrearPersonalAsync(ctx);
        await AbrirTurnoAsync(ctx);

        var respuesta = enElPos
            ? await PagarEnElPosAsync(ctx.Vendedor, idPersonal, DelCajon(ctx, clave))
            : await PagarAsync(ctx.Admin, idPersonal, DelCajon(ctx, clave));

        await RechazadaAsync(respuesta, HttpStatusCode.BadRequest, "clave_de_idempotencia_invalida");
        Assert.Equal(0, (await ContarAsync(ctx)).Asientos);
    }

    [Fact]
    public async Task UnPrimerIntentoQueFallaNoDejaLaClaveTomada()
    {
        var ctx = await PrepararAsync("IdemPersFalla");
        var idPersonal = await CrearPersonalAsync(ctx);
        var cuerpo = DelCajon(ctx, NuevaClave());

        await RechazadaAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Conflict, "turno_no_abierto");
        await AbrirTurnoAsync(ctx);

        await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
        Assert.Equal(1, (await ContarAsync(ctx)).Asientos);
    }

    [Fact]
    public async Task LaMismaClaveEnOtroTenantEsIndependiente()
    {
        var a = await PrepararAsync("IdemPersTenantA");
        var b = await PrepararAsync("IdemPersTenantB");
        var idA = await CrearPersonalAsync(a);
        var idB = await CrearPersonalAsync(b);
        var clave = NuevaClave();

        var pagoA = await CuerpoAsync(await PagarAsync(a.Admin, idA, DeTesoreria(a, clave)), HttpStatusCode.Created);
        var pagoB = await CuerpoAsync(await PagarAsync(b.Admin, idB, DeTesoreria(b, clave)), HttpStatusCode.Created);

        Assert.NotEqual(Id(pagoA), Id(pagoB));
        Assert.Equal((1, 1), ((await ContarAsync(a)).Asientos, (await ContarAsync(b)).Asientos));
    }

    // ---- concurrencia -----------------------------------------------------------------------------

    /// <summary>Justo antes de abrir la primera transacción ejecuta <paramref name="competidor"/>, que compromete sus cambios. El pedido
    /// en curso ya buscó su clave sin encontrarla y todavía no tomó ningún lock.</summary>
    private sealed class InterceptorQueCompiteAntesDeLaTransaccion(Func<Task> competidor) : DbTransactionInterceptor
    {
        private int transacciones;

        public int Transacciones => Volatile.Read(ref transacciones);

        public override async ValueTask<InterceptionResult<DbTransaction>> TransactionStartingAsync(
            DbConnection connection, TransactionStartingEventData eventData, InterceptionResult<DbTransaction> result,
            CancellationToken cancellationToken = default)
        {
            if (Interlocked.Increment(ref transacciones) == 1)
            {
                await competidor();
            }

            return await base.TransactionStartingAsync(connection, eventData, result, cancellationToken);
        }
    }

    private async Task<HttpResponseMessage> ConCompetidorAsync(
        InterceptorQueCompiteAntesDeLaTransaccion interceptor, Func<Task<HttpResponseMessage>> pedido)
    {
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            return await pedido();
        }
    }

    [Theory]
    [InlineData("back_office")]
    [InlineData("pos")]
    [InlineData("solo_descuento")]
    public async Task ElPerdedorDeLaCarreraRecibeElPagoDelGanador(string caso)
    {
        var ctx = await PrepararAsync($"IdemPersPerdedor{caso.Replace("_", "")}");
        var idPersonal = await CrearPersonalAsync(ctx, await CrearClienteConDeudaAsync(ctx, 1000m));
        await AbrirTurnoAsync(ctx);
        Task<HttpResponseMessage> Enviar(Cuerpo c) => caso == "pos"
            ? PagarEnElPosAsync(ctx.Vendedor, idPersonal, c)
            : PagarAsync(ctx.Admin, idPersonal, c);
        var cuerpo = caso switch
        {
            "back_office" => Completo(ctx, NuevaClave()),
            "pos" => DelCajon(ctx, NuevaClave()),
            _ => SoloDescuento(ctx, NuevaClave(), 100m)
        };
        JsonElement? ganador = null;
        Escrituras? tras = null;
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(async () =>
        {
            ganador = await CuerpoAsync(await Enviar(cuerpo), HttpStatusCode.Created);
            tras = await ContarAsync(ctx);
        });

        var perdedor = await CuerpoAsync(await ConCompetidorAsync(interceptor, () => Enviar(cuerpo)), HttpStatusCode.OK);

        Assert.Equal(2, interceptor.Transacciones);
        Assert.True(Repetido(perdedor));
        Assert.Equal(Id(ganador!.Value), Id(perdedor));
        Assert.Equal(tras, await ContarAsync(ctx));
        Assert.Equal(1, tras!.Asientos);
    }

    /// <summary>El perdedor no llega al INSERT del asiento: un chequeo de su transacción lo rechaza primero, así que el 200 solo
    /// puede venir de volver a buscar la clave después de ese <c>ErrorDominio</c>.</summary>
    [Theory]
    [InlineData("deuda_ya_descontada")]
    [InlineData("periodo_conciliado")]
    [InlineData("turno_cerrado")]
    public async Task ElPerdedorRechazadoPorElEstadoActualRecibeElPagoDelGanador(string cambio)
    {
        var ctx = await PrepararAsync($"IdemPersRechazado{cambio.Replace("_", "")}");
        var idPersonal = await CrearPersonalAsync(ctx, await CrearClienteConDeudaAsync(ctx, 100m));
        var idTurno = await AbrirTurnoAsync(ctx);
        var cuerpo = cambio == "deuda_ya_descontada"
            ? SoloDescuento(ctx, NuevaClave(), 100m)
            : DelCajon(ctx, NuevaClave());
        JsonElement? ganador = null;
        Escrituras? tras = null;
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(async () =>
        {
            ganador = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
            if (cambio == "periodo_conciliado")
            {
                await ConciliarHastaMananaAsync(ctx);
            }
            else if (cambio == "turno_cerrado")
            {
                await CerrarTurnoAsync(ctx, idTurno);
            }

            tras = await ContarAsync(ctx);
        });

        var respuesta = await ConCompetidorAsync(interceptor, () => PagarAsync(ctx.Admin, idPersonal, cuerpo));
        var perdedor = await CuerpoAsync(respuesta, HttpStatusCode.OK);

        Assert.True(Repetido(perdedor));
        Assert.Equal(Id(ganador!.Value), Id(perdedor));
        Assert.Equal(tras, await ContarAsync(ctx));
        Assert.Equal(1, tras!.Asientos);
    }

    [Theory]
    [InlineData("otra_solicitud")]
    [InlineData("otro_empleado")]
    [InlineData("pago_anulado")]
    public async Task ElPerdedorRecibe409SiElPagoDeLaClaveNoEsElSuyoOYaSeAnulo(string caso)
    {
        var ctx = await PrepararAsync($"IdemPersPerdedor409{caso.Replace("_", "")}");
        var idPersonal = await CrearPersonalAsync(ctx);
        var idOtro = await CrearPersonalAsync(ctx, nombre: "Beto");
        var clave = NuevaClave();
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(async () =>
        {
            var ganador = await CuerpoAsync(
                await PagarAsync(ctx.Admin, idPersonal, DeTesoreria(ctx, clave)), HttpStatusCode.Created);
            if (caso == "pago_anulado")
            {
                await AnularAsync(ctx, idPersonal, Id(ganador));
            }
        });

        var respuesta = await ConCompetidorAsync(interceptor, () => PagarAsync(
            ctx.Admin, caso == "otro_empleado" ? idOtro : idPersonal,
            DeTesoreria(ctx, clave, caso == "otra_solicitud" ? 101m : 100m)));

        await ReutilizadaAsync(respuesta);
        await using var db = Db(ctx);
        Assert.Equal(1, await db.Pagos.IgnoreQueryFilters(["BajaLogica"]).CountAsync());
    }

    [Fact]
    public async Task SinPagoConEsaClaveElRechazoDeLaTransaccionSaleSinCambios()
    {
        var ctx = await PrepararAsync("IdemPersSinGanador");
        var idPersonal = await CrearPersonalAsync(ctx);
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(() => ConciliarHastaMananaAsync(ctx));

        var respuesta = await ConCompetidorAsync(
            interceptor, () => PagarAsync(ctx.Admin, idPersonal, DeTesoreria(ctx, NuevaClave())));

        await RechazadaAsync(respuesta, HttpStatusCode.Conflict, "periodo_conciliado");
        Assert.Equal(0, (await ContarAsync(ctx)).Asientos);
    }

    /// <summary>Ejecuta <paramref name="competidor"/> apenas el pedido en curso corrió su primera búsqueda de la clave, antes de sus
    /// chequeos previos a la transacción. <see cref="Busquedas"/> cuenta las de todos los pedidos del host, la del competidor
    /// incluida.</summary>
    private sealed class InterceptorQueCompiteTrasLaBusqueda(Func<Task> competidor) : DbCommandInterceptor
    {
        private int busquedas;

        public int Busquedas => Volatile.Read(ref busquedas);

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result,
            CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("FROM movimientos_personal", StringComparison.Ordinal)
                && command.CommandText.Contains(".clave_de_idempotencia = ", StringComparison.Ordinal)
                && Interlocked.Increment(ref busquedas) == 1)
            {
                await competidor();
            }

            return await base.ReaderExecutedAsync(command, eventData, result, cancellationToken);
        }
    }

    private Task CambiarAntesDelChequeoPrevioAsync(Contexto ctx, string cambio, int idTurno) =>
        cambio == "turno_cerrado" ? CerrarTurnoAsync(ctx, idTurno) : DarDeBajaElMedioAsync(ctx, ctx.IdMedioEfectivo);

    [Theory]
    [InlineData("turno_cerrado")]
    [InlineData("medio_dado_de_baja")]
    public async Task ElPerdedorRechazadoPorUnChequeoPrevioRecibeElPagoDelGanador(string cambio)
    {
        var ctx = await PrepararAsync($"IdemPersPrevio{cambio.Replace("_", "")}");
        var idPersonal = await CrearPersonalAsync(ctx);
        var idTurno = await AbrirTurnoAsync(ctx);
        var cuerpo = DelCajon(ctx, NuevaClave());
        JsonElement? ganador = null;
        Escrituras? tras = null;
        var interceptor = new InterceptorQueCompiteTrasLaBusqueda(async () =>
        {
            ganador = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
            await CambiarAntesDelChequeoPrevioAsync(ctx, cambio, idTurno);
            tras = await ContarAsync(ctx);
        });

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await PagarAsync(ctx.Admin, idPersonal, cuerpo);
        }

        var perdedor = await CuerpoAsync(respuesta, HttpStatusCode.OK);
        Assert.True(Repetido(perdedor));
        Assert.Equal(Id(ganador!.Value), Id(perdedor));
        Assert.Equal(3, interceptor.Busquedas);
        Assert.Equal(tras, await ContarAsync(ctx));
        Assert.Equal(1, tras!.Asientos);
    }

    [Fact]
    public async Task ElPerdedorDeUnChequeoPrevioRecibe409SiElPagoDeLaClaveSeAnulo()
    {
        var ctx = await PrepararAsync("IdemPersPrevioAnulado");
        var idPersonal = await CrearPersonalAsync(ctx);
        var idTurno = await AbrirTurnoAsync(ctx);
        var cuerpo = DelCajon(ctx, NuevaClave());
        var interceptor = new InterceptorQueCompiteTrasLaBusqueda(async () =>
        {
            var ganador = await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, cuerpo), HttpStatusCode.Created);
            await AnularAsync(ctx, idPersonal, Id(ganador));
            await CerrarTurnoAsync(ctx, idTurno);
        });

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await PagarAsync(ctx.Admin, idPersonal, cuerpo);
        }

        Assert.Contains("anulado", await respuesta.Content.ReadAsStringAsync());
        await ReutilizadaAsync(respuesta);
    }

    /// <summary>El control: sin pago con esa clave, el rechazo del chequeo previo es el mismo que recibe el pedido sin clave.</summary>
    [Theory]
    [InlineData("turno_cerrado")]
    [InlineData("medio_dado_de_baja")]
    public async Task SinPagoConEsaClaveElRechazoDelChequeoPrevioSaleSinCambios(string cambio)
    {
        var ctx = await PrepararAsync($"IdemPersPrevioSinGanador{cambio.Replace("_", "")}");
        var idPersonal = await CrearPersonalAsync(ctx);
        var idTurno = await AbrirTurnoAsync(ctx);
        var cuerpo = DelCajon(ctx, NuevaClave());
        var interceptor = new InterceptorQueCompiteTrasLaBusqueda(
            () => CambiarAntesDelChequeoPrevioAsync(ctx, cambio, idTurno));

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await PagarAsync(ctx.Admin, idPersonal, cuerpo);
        }

        var sinClave = await PagarAsync(ctx.Admin, idPersonal, cuerpo with { ClaveDeIdempotencia = null });
        Assert.False(sinClave.IsSuccessStatusCode);
        Assert.Equal(sinClave.StatusCode, respuesta.StatusCode);
        Assert.Equal(await ErrorAsync(sinClave), await ErrorAsync(respuesta));
        Assert.Equal(2, interceptor.Busquedas);
        Assert.Equal(0, (await ContarAsync(ctx)).Asientos);

        // El cuerpo entero salvo el traceId, que es propio de cada pedido.
        static async Task<string> ErrorAsync(HttpResponseMessage r) =>
            string.Join('|', JsonDocument.Parse(await r.Content.ReadAsStringAsync()).RootElement.EnumerateObject()
                .Where(p => p.Name != "traceId").Select(p => $"{p.Name}={p.Value}"));
    }

    /// <summary>Humo de la carrera libre: no garantiza el intercalado; el camino del perdedor lo fuerzan los tests de arriba.</summary>
    [Fact]
    public async Task SeisPedidosSimultaneosConLaMismaClavePaganUnaSolaVez()
    {
        var ctx = await PrepararAsync("IdemPersSimultaneos");
        var idPersonal = await CrearPersonalAsync(ctx, await CrearClienteConDeudaAsync(ctx, 1000m));
        var cuerpo = Completo(ctx, NuevaClave());

        var respuestas = await Task.WhenAll(
            Enumerable.Range(0, 6).Select(_ => Task.Run(() => PagarAsync(ctx.Admin, idPersonal, cuerpo))));
        var cuerpos = await Task.WhenAll(respuestas.Select(r => r.Content.ReadAsStringAsync()));

        Assert.All(respuestas.Zip(cuerpos), par => Assert.True(
            par.First.StatusCode is HttpStatusCode.Created or HttpStatusCode.OK, $"{par.First.StatusCode}: {par.Second}"));
        Assert.Equal(1, respuestas.Count(r => r.StatusCode == HttpStatusCode.Created));
        Assert.Single(cuerpos.Select(c => Id(JsonDocument.Parse(c).RootElement)).Distinct());
        var escrito = await ContarAsync(ctx);
        Assert.Equal((1, 1, 2, 1, 850m), (escrito.Asientos, escrito.Pagos, escrito.Items, escrito.Tesoreria, escrito.SaldoDeClientes));
    }

    [Fact]
    public async Task ElIndiceUnicoRechazaUnSegundoAsientoConLaMismaClaveConSqlState23505()
    {
        var ctx = await PrepararAsync("IdemPersIndice");
        var idPersonal = await CrearPersonalAsync(ctx);
        await CuerpoAsync(await PagarAsync(ctx.Admin, idPersonal, DeTesoreria(ctx, NuevaClave())), HttpStatusCode.Created);

        await using var db = Db(ctx);
        var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.ExecuteSqlRawAsync(
            "INSERT INTO movimientos_personal (id_tenant, id_personal, id_empleado, fecha, tipo, importe, saldo_resultante, " +
            "created_at, clave_de_idempotencia, huella_de_solicitud) " +
            "SELECT id_tenant, id_personal, id_empleado, fecha, tipo, importe, saldo_resultante, created_at, " +
            "clave_de_idempotencia, huella_de_solicitud FROM movimientos_personal WHERE tipo = 'pago'"));

        Assert.Equal(("23505", "ux_movimientos_personal_clave"), (error.SqlState, error.ConstraintName));
    }
}
