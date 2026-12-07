using System.Data.Common;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Caja;
using Ways.Application.Compras;
using Ways.Application.Organizacion;
using Ways.Application.Pagos;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;
using Ways.Domain.Pagos;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.IntegrationTests;

/// <summary>
/// Idempotencia de <c>POST /api/pagos/administracion</c>: la clave opcional <c>claveDeIdempotencia</c> hace que el reintento de un
/// alta cuya respuesta se perdió devuelva el mismo pago sin escribir nada. Requieren Docker.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class PagosIdempotenciaTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdEmpresa, int IdPuntoVenta, HttpClient Admin, int IdProveedor, int IdArticulo, int IdAlicuotaSinIva,
        int IdTipoCFA, int IdMedioEfectivo, int IdMedioTransferencia);

    /// <summary>Lo que el alta puede escribir, contado sobre todo el tenant, bajas incluidas.</summary>
    private sealed record Escrituras(
        int Pagos, int Items, int Aplicaciones, int Tesoreria, int CuentaDeTesoreria, int CuentaDeProveedor, int Personal,
        int Auditoria, decimal SaldoDelProveedor);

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

        var ahora = DateTimeOffset.UtcNow;
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "Idempotencia-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var idAlicuotaSinIva = await db.AlicuotasIva.Where(a => a.Nombre == "0%").Select(a => a.Id).FirstAsync();
        var idTipoCFA = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();

        var proveedor = new Proveedor
        {
            IdTenant = resultado.IdTenant, RazonSocial = nombre, Cuit = CuitsDePrueba.Siguiente(), IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.Add(proveedor);
        var articulo = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{Guid.NewGuid():N}", Nombre = "Articulo", IdArea = area.Id,
            IdAlicuotaIva = idAlicuotaSinIva, UnidadVenta = UnidadVenta.Unidad, EsProducto = true, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();

        await using var dbTenant = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, resultado.IdTenant));
        var idEfectivo = await dbTenant.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();
        var banco = new CuentaTesoreria
        {
            IdTenant = resultado.IdTenant, IdEmpresa = resultado.IdEmpresa, Nombre = "Banco", SaldoInicial = 100000m,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        dbTenant.CuentasTesoreria.Add(banco);
        await dbTenant.SaveChangesAsync();
        var transferencia = await dbTenant.MediosPago.FirstAsync(m => m.Nombre == "Transferencia");
        transferencia.IdCuentaTesoreria = banco.Id;
        await dbTenant.SaveChangesAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, admin, proveedor.Id, articulo.Id, idAlicuotaSinIva,
            idTipoCFA, idEfectivo, transferencia.Id);
    }

    private WaysDbContext Db(Contexto ctx) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));

    private static int _numeroDeCompra;

    private static async Task<int> CrearCompraAsync(Contexto ctx, decimal costo)
    {
        var numero = $"0001-{Interlocked.Increment(ref _numeroDeCompra):D8}";
        var solicitud = new SolicitudDeCompra(
            ctx.IdProveedor, ctx.IdTipoCFA, ctx.IdPuntoVenta, numero, FechaDelNegocio.Hoy(), null,
            [new LineaDeCompraSolicitada(ctx.IdArticulo, "Item de prueba", 1m, null, null, costo, 0m, ctx.IdAlicuotaSinIva, true)]);
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/compras", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        var creada = JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!;

        var confirmar = await ctx.Admin.PostAsync($"/api/compras/{creada.Id}/confirmar", null);
        Assert.True(confirmar.StatusCode == HttpStatusCode.OK, await confirmar.Content.ReadAsStringAsync());
        return creada.Id;
    }

    private static SolicitudDePagoDeAdministracionConLineas Gasto(
        Contexto ctx, string? clave, decimal importe = 100m, string concepto = "Luz") =>
        new(
            FechaDelNegocio.Hoy(), ctx.IdEmpresa, null, CategoriaPago.Servicios, null, null, concepto, null, null,
            [new LineaDePago(ctx.IdMedioEfectivo, importe, null)], ClaveDeIdempotencia: clave);

    /// <summary>Un pago a proveedor con dos medios (uno con cuenta de tesorería) y dos aplicaciones, la primera pedida 10 por encima
    /// del saldo para que se absorba como redondeo: toca todo lo que el alta administrativa escribe.</summary>
    private static SolicitudDePagoDeAdministracionConLineas PagoCompleto(Contexto ctx, string? clave, int idCompra1, int idCompra2) =>
        new(
            FechaDelNegocio.Hoy(), ctx.IdEmpresa, ctx.IdPuntoVenta, CategoriaPago.Proveedor, ctx.IdProveedor, null, "Pago", "Detalle",
            "A-1",
            [new LineaDePago(ctx.IdMedioEfectivo, 200m, null), new LineaDePago(ctx.IdMedioTransferencia, 300m, "TR-1")],
            Aplicaciones: [new AplicacionSolicitada(idCompra1, 210m), new AplicacionSolicitada(idCompra2, 250m)],
            ClaveDeIdempotencia: clave);

    private static string NuevaClave() => Guid.NewGuid().ToString();

    private static Task<HttpResponseMessage> AltaAsync(Contexto ctx, SolicitudDePagoDeAdministracionConLineas solicitud) =>
        ctx.Admin.PostAsJsonAsync("/api/pagos/administracion", solicitud);

    private static async Task<PagoConLineas> LeerAsync(HttpResponseMessage respuesta, HttpStatusCode esperado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, $"{respuesta.StatusCode}: {cuerpo}");
        return JsonSerializer.Deserialize<PagoConLineas>(cuerpo, OpcionesJson)!;
    }

    private static async Task RechazadaAsync(HttpResponseMessage respuesta, HttpStatusCode estado, string codigo)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == estado, $"{respuesta.StatusCode}: {cuerpo}");
        Assert.Equal(codigo, JsonDocument.Parse(cuerpo).RootElement.GetProperty("codigo").GetString());
    }

    private async Task<Escrituras> ContarAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        return new Escrituras(
            await db.Pagos.IgnoreQueryFilters(["BajaLogica"]).CountAsync(),
            await db.ItemsPago.IgnoreQueryFilters(["BajaLogica"]).CountAsync(),
            await db.AplicacionesPago.IgnoreQueryFilters(["BajaLogica"]).CountAsync(),
            await db.MovimientosTesoreria.CountAsync(),
            await db.MovimientosCuenta.CountAsync(),
            await db.MovimientosCuentaCorrienteProveedor.CountAsync(),
            await db.MovimientosPersonal.CountAsync(),
            await db.Auditoria.CountAsync(),
            await db.Proveedores.IgnoreQueryFilters(["BajaLogica"]).Where(p => p.Id == ctx.IdProveedor).Select(p => p.Saldo).SingleAsync());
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

    // ---- reintento ------------------------------------------------------------------------------

    [Fact]
    public async Task ReintentarConLaMismaClaveDevuelveElMismoPagoCon200YNoEscribeNada()
    {
        var ctx = await PrepararAsync("IdemReintento");
        var solicitud = PagoCompleto(ctx, NuevaClave(), await CrearCompraAsync(ctx, 200m), await CrearCompraAsync(ctx, 400m));

        var creado = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);
        var despuesDelAlta = await ContarAsync(ctx);
        var reintento = await AltaAsync(ctx, solicitud);
        var repetido = await LeerAsync(reintento, HttpStatusCode.OK);

        Assert.False(creado.Repetido);
        Assert.True(repetido.Repetido);
        Assert.Equal(creado.Id, repetido.Id);
        Assert.Equal(creado.Lineas, repetido.Lineas);
        Assert.Equal(creado.Aplicaciones, repetido.Aplicaciones);
        Assert.Equal((creado.Importe, creado.Disponible, creado.RedondeoAbsorbido), (repetido.Importe, repetido.Disponible, repetido.RedondeoAbsorbido));
        Assert.Equal(10m, repetido.RedondeoAbsorbido);
        Assert.Null(reintento.Headers.Location);
        Assert.Equal(despuesDelAlta, await ContarAsync(ctx));
        Assert.Equal((1, 2, 2, 1, 1), (despuesDelAlta.Pagos, despuesDelAlta.Items, despuesDelAlta.Aplicaciones, despuesDelAlta.Tesoreria, despuesDelAlta.CuentaDeTesoreria));
    }

    /// <summary>Cada cambio de estado hace que la misma solicitud, enviada por primera vez, se rechace antes de insertar el pago; así
    /// que un 200 acá solo puede venir de la búsqueda de la clave previa a esos chequeos.</summary>
    [Theory]
    [InlineData("periodo_conciliado")]
    [InlineData("proveedor_dado_de_baja")]
    [InlineData("medio_dado_de_baja")]
    [InlineData("compra_anulada")]
    public async Task ElReintentoRespondeAunqueElEstadoActualYaRechazariaLaSolicitud(string cambio)
    {
        var ctx = await PrepararAsync($"IdemEstado{cambio.Replace("_", "")}");
        var idCompra = await CrearCompraAsync(ctx, 200m);
        var solicitud = PagoCompleto(ctx, NuevaClave(), idCompra, await CrearCompraAsync(ctx, 400m));
        var creado = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);

        switch (cambio)
        {
            case "periodo_conciliado":
                await ConciliarHastaMananaAsync(ctx);
                break;
            case "compra_anulada":
                var anular = await ctx.Admin.PostAsync($"/api/compras/{idCompra}/anular", null);
                Assert.True(anular.IsSuccessStatusCode, await anular.Content.ReadAsStringAsync());
                break;
            default:
                await using (var db = Db(ctx))
                {
                    var ahora = DateTimeOffset.UtcNow;
                    if (cambio == "proveedor_dado_de_baja")
                    {
                        await db.Proveedores.Where(p => p.Id == ctx.IdProveedor)
                            .ExecuteUpdateAsync(s => s.SetProperty(p => p.DeletedAt, ahora));
                    }
                    else
                    {
                        await db.MediosPago.Where(m => m.Id == ctx.IdMedioTransferencia)
                            .ExecuteUpdateAsync(s => s.SetProperty(m => m.DeletedAt, ahora));
                    }
                }

                break;
        }

        var antes = await ContarAsync(ctx);
        var repetido = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.OK);

        Assert.Equal(creado.Id, repetido.Id);
        Assert.True(repetido.Repetido);
        Assert.Equal(antes, await ContarAsync(ctx));

        // El control: con otra clave, la misma solicitud sí se rechaza.
        var conOtraClave = await AltaAsync(ctx, solicitud with { ClaveDeIdempotencia = NuevaClave() });
        Assert.False(conOtraClave.IsSuccessStatusCode, await conOtraClave.Content.ReadAsStringAsync());
        Assert.Equal(antes, await ContarAsync(ctx));
    }

    [Fact]
    public async Task LaMismaClaveConOtraSolicitudSeRechazaCon409YNoEscribeNada()
    {
        var ctx = await PrepararAsync("IdemOtraSolicitud");
        var solicitud = PagoCompleto(ctx, NuevaClave(), await CrearCompraAsync(ctx, 200m), await CrearCompraAsync(ctx, 400m));
        await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);
        var antes = await ContarAsync(ctx);

        var otras = new[]
        {
            solicitud with { Concepto = "Otro" },
            solicitud with { Lineas = [solicitud.Lineas[1], solicitud.Lineas[0]] },
            solicitud with { Aplicaciones = [solicitud.Aplicaciones![0]] },
            solicitud with { Aplicaciones = null }
        };

        foreach (var otra in otras)
        {
            await RechazadaAsync(await AltaAsync(ctx, otra), HttpStatusCode.Conflict, "clave_de_idempotencia_reutilizada");
        }

        Assert.Equal(antes, await ContarAsync(ctx));
    }

    [Fact]
    public async Task UnaSolicitudEquivalenteEscritaDeOtraFormaEsUnReintento()
    {
        var ctx = await PrepararAsync("IdemEquivalente");
        var clave = NuevaClave();
        var solicitud = PagoCompleto(ctx, clave, await CrearCompraAsync(ctx, 200m), await CrearCompraAsync(ctx, 400m));
        var creado = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);

        var equivalente = solicitud with
        {
            ClaveDeIdempotencia = $"  {clave.ToUpperInvariant()}  ",
            Lineas = [new LineaDePago(ctx.IdMedioEfectivo, 200.00m, "  "), new LineaDePago(ctx.IdMedioTransferencia, 300.00m, " TR-1 ")],
            Aplicaciones = [solicitud.Aplicaciones![1], solicitud.Aplicaciones[0]]
        };

        var repetido = await LeerAsync(await AltaAsync(ctx, equivalente), HttpStatusCode.OK);
        Assert.Equal(creado.Id, repetido.Id);
    }

    // ---- el pago original cambió después ------------------------------------------------------------

    [Fact]
    public async Task ConElPagoOriginalEliminadoLaMismaClaveRespondeCon409YNoLoRecrea()
    {
        var ctx = await PrepararAsync("IdemEliminado");
        var solicitud = Gasto(ctx, NuevaClave());
        var creado = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);
        var baja = await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{creado.Id}");
        Assert.True(baja.StatusCode == HttpStatusCode.NoContent, await baja.Content.ReadAsStringAsync());
        var antes = await ContarAsync(ctx);

        var respuesta = await AltaAsync(ctx, solicitud);

        Assert.Contains("ya no existe", await respuesta.Content.ReadAsStringAsync());
        await RechazadaAsync(respuesta, HttpStatusCode.Conflict, "clave_de_idempotencia_reutilizada");
        Assert.Equal(antes, await ContarAsync(ctx));
    }

    [Fact]
    public async Task ConElPagoOriginalEditadoElReintentoDevuelveSuEstadoActual()
    {
        var ctx = await PrepararAsync("IdemEditado");
        var solicitud = Gasto(ctx, NuevaClave());
        var creado = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);
        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/pagos/administracion/{creado.Id}",
            new SolicitudDeEdicionDePagoConLineas(
                CategoriaPago.Servicios, null, null, "Gas", null, null, [new LineaDePago(ctx.IdMedioTransferencia, 150m, null)]));
        Assert.True(edicion.StatusCode == HttpStatusCode.OK, await edicion.Content.ReadAsStringAsync());
        var antes = await ContarAsync(ctx);

        var repetido = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.OK);

        Assert.Equal((creado.Id, "Gas", 150m), (repetido.Id, repetido.Concepto, repetido.Importe));
        Assert.Equal(ctx.IdMedioTransferencia, Assert.Single(repetido.Lineas).IdMedioPago);
        Assert.Equal(antes, await ContarAsync(ctx));
    }

    // ---- clave opcional ---------------------------------------------------------------------------

    [Fact]
    public async Task SinClaveCadaPedidoCreaUnPagoYNoGuardaNiClaveNiHuella()
    {
        var ctx = await PrepararAsync("IdemSinClave");
        var solicitud = Gasto(ctx, null);

        var primero = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);
        var segundo = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);

        Assert.NotEqual(primero.Id, segundo.Id);
        Assert.False(segundo.Repetido);
        await using var db = Db(ctx);
        var filas = await db.Pagos.Select(p => new { p.ClaveDeIdempotencia, p.HuellaDeSolicitud }).ToListAsync();
        Assert.Equal(2, filas.Count);
        Assert.All(filas, f => Assert.True(f.ClaveDeIdempotencia is null && f.HuellaDeSolicitud is null));
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("no-es-un-guid")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    public async Task UnaClavePresenteQueNoEsUnGuidSeRechazaCon400YNoCreaNada(string clave)
    {
        var ctx = await PrepararAsync($"IdemInvalida{clave.Length}");

        await RechazadaAsync(await AltaAsync(ctx, Gasto(ctx, clave)), HttpStatusCode.BadRequest, "clave_de_idempotencia_invalida");

        Assert.Equal(0, (await ContarAsync(ctx)).Pagos);
    }

    [Fact]
    public async Task UnPrimerIntentoQueFallaNoDejaLaClaveTomada()
    {
        var ctx = await PrepararAsync("IdemFalla");
        var solicitud = Gasto(ctx, NuevaClave());

        await RechazadaAsync(
            await AltaAsync(ctx, solicitud with { Fecha = FechaDelNegocio.Hoy().AddDays(3) }), HttpStatusCode.BadRequest,
            "gasto_fecha_futura");

        await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);
        Assert.Equal(1, (await ContarAsync(ctx)).Pagos);
    }

    [Fact]
    public async Task LaMismaClaveEnOtroTenantEsIndependiente()
    {
        var a = await PrepararAsync("IdemTenantA");
        var b = await PrepararAsync("IdemTenantB");
        var clave = NuevaClave();

        var pagoA = await LeerAsync(await AltaAsync(a, Gasto(a, clave)), HttpStatusCode.Created);
        var pagoB = await LeerAsync(await AltaAsync(b, Gasto(b, clave)), HttpStatusCode.Created);

        Assert.NotEqual(pagoA.Id, pagoB.Id);
        Assert.Equal((1, 1), ((await ContarAsync(a)).Pagos, (await ContarAsync(b)).Pagos));
    }

    // ---- concurrencia -----------------------------------------------------------------------------

    /// <summary>Justo antes de abrir la primera transacción ejecuta <paramref name="competidor"/>, que compromete sus cambios. El pedido
    /// en curso ya buscó su clave sin encontrarla y todavía no tomó ningún lock: si el competidor solo dio de alta con la misma clave,
    /// el INSERT choca con el índice único; si además cambió el estado, un chequeo de la transacción puede rechazar antes.</summary>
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

    [Fact]
    public async Task ElPerdedorDeLaCarreraRecibeElPagoDelGanadorAunqueEsteYaHayaSaldadoLasCompras()
    {
        var ctx = await PrepararAsync("IdemPerdedor");
        var solicitud = PagoCompleto(ctx, NuevaClave(), await CrearCompraAsync(ctx, 200m), await CrearCompraAsync(ctx, 250m));
        PagoConLineas? ganador = null;
        Escrituras? tras = null;
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(async () =>
        {
            ganador = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);
            tras = await ContarAsync(ctx);
        });

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await AltaAsync(ctx, solicitud);
        }

        var perdedor = await LeerAsync(respuesta, HttpStatusCode.OK);

        Assert.Equal(2, interceptor.Transacciones);
        Assert.True(perdedor.Repetido);
        Assert.Equal(ganador!.Id, perdedor.Id);
        Assert.Equal(tras, await ContarAsync(ctx));
        Assert.Equal(1, tras!.Pagos);
    }

    [Fact]
    public async Task ElPerdedorDeLaCarreraConOtraSolicitudRecibe409()
    {
        var ctx = await PrepararAsync("IdemPerdedorOtra");
        var clave = NuevaClave();
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(
            async () => await LeerAsync(await AltaAsync(ctx, Gasto(ctx, clave, 100m)), HttpStatusCode.Created));

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await AltaAsync(ctx, Gasto(ctx, clave, 101m));
        }

        Assert.Equal(2, interceptor.Transacciones);
        await RechazadaAsync(respuesta, HttpStatusCode.Conflict, "clave_de_idempotencia_reutilizada");
        Assert.Equal(1, (await ContarAsync(ctx)).Pagos);
    }

    /// <summary>Humo de la carrera libre: no garantiza el intercalado; el camino del perdedor lo fuerzan los dos tests de arriba (solo el primero distingue
    /// el manejo en el servicio: en el de 409, el respaldo de ManejadorDeErrores respondería el mismo código).</summary>
    [Fact]
    public async Task SeisPedidosSimultaneosConLaMismaClaveCreanUnSoloPago()
    {
        var ctx = await PrepararAsync("IdemSimultaneos");
        var solicitud = PagoCompleto(ctx, NuevaClave(), await CrearCompraAsync(ctx, 200m), await CrearCompraAsync(ctx, 250m));

        var respuestas = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => Task.Run(() => AltaAsync(ctx, solicitud))));
        var cuerpos = await Task.WhenAll(respuestas.Select(r => r.Content.ReadAsStringAsync()));

        Assert.All(respuestas.Zip(cuerpos), par => Assert.True(
            par.First.StatusCode is HttpStatusCode.Created or HttpStatusCode.OK, $"{par.First.StatusCode}: {par.Second}"));
        Assert.Equal(1, respuestas.Count(r => r.StatusCode == HttpStatusCode.Created));
        Assert.Single(cuerpos.Select(c => JsonSerializer.Deserialize<PagoConLineas>(c, OpcionesJson)!.Id).Distinct());
        var escrito = await ContarAsync(ctx);
        Assert.Equal((1, 2, 2, 1, 1), (escrito.Pagos, escrito.Items, escrito.Aplicaciones, escrito.Tesoreria, escrito.CuentaDeTesoreria));
    }

    [Fact]
    public async Task ElIndiceUnicoRechazaUnSegundoPagoConLaMismaClaveConSqlState23505()
    {
        var ctx = await PrepararAsync("IdemIndice");
        var clave = NuevaClave();
        var creado = await LeerAsync(await AltaAsync(ctx, Gasto(ctx, clave)), HttpStatusCode.Created);

        await using var db = Db(ctx);
        var original = await db.Pagos.AsNoTracking().SingleAsync(p => p.Id == creado.Id);
        original.Id = 0;
        db.Pagos.Add(original);

        var error = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());
        var postgres = Assert.IsType<PostgresException>(error.InnerException);
        Assert.Equal(("23505", "ux_pagos_clave"), (postgres.SqlState, postgres.ConstraintName));
    }

    /// <summary>El perdedor no llega al INSERT: un chequeo de su transacción lo rechaza primero, así que el 200 solo puede venir de
    /// volver a buscar la clave después de ese <c>ErrorDominio</c>.</summary>
    [Theory]
    [InlineData("periodo_conciliado")]
    [InlineData("compra_anulada")]
    public async Task ElPerdedorRechazadoPorElEstadoActualRecibeElPagoDelGanador(string cambio)
    {
        var ctx = await PrepararAsync($"IdemRechazado{cambio.Replace("_", "")}");
        var idCompra = await CrearCompraAsync(ctx, 200m);
        var solicitud = PagoCompleto(ctx, NuevaClave(), idCompra, await CrearCompraAsync(ctx, 400m));
        PagoConLineas? ganador = null;
        Escrituras? tras = null;
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(async () =>
        {
            ganador = await LeerAsync(await AltaAsync(ctx, solicitud), HttpStatusCode.Created);
            if (cambio == "periodo_conciliado")
            {
                await ConciliarHastaMananaAsync(ctx);
            }
            else
            {
                var anular = await ctx.Admin.PostAsync($"/api/compras/{idCompra}/anular", null);
                Assert.True(anular.IsSuccessStatusCode, await anular.Content.ReadAsStringAsync());
            }

            tras = await ContarAsync(ctx);
        });

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await AltaAsync(ctx, solicitud);
        }

        var perdedor = await LeerAsync(respuesta, HttpStatusCode.OK);

        Assert.True(perdedor.Repetido);
        Assert.Equal(ganador!.Id, perdedor.Id);
        Assert.Equal(tras, await ContarAsync(ctx));
        Assert.Equal(1, tras!.Pagos);
    }

    [Theory]
    [InlineData("otra_solicitud")]
    [InlineData("pago_eliminado")]
    public async Task ElPerdedorRechazadoRecibe409SiElPagoDeLaClaveNoEsElSuyoOYaNoExiste(string caso)
    {
        var ctx = await PrepararAsync($"IdemRechazado409{caso.Replace("_", "")}");
        var clave = NuevaClave();
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(async () =>
        {
            var ganador = await LeerAsync(await AltaAsync(ctx, Gasto(ctx, clave, 100m)), HttpStatusCode.Created);
            if (caso == "pago_eliminado")
            {
                var baja = await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{ganador.Id}");
                Assert.True(baja.StatusCode == HttpStatusCode.NoContent, await baja.Content.ReadAsStringAsync());
            }

            await ConciliarHastaMananaAsync(ctx);
        });

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await AltaAsync(ctx, Gasto(ctx, clave, caso == "otra_solicitud" ? 101m : 100m));
        }

        await RechazadaAsync(respuesta, HttpStatusCode.Conflict, "clave_de_idempotencia_reutilizada");
        Assert.Equal(1, (await ContarAsync(ctx)).Pagos);
    }

    [Fact]
    public async Task SinPagoConEsaClaveElRechazoDeLaTransaccionSaleSinCambios()
    {
        var ctx = await PrepararAsync("IdemRechazoSinGanador");
        var interceptor = new InterceptorQueCompiteAntesDeLaTransaccion(() => ConciliarHastaMananaAsync(ctx));

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await AltaAsync(ctx, Gasto(ctx, NuevaClave()));
        }

        await RechazadaAsync(respuesta, HttpStatusCode.Conflict, "periodo_conciliado");
        Assert.Equal(0, (await ContarAsync(ctx)).Pagos);
    }
}
