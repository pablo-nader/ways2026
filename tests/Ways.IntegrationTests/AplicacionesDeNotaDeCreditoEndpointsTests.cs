using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Ways.Api.Seguridad;
using Ways.Application.Abstracciones;
using Ways.Application.Compras;
using Ways.Application.Organizacion;
using Ways.Application.Pagos;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.Organizacion;
using Ways.Domain.Pagos;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.IntegrationTests;

/// <summary>
/// Aplicar el crédito de una nota de crédito de compra a facturas del mismo proveedor: el escenario del dueño, los topes (nota,
/// factura contando pagos y notas), proveedor ajeno, 404-primero, desaplicar, la aplicación automática al confirmar una nota con
/// factura asociada, anular una nota o una factura, el listado (filtro <c>estadoPago</c>, orden y totales por pendiente), pagar
/// una factura consumiendo crédito de notas, la edición de la factura y de un pago aplicado, las lecturas y la autorización.
/// Las facturas y notas «sembradas» tienen el total exacto que se pide (sin IVA ni libro: aplicar no los mira); las creadas por
/// la API pasan por la confirmación real (stock, libro de cuenta corriente, aplicación automática).
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class AplicacionesDeNotaDeCreditoEndpointsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string PasswordRoot = "root";
    private const string MailRoot = "test@test.com";
    private const string PasswordVendedor = "una-contraseña-larga";

    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    private sealed record Contexto(
        int IdTenant, int IdEmpresa, int IdPuntoVenta, HttpClient Admin, int IdProveedor, int IdProveedor2, int IdArticulo,
        int IdAlicuotaIva21, int IdTipoFA, int IdTipoNCA, int IdEfectivo, int IdEmpleado, string Nombre);

    private async Task<Contexto> PrepararAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(MailRoot, PasswordRoot));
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

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "NC-aplicar-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var idAlicuotaIva21 = await db.AlicuotasIva.Where(a => a.Nombre == "21%").Select(a => a.Id).FirstAsync();

        var condicionFiscal = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        db.CondicionesFiscales.Add(condicionFiscal);
        await db.SaveChangesAsync();

        var proveedor = new Proveedor
        {
            IdTenant = resultado.IdTenant, RazonSocial = nombre, Cuit = CuitsDePrueba.Siguiente(), IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        var proveedor2 = new Proveedor
        {
            IdTenant = resultado.IdTenant, RazonSocial = $"{nombre}-otro", Cuit = CuitsDePrueba.Siguiente(), IdCondicionFiscal = condicionFiscal.Id,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Proveedores.AddRange(proveedor, proveedor2);
        await db.SaveChangesAsync();

        var articulo = new Articulo
        {
            IdTenant = resultado.IdTenant, CodigoInterno = $"{nombre}-{Guid.NewGuid():N}", Nombre = "Articulo",
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaIva21, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();

        await using var dbTenant = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, resultado.IdTenant));
        var idEfectivo = await dbTenant.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();

        var idEmpleado = await db.Usuarios.Where(u => u.IdTenant == resultado.IdTenant).Select(u => u.Id).FirstAsync();
        var idTipoFA = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();
        var idTipoNCA = await db.TiposComprobante.Where(t => t.Codigo == "C-NCA").Select(t => t.Id).SingleAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, admin, proveedor.Id, proveedor2.Id, articulo.Id,
            idAlicuotaIva21, idTipoFA, idTipoNCA, idEfectivo, idEmpleado, nombre);
    }

    private WaysDbContext Db(Contexto ctx) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));

    // ---- siembra y atajos de la API ---------------------------------------------------------------------------

    /// <summary>Un comprobante de compra con el total exacto y sin pasar por la confirmación: sin stock, sin IVA, sin asiento de cuenta
    /// corriente. Sirve para todo lo que no mira nada de eso (aplicar, el pendiente, el listado).</summary>
    private async Task<int> SembrarAsync(
        Contexto ctx, int idTipo, decimal total, EstadoCompra estado = EstadoCompra.Confirmada, int? idProveedor = null,
        DateOnly? fecha = null)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var compra = new ComprobanteCompra
        {
            IdTenant = ctx.IdTenant, IdPuntoVenta = ctx.IdPuntoVenta, IdProveedor = idProveedor ?? ctx.IdProveedor,
            IdTipoComprobante = idTipo, NumeroExterno = Guid.NewGuid().ToString("N")[..16], Estado = estado,
            FechaComprobante = fecha ?? new DateOnly(2026, 10, 1),
            FechaRecepcion = estado == EstadoCompra.Borrador ? null : ahora,
            IdEmpleado = ctx.IdEmpleado, Subtotal = total, Total = total, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.ComprobantesCompra.Add(compra);
        await db.SaveChangesAsync();
        return compra.Id;
    }

    private Task<int> FacturaAsync(Contexto ctx, decimal total, EstadoCompra estado = EstadoCompra.Confirmada, int? idProveedor = null) =>
        SembrarAsync(ctx, ctx.IdTipoFA, total, estado, idProveedor);

    private Task<int> NotaAsync(
        Contexto ctx, decimal total, EstadoCompra estado = EstadoCompra.Confirmada, int? idProveedor = null, DateOnly? fecha = null) =>
        SembrarAsync(ctx, ctx.IdTipoNCA, total, estado, idProveedor, fecha);

    /// <summary>Factura creada y confirmada por la API: <c>unidades × costo × 1,21</c> de total.</summary>
    private static async Task<CompraDetalle> FacturaApiAsync(
        Contexto ctx, string numero, decimal unidades = 10m, decimal costo = 1000m)
    {
        var creada = await PostCompraAsync(
            ctx, new SolicitudDeCompra(
                ctx.IdProveedor, ctx.IdTipoFA, ctx.IdPuntoVenta, numero, FechaDelNegocio.Hoy().AddDays(-1), null,
                [new LineaDeCompraSolicitada(ctx.IdArticulo, "Item", unidades, null, null, costo, 0m, ctx.IdAlicuotaIva21, true)]));
        return await ConfirmarAsync(ctx, creada.Id);
    }

    /// <summary>Nota creada y confirmada por la API: <c>unidades × costo × 1,21</c> de total (saca esas unidades del stock).</summary>
    private static async Task<CompraDetalle> NotaApiAsync(
        Contexto ctx, string numero, int? asociada, decimal unidades = 5m, decimal costo = 1000m)
    {
        var creada = await PostCompraAsync(
            ctx, new SolicitudDeCompra(
                ctx.IdProveedor, ctx.IdTipoNCA, ctx.IdPuntoVenta, numero, FechaDelNegocio.Hoy().AddDays(-1), null,
                [new LineaDeCompraSolicitada(ctx.IdArticulo, "Devolución", unidades, null, null, costo, 0m, ctx.IdAlicuotaIva21, null)],
                IdComprobanteCompraAsociado: asociada));
        return await ConfirmarAsync(ctx, creada.Id);
    }

    private static async Task<CompraDetalle> PostCompraAsync(Contexto ctx, SolicitudDeCompra solicitud)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/compras", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!;
    }

    private static async Task<CompraDetalle> ConfirmarAsync(Contexto ctx, int id)
    {
        var respuesta = await ctx.Admin.PostAsync($"/api/compras/{id}/confirmar", null);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<CompraDetalle>(cuerpo, OpcionesJson)!;
    }

    private static Task<HttpResponseMessage> AplicarNotaAsync(
        Contexto ctx, int idNota, params (int IdFactura, decimal Importe)[] aplicaciones) =>
        ctx.Admin.PostAsJsonAsync(
            $"/api/compras/{idNota}/aplicaciones-de-nota-de-credito",
            new SolicitudDeAplicarNotaDeCredito(
                aplicaciones.Select(a => new AplicacionDeNotaDeCreditoPedida(a.IdFactura, a.Importe)).ToList()));

    private static async Task<EstadoDeNotaDeCredito> AplicarNotaOkAsync(
        Contexto ctx, int idNota, params (int IdFactura, decimal Importe)[] aplicaciones)
    {
        var respuesta = await AplicarNotaAsync(ctx, idNota, aplicaciones);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<EstadoDeNotaDeCredito>(cuerpo, OpcionesJson)!;
    }

    private static async Task<EstadoDeNotaDeCredito> EstadoDeLaNotaAsync(Contexto ctx, int idNota) =>
        (await ctx.Admin.GetFromJsonAsync<EstadoDeNotaDeCredito>(
            $"/api/compras/{idNota}/aplicaciones-de-nota-de-credito", OpcionesJson))!;

    private static async Task<CompraDetalle> LeerCompraAsync(Contexto ctx, int id) =>
        (await ctx.Admin.GetFromJsonAsync<CompraDetalle>($"/api/compras/{id}", OpcionesJson))!;

    private static async Task<string> CodigoAsync(HttpResponseMessage respuesta) =>
        JsonDocument.Parse(await respuesta.Content.ReadAsStringAsync()).RootElement.GetProperty("codigo").GetString()!;

    private static async Task AfirmarRechazoAsync(HttpResponseMessage respuesta, HttpStatusCode estado, string codigo)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == estado, cuerpo);
        Assert.Equal(codigo, JsonDocument.Parse(cuerpo).RootElement.GetProperty("codigo").GetString());
    }

    private static async Task<PagoRegistrado> PagoAdminAsync(Contexto ctx, decimal importe, int? idComprobanteCompra = null)
    {
        var solicitud = PagoDeUnMedio.Administracion(
            FechaDelNegocio.Hoy(), ctx.IdEmpresa, ctx.IdPuntoVenta, CategoriaPago.Proveedor, ctx.IdProveedor, null,
            "Pago de prueba", null, ctx.IdEfectivo, null, importe, idComprobanteCompra);
        var respuesta = await ctx.Admin.PostAsJsonAsync("/api/pagos/administracion", solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<PagoRegistrado>(cuerpo, OpcionesJson)!;
    }

    private static async Task AplicarPagoOkAsync(Contexto ctx, int idPago, params (int IdCompra, decimal Importe)[] aplicaciones)
    {
        var respuesta = await ctx.Admin.PostAsJsonAsync(
            $"/api/pagos/{idPago}/aplicaciones",
            new SolicitudDeAplicarPago(aplicaciones.Select(a => new AplicacionSolicitada(a.IdCompra, a.Importe)).ToList()));
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, await respuesta.Content.ReadAsStringAsync());
    }

    private static Task<HttpResponseMessage> PagarAsync(
        Contexto ctx, int idCompra, decimal? efectivo, params (int IdNota, decimal Importe)[] notas) =>
        ctx.Admin.PostAsJsonAsync(
            $"/api/pagos/de-compra/{idCompra}",
            new SolicitudDePagoDeCompraConLineas(
                FechaDelNegocio.Hoy(),
                efectivo is null ? null : [new LineaDePago(ctx.IdEfectivo, efectivo.Value, null)],
                null,
                NotasDeCredito: notas.Select(n => new AplicacionDeNotaDeCreditoExistente(n.IdNota, n.Importe)).ToList()));

    private static async Task<PaginaDeCompras> ListarAsync(Contexto ctx, string consulta) =>
        (await ctx.Admin.GetFromJsonAsync<PaginaDeCompras>($"/api/compras?tamanio=200&{consulta}", OpcionesJson))!;

    // ---- el escenario del dueño ---------------------------------------------------------------------------------

    /// <summary>Factura A 16900, nota 7100, factura B 9200, pago 19000. Se aplica la nota a A y el pago 9800 a A y 9200 a B (la
    /// suma de las facturas, 26100, es el pago más la nota): las dos quedan pagadas y el pendiente de ambas es 0.</summary>
    [Fact]
    public async Task ElEscenarioDelDuenoDejaLasDosFacturasPagadas()
    {
        var ctx = await PrepararAsync(nameof(ElEscenarioDelDuenoDejaLasDosFacturasPagadas));
        var facturaA = await FacturaAsync(ctx, 16900m);
        var nota = await NotaAsync(ctx, 7100m);
        var facturaB = await FacturaAsync(ctx, 9200m);
        var pago = await PagoAdminAsync(ctx, 19000m);
        Assert.Equal(16900m, (await LeerCompraAsync(ctx, facturaA)).SaldoPendiente);
        Assert.Equal(9200m, (await LeerCompraAsync(ctx, facturaB)).SaldoPendiente);

        var estado = await AplicarNotaOkAsync(ctx, nota, (facturaA, 7100m));

        Assert.Equal(7100m, estado.Total);
        Assert.Equal(7100m, estado.Aplicado);
        Assert.Equal(0m, estado.Disponible);
        var aplicada = await LeerCompraAsync(ctx, facturaA);
        Assert.Equal(7100m, aplicada.Pagado);
        Assert.Equal(9800m, aplicada.SaldoPendiente);

        await AplicarPagoOkAsync(ctx, pago.Id, (facturaA, 9800m), (facturaB, 9200m));

        var a = await LeerCompraAsync(ctx, facturaA);
        var b = await LeerCompraAsync(ctx, facturaB);
        Assert.Equal((16900m, 0m), (a.Pagado, a.SaldoPendiente));
        Assert.Equal((9200m, 0m), (b.Pagado, b.SaldoPendiente));

        var pagadas = await ListarAsync(ctx, "estadoPago=pagada");
        Assert.Contains(pagadas.Items, c => c.Id == facturaA);
        Assert.Contains(pagadas.Items, c => c.Id == facturaB);
        var pendientes = await ListarAsync(ctx, "estadoPago=pendiente");
        Assert.DoesNotContain(pendientes.Items, c => c.Id == facturaA || c.Id == facturaB);
        Assert.Equal(0m, pendientes.TotalPendiente);
    }

    // ---- topes y reglas -------------------------------------------------------------------------------------------

    /// <summary>LA CLÁUSULA del tope de la nota: el código lo da el servicio (<c>aplicacion_excede_disponible</c>), no el trigger
    /// (<c>aplicacion_excede_nota_de_credito</c>), y el disponible cuenta lo ya aplicado en otro pedido.</summary>
    [Fact]
    public async Task AplicarMasDeLoQueTieneLaNotaEsConflictoYCuentaLoYaAplicado()
    {
        var ctx = await PrepararAsync(nameof(AplicarMasDeLoQueTieneLaNotaEsConflictoYCuentaLoYaAplicado));
        var nota = await NotaAsync(ctx, 100m);
        var facturaA = await FacturaAsync(ctx, 1000m);
        var facturaB = await FacturaAsync(ctx, 1000m);

        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, nota, (facturaA, 100.01m)), HttpStatusCode.Conflict, "aplicacion_excede_disponible");
        await AplicarNotaOkAsync(ctx, nota, (facturaA, 60m));

        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, nota, (facturaB, 60m)), HttpStatusCode.Conflict, "aplicacion_excede_disponible");
        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, nota, (facturaA, 30m), (facturaB, 30m)), HttpStatusCode.Conflict,
            "aplicacion_excede_disponible");
        var estado = await AplicarNotaOkAsync(ctx, nota, (facturaB, 40m));
        Assert.Equal((100m, 0m), (estado.Aplicado, estado.Disponible));
    }

    /// <summary>LA CLÁUSULA del tope de la factura: su saldo ya descuenta lo aplicado de pagos Y de otras notas.</summary>
    [Fact]
    public async Task AplicarMasDeLoQueFaltaDeLaFacturaContandoPagosYNotasEsConflicto()
    {
        var ctx = await PrepararAsync(nameof(AplicarMasDeLoQueFaltaDeLaFacturaContandoPagosYNotasEsConflicto));
        var factura = await FacturaAsync(ctx, 1000m);
        var pago = await PagoAdminAsync(ctx, 600m);
        await AplicarPagoOkAsync(ctx, pago.Id, (factura, 600m));
        var notaGrande = await NotaAsync(ctx, 500m);
        var notaChica = await NotaAsync(ctx, 500m);

        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, notaGrande, (factura, 401m)), HttpStatusCode.Conflict, "aplicacion_excede_saldo");

        await AplicarNotaOkAsync(ctx, notaGrande, (factura, 300m));
        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, notaChica, (factura, 101m)), HttpStatusCode.Conflict, "aplicacion_excede_saldo");
        await AplicarNotaOkAsync(ctx, notaChica, (factura, 100m));

        var saldada = await LeerCompraAsync(ctx, factura);
        Assert.Equal((1000m, 0m), (saldada.Pagado, saldada.SaldoPendiente));
    }

    [Fact]
    public async Task UnaNotaNoSeAplicaAUnaFacturaDeOtroProveedor()
    {
        var ctx = await PrepararAsync(nameof(UnaNotaNoSeAplicaAUnaFacturaDeOtroProveedor));
        var nota = await NotaAsync(ctx, 100m);
        var facturaDelOtro = await FacturaAsync(ctx, 100m, idProveedor: ctx.IdProveedor2);

        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, nota, (facturaDelOtro, 50m)), HttpStatusCode.Conflict, "compra_de_otro_proveedor");
        Assert.Equal(100m, (await EstadoDeLaNotaAsync(ctx, nota)).Disponible);
    }

    [Fact]
    public async Task LosDestinosYOrigenesQueNoCorrespondenSonRechazados()
    {
        var ctx = await PrepararAsync(nameof(LosDestinosYOrigenesQueNoCorrespondenSonRechazados));
        var notaConfirmada = await NotaAsync(ctx, 100m);
        var notaBorrador = await NotaAsync(ctx, 100m, EstadoCompra.Borrador);
        var notaAnulada = await NotaAsync(ctx, 100m, EstadoCompra.Anulada);
        var factura = await FacturaAsync(ctx, 100m);
        var facturaBorrador = await FacturaAsync(ctx, 100m, EstadoCompra.Borrador);
        var facturaAnulada = await FacturaAsync(ctx, 100m, EstadoCompra.Anulada);

        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, notaBorrador, (factura, 10m)), HttpStatusCode.Conflict, "nota_de_credito_no_confirmada");
        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, notaAnulada, (factura, 10m)), HttpStatusCode.Conflict, "nota_de_credito_no_confirmada");
        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, factura, (factura, 10m)), HttpStatusCode.BadRequest, "compra_no_es_nota_de_credito");
        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, notaConfirmada, (notaBorrador, 10m)), HttpStatusCode.BadRequest, "compra_es_nota_de_credito");
        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, notaConfirmada, (facturaBorrador, 10m)), HttpStatusCode.Conflict, "compra_no_confirmada");
        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, notaConfirmada, (facturaAnulada, 10m)), HttpStatusCode.Conflict, "compra_anulada");
    }

    [Fact]
    public async Task ElCuerpoInvalidoEsBadRequestPeroUnIdInexistenteEs404Primero()
    {
        var ctx = await PrepararAsync(nameof(ElCuerpoInvalidoEsBadRequestPeroUnIdInexistenteEs404Primero));
        var nota = await NotaAsync(ctx, 100m);
        var factura = await FacturaAsync(ctx, 100m);

        // 404-first: la nota o la factura inexistentes ganan sobre un cuerpo inválido.
        var notaInexistente = await ctx.Admin.PostAsJsonAsync(
            "/api/compras/999999/aplicaciones-de-nota-de-credito", new SolicitudDeAplicarNotaDeCredito([]));
        var facturaInexistente = await AplicarNotaAsync(ctx, nota, (999999, 0m));
        Assert.Equal(HttpStatusCode.NotFound, notaInexistente.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, facturaInexistente.StatusCode);

        var vacio = await ctx.Admin.PostAsJsonAsync(
            $"/api/compras/{nota}/aplicaciones-de-nota-de-credito", new SolicitudDeAplicarNotaDeCredito([]));
        var enCero = await AplicarNotaAsync(ctx, nota, (factura, 0m));
        var tresDecimales = await AplicarNotaAsync(ctx, nota, (factura, 1.005m));
        var repetida = await AplicarNotaAsync(ctx, nota, (factura, 1m), (factura, 2m));

        Assert.Equal("aplicacion_sin_compras", await CodigoAsync(vacio));
        Assert.Equal("aplicacion_importe_invalido", await CodigoAsync(enCero));
        Assert.Equal("aplicacion_importe_invalido", await CodigoAsync(tresDecimales));
        Assert.Equal("aplicacion_compra_repetida", await CodigoAsync(repetida));
        Assert.All([vacio, enCero, tresDecimales, repetida], r => Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode));
    }

    [Fact]
    public async Task AplicarDeNuevoAgrandaLaUnicaAplicacionVivaDelPar()
    {
        var ctx = await PrepararAsync(nameof(AplicarDeNuevoAgrandaLaUnicaAplicacionVivaDelPar));
        var nota = await NotaAsync(ctx, 100m);
        var factura = await FacturaAsync(ctx, 500m);

        await AplicarNotaOkAsync(ctx, nota, (factura, 30m));
        var estado = await AplicarNotaOkAsync(ctx, nota, (factura, 20m));

        var aplicacion = Assert.Single(estado.Aplicaciones);
        Assert.Equal((factura, 50m, OrigenAplicacionNotaCredito.Manual), (aplicacion.IdComprobanteCompra, aplicacion.Importe, aplicacion.Origen));
        Assert.Equal(50m, estado.Disponible);
    }

    // ---- desaplicar y ledger ----------------------------------------------------------------------------------------

    [Fact]
    public async Task DesaplicarDevuelveElLugarALaFacturaYElCreditoALaNotaSinTocarElLibroDeCuenta()
    {
        var ctx = await PrepararAsync(nameof(DesaplicarDevuelveElLugarALaFacturaYElCreditoALaNotaSinTocarElLibroDeCuenta));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");
        var nota = await NotaApiAsync(ctx, "0001-00000050", asociada: null);
        var (saldoAntes, movimientosAntes) = await LibroAsync(ctx);
        Assert.Equal(factura.Total - nota.Total, saldoAntes);

        var aplicada = await AplicarNotaOkAsync(ctx, nota.Id, (factura.Id, 3000m));
        Assert.Equal(3000m, (await LeerCompraAsync(ctx, factura.Id)).Pagado);
        Assert.Equal(nota.Total - 3000m, aplicada.Disponible);

        var desaplicada = await ctx.Admin.DeleteAsync(
            $"/api/compras/{nota.Id}/aplicaciones-de-nota-de-credito/{Assert.Single(aplicada.Aplicaciones).Id}");
        var cuerpo = await desaplicada.Content.ReadAsStringAsync();
        Assert.True(desaplicada.StatusCode == HttpStatusCode.OK, cuerpo);
        var estado = JsonSerializer.Deserialize<EstadoDeNotaDeCredito>(cuerpo, OpcionesJson)!;

        Assert.Empty(estado.Aplicaciones);
        Assert.Equal((nota.Total, 0m), (estado.Disponible, estado.Aplicado));
        var factura2 = await LeerCompraAsync(ctx, factura.Id);
        Assert.Equal((0m, factura.Total), (factura2.Pagado, factura2.SaldoPendiente));

        // Ni aplicar ni desaplicar escribieron nada en la cuenta del proveedor.
        Assert.Equal((saldoAntes, movimientosAntes), await LibroAsync(ctx));

        await using var db = Db(ctx);
        Assert.Equal(1, await db.Auditoria.CountAsync(a => a.Accion == "compra.notaaplicacion" && a.IdEntidad == nota.Id));
        Assert.Equal(1, await db.Auditoria.CountAsync(a => a.Accion == "compra.notadesaplicacion" && a.IdEntidad == nota.Id));
    }

    private async Task<(decimal Saldo, int Movimientos)> LibroAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        return (
            await db.Proveedores.Where(p => p.Id == ctx.IdProveedor).Select(p => p.Saldo).SingleAsync(),
            await db.MovimientosCuentaCorrienteProveedor.CountAsync(m => m.IdProveedor == ctx.IdProveedor));
    }

    [Fact]
    public async Task DesaplicarUnaAplicacionInexistenteOAjenaEs404()
    {
        var ctx = await PrepararAsync(nameof(DesaplicarUnaAplicacionInexistenteOAjenaEs404));
        var nota = await NotaAsync(ctx, 100m);
        var otraNota = await NotaAsync(ctx, 100m);
        var factura = await FacturaAsync(ctx, 500m);
        var deLaOtra = Assert.Single((await AplicarNotaOkAsync(ctx, otraNota, (factura, 10m))).Aplicaciones);

        var inexistente = await ctx.Admin.DeleteAsync($"/api/compras/{nota}/aplicaciones-de-nota-de-credito/999999");
        var ajena = await ctx.Admin.DeleteAsync($"/api/compras/{nota}/aplicaciones-de-nota-de-credito/{deLaOtra.Id}");
        var notaInexistente = await ctx.Admin.DeleteAsync($"/api/compras/999999/aplicaciones-de-nota-de-credito/{deLaOtra.Id}");

        Assert.Equal(HttpStatusCode.NotFound, inexistente.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, ajena.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, notaInexistente.StatusCode);
        Assert.Equal(10m, (await EstadoDeLaNotaAsync(ctx, otraNota)).Aplicado);
    }

    // ---- aplicación automática al confirmar -----------------------------------------------------------------------

    [Fact]
    public async Task ConfirmarUnaNotaConFacturaAsociadaLaAplicaPorElMenorEntreSuTotalYElSaldo()
    {
        var ctx = await PrepararAsync(nameof(ConfirmarUnaNotaConFacturaAsociadaLaAplicaPorElMenorEntreSuTotalYElSaldo));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");

        var nota = await NotaApiAsync(ctx, "0001-00000050", factura.Id);

        var estado = await EstadoDeLaNotaAsync(ctx, nota.Id);
        var aplicacion = Assert.Single(estado.Aplicaciones);
        Assert.Equal((factura.Id, nota.Total, OrigenAplicacionNotaCredito.Automatica), (aplicacion.IdComprobanteCompra, aplicacion.Importe, aplicacion.Origen));
        Assert.Equal(0m, estado.Disponible);
        var despues = await LeerCompraAsync(ctx, factura.Id);
        Assert.Equal((nota.Total, factura.Total - nota.Total), (despues.Pagado, despues.SaldoPendiente));
    }

    [Fact]
    public async Task ConfirmarUnaNotaMayorQueElSaldoDeLaFacturaAplicaSoloElSaldoYDejaElRestoDisponible()
    {
        var ctx = await PrepararAsync(nameof(ConfirmarUnaNotaMayorQueElSaldoDeLaFacturaAplicaSoloElSaldoYDejaElRestoDisponible));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");
        var pago = await PagoAdminAsync(ctx, 11100m, factura.Id);
        Assert.Equal(1000m, (await LeerCompraAsync(ctx, factura.Id)).SaldoPendiente);
        Assert.NotEqual(0, pago.Id);

        var nota = await NotaApiAsync(ctx, "0001-00000050", factura.Id);

        var estado = await EstadoDeLaNotaAsync(ctx, nota.Id);
        Assert.Equal(1000m, Assert.Single(estado.Aplicaciones).Importe);
        Assert.Equal(nota.Total - 1000m, estado.Disponible);
        var despues = await LeerCompraAsync(ctx, factura.Id);
        Assert.Equal((factura.Total, 0m), (despues.Pagado, despues.SaldoPendiente));
    }

    [Fact]
    public async Task ConfirmarUnaNotaConLaFacturaYaSaldadaNoEscribeAplicacion()
    {
        var ctx = await PrepararAsync(nameof(ConfirmarUnaNotaConLaFacturaYaSaldadaNoEscribeAplicacion));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");
        await PagoAdminAsync(ctx, factura.Total, factura.Id);
        Assert.Equal(0m, (await LeerCompraAsync(ctx, factura.Id)).SaldoPendiente);

        var nota = await NotaApiAsync(ctx, "0001-00000050", factura.Id);

        var estado = await EstadoDeLaNotaAsync(ctx, nota.Id);
        Assert.Empty(estado.Aplicaciones);
        Assert.Equal(nota.Total, estado.Disponible);
    }

    [Fact]
    public async Task ConfirmarUnaNotaSinFacturaAsociadaNoEscribeAplicacion()
    {
        var ctx = await PrepararAsync(nameof(ConfirmarUnaNotaSinFacturaAsociadaNoEscribeAplicacion));
        await FacturaApiAsync(ctx, "0001-00000001");

        var nota = await NotaApiAsync(ctx, "0001-00000050", asociada: null);

        var estado = await EstadoDeLaNotaAsync(ctx, nota.Id);
        Assert.Empty(estado.Aplicaciones);
        Assert.Equal(nota.Total, estado.Disponible);
    }

    // ---- anular ------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task AnularUnaNotaLiberaSusAplicacionesYLaFacturaVuelveAServirLoQueDebia()
    {
        var ctx = await PrepararAsync(nameof(AnularUnaNotaLiberaSusAplicacionesYLaFacturaVuelveAServirLoQueDebia));
        // La nota (6050) es mayor que su factura asociada (3630): se le aplican 3630 solos y quedan 2420 para aplicar a otra.
        var facturaAsociada = await FacturaApiAsync(ctx, "0001-00000001", unidades: 3m);
        var otraFactura = await FacturaApiAsync(ctx, "0001-00000002");
        var nota = await NotaApiAsync(ctx, "0001-00000050", facturaAsociada.Id);
        await AplicarNotaOkAsync(ctx, nota.Id, (otraFactura.Id, 100m));
        Assert.Equal(facturaAsociada.Total, (await LeerCompraAsync(ctx, facturaAsociada.Id)).Pagado);
        Assert.Equal(100m, (await LeerCompraAsync(ctx, otraFactura.Id)).Pagado);

        var anulacion = await ctx.Admin.PostAsync($"/api/compras/{nota.Id}/anular", null);
        Assert.True(anulacion.StatusCode == HttpStatusCode.OK, await anulacion.Content.ReadAsStringAsync());

        Assert.Equal(0m, (await LeerCompraAsync(ctx, facturaAsociada.Id)).Pagado);
        Assert.Equal(facturaAsociada.Total, (await LeerCompraAsync(ctx, facturaAsociada.Id)).SaldoPendiente);
        Assert.Equal(0m, (await LeerCompraAsync(ctx, otraFactura.Id)).Pagado);
        await using var db = Db(ctx);
        Assert.Equal(0, await db.AplicacionesNotaCreditoCompra.CountAsync(a => a.IdNotaCredito == nota.Id));
        Assert.Equal(2, await db.AplicacionesNotaCreditoCompra.IgnoreQueryFilters(["BajaLogica"]).CountAsync(a => a.IdNotaCredito == nota.Id));
        var estado = await EstadoDeLaNotaAsync(ctx, nota.Id);
        Assert.Equal(0m, estado.Disponible);

        await AfirmarRechazoAsync(
            await AplicarNotaAsync(ctx, nota.Id, (otraFactura.Id, 10m)), HttpStatusCode.Conflict, "nota_de_credito_no_confirmada");
    }

    /// <summary>Elegido: anular una factura LIBERA las aplicaciones de notas que recibió (igual que las de pagos), con el crédito de
    /// vuelta en cada nota; una factura con notas ASOCIADAS confirmadas sigue sin poder anularse.</summary>
    [Fact]
    public async Task AnularUnaFacturaLiberaLasAplicacionesQueRecibioYSigueRechazandoLaDeNotasAsociadas()
    {
        var ctx = await PrepararAsync(nameof(AnularUnaFacturaLiberaLasAplicacionesQueRecibioYSigueRechazandoLaDeNotasAsociadas));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");
        var notaLibre = await NotaAsync(ctx, 3000m);
        await AplicarNotaOkAsync(ctx, notaLibre, (factura.Id, 2000m));

        var anulacion = await ctx.Admin.PostAsync($"/api/compras/{factura.Id}/anular", null);
        Assert.True(anulacion.StatusCode == HttpStatusCode.OK, await anulacion.Content.ReadAsStringAsync());

        var estado = await EstadoDeLaNotaAsync(ctx, notaLibre);
        Assert.Empty(estado.Aplicaciones);
        Assert.Equal(3000m, estado.Disponible);

        var otraFactura = await FacturaApiAsync(ctx, "0001-00000002");
        await NotaApiAsync(ctx, "0001-00000051", otraFactura.Id, unidades: 1m);
        await AfirmarRechazoAsync(
            await ctx.Admin.PostAsync($"/api/compras/{otraFactura.Id}/anular", null), HttpStatusCode.Conflict,
            "compra_con_notas_de_credito");
    }

    // ---- listado: estadoPago, orden y totales -----------------------------------------------------------------------

    /// <summary>El filtro <c>estadoPago</c>, el orden por pendiente, la fila y los totales del listado cuentan las notas aplicadas
    /// igual que el detalle (<c>LectorDePagadoPorCompra</c>): son tres lecturas del mismo pagado y tienen que coincidir.</summary>
    [Fact]
    public async Task ElListadoCuentaLasNotasAplicadasEnElFiltroElOrdenLaFilaYLosTotales()
    {
        var ctx = await PrepararAsync(nameof(ElListadoCuentaLasNotasAplicadasEnElFiltroElOrdenLaFilaYLosTotales));
        var saldada = await FacturaAsync(ctx, 1000m);
        var parcial = await FacturaAsync(ctx, 1000m);
        var intacta = await FacturaAsync(ctx, 1000m);
        var nota = await NotaAsync(ctx, 1400m);
        await AplicarNotaOkAsync(ctx, nota, (saldada, 1000m), (parcial, 400m));
        var filtro = $"idProveedor={ctx.IdProveedor}";

        var pagadas = await ListarAsync(ctx, $"{filtro}&estadoPago=pagada");
        Assert.Equal([saldada], pagadas.Items.Select(c => c.Id).ToList());
        var pendientes = await ListarAsync(ctx, $"{filtro}&estadoPago=pendiente");
        Assert.Equal([parcial, intacta], pendientes.Items.Select(c => c.Id).Order().ToList());
        Assert.Equal(1600m, pendientes.TotalPendiente);

        var ascendente = await ListarAsync(ctx, $"{filtro}&orden=pendiente&direccion=ascendente");
        var facturas = ascendente.Items.Where(c => c.Id != nota).ToList();
        Assert.Equal([saldada, parcial, intacta], facturas.Select(c => c.Id).ToList());
        Assert.Equal([0m, 600m, 1000m], facturas.Select(c => c.SaldoPendiente).ToList());
        var descendente = await ListarAsync(ctx, $"{filtro}&orden=pendiente&direccion=descendente");
        Assert.Equal([intacta, parcial, saldada], descendente.Items.Where(c => c.Id != nota).Select(c => c.Id).ToList());
        Assert.Equal(1600m, ascendente.TotalPendiente);

        foreach (var fila in ascendente.Items.Where(c => c.Id != nota))
        {
            Assert.Equal((await LeerCompraAsync(ctx, fila.Id)).SaldoPendiente, fila.SaldoPendiente);
        }
    }

    // ---- pagar una factura consumiendo crédito de notas --------------------------------------------------------------

    /// <summary>El pedido trae <c>notasDeCredito</c> (campo usado, round-trip) junto con las líneas del pago nuevo: la nota baja el
    /// saldo primero y el pago nuevo cubre el resto, en una sola transacción.</summary>
    [Fact]
    public async Task PagarUnaFacturaConCreditoDeNotaYDineroNuevoLaDejaSaldada()
    {
        var ctx = await PrepararAsync(nameof(PagarUnaFacturaConCreditoDeNotaYDineroNuevoLaDejaSaldada));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");
        var nota = await NotaAsync(ctx, 5000m);

        var respuesta = await PagarAsync(ctx, factura.Id, factura.Total - 5000m, (nota, 5000m));

        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        var raiz = JsonDocument.Parse(cuerpo).RootElement;
        Assert.Equal(factura.Total, raiz.GetProperty("pagado").GetDecimal());
        Assert.Equal(0m, raiz.GetProperty("saldoPendiente").GetDecimal());
        var notasAplicadas = raiz.GetProperty("notasDeCredito").EnumerateArray().ToList();
        var aplicada = Assert.Single(notasAplicadas);
        Assert.Equal(nota, aplicada.GetProperty("idNotaDeCredito").GetInt32());
        Assert.Equal(5000m, aplicada.GetProperty("importe").GetDecimal());
        Assert.Equal("Manual", aplicada.GetProperty("origen").GetString());

        var estado = await EstadoDeLaNotaAsync(ctx, nota);
        Assert.Equal((5000m, 0m), (estado.Aplicado, estado.Disponible));
        var despues = await LeerCompraAsync(ctx, factura.Id);
        Assert.Equal((factura.Total, 0m), (despues.Pagado, despues.SaldoPendiente));
    }

    [Fact]
    public async Task UnPedidoSoloConCreditoDeNotaSeAceptaSinLineas()
    {
        var ctx = await PrepararAsync(nameof(UnPedidoSoloConCreditoDeNotaSeAceptaSinLineas));
        var factura = await FacturaAsync(ctx, 1000m);
        var nota = await NotaAsync(ctx, 1000m);

        var respuesta = await PagarAsync(ctx, factura, null, (nota, 1000m));

        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        Assert.Equal(0m, JsonDocument.Parse(cuerpo).RootElement.GetProperty("saldoPendiente").GetDecimal());
        Assert.Equal(0m, (await LeerCompraAsync(ctx, factura)).SaldoPendiente);
    }

    /// <summary>Una nota en borrador o anulada pedida al pagar una factura se rechaza antes de tomar locks, como al aplicarla.</summary>
    [Fact]
    public async Task ElCreditoDeUnaNotaNoConfirmadaAlPagarUnaFacturaEsRechazado()
    {
        var ctx = await PrepararAsync(nameof(ElCreditoDeUnaNotaNoConfirmadaAlPagarUnaFacturaEsRechazado));
        var factura = await FacturaAsync(ctx, 1000m);
        var notaBorrador = await NotaAsync(ctx, 100m, EstadoCompra.Borrador);
        var notaAnulada = await NotaAsync(ctx, 100m, EstadoCompra.Anulada);

        await AfirmarRechazoAsync(
            await PagarAsync(ctx, factura, null, (notaBorrador, 10m)), HttpStatusCode.Conflict, "nota_de_credito_no_confirmada");
        await AfirmarRechazoAsync(
            await PagarAsync(ctx, factura, null, (notaAnulada, 10m)), HttpStatusCode.Conflict, "nota_de_credito_no_confirmada");
        Assert.Equal(1000m, (await LeerCompraAsync(ctx, factura)).SaldoPendiente);
    }

    [Fact]
    public async Task ElCreditoDeNotaDelPagoRespetaLosTopesDeLaNotaDeLaFacturaYDelProveedor()
    {
        var ctx = await PrepararAsync(nameof(ElCreditoDeNotaDelPagoRespetaLosTopesDeLaNotaDeLaFacturaYDelProveedor));
        var factura = await FacturaAsync(ctx, 1000m);
        var notaChica = await NotaAsync(ctx, 100m);
        var notaGrande = await NotaAsync(ctx, 5000m);
        var notaDelOtro = await NotaAsync(ctx, 100m, idProveedor: ctx.IdProveedor2);

        await AfirmarRechazoAsync(
            await PagarAsync(ctx, factura, null, (notaChica, 100.01m)), HttpStatusCode.Conflict, "aplicacion_excede_disponible");
        await AfirmarRechazoAsync(
            await PagarAsync(ctx, factura, null, (notaGrande, 1000.01m)), HttpStatusCode.Conflict, "aplicacion_excede_saldo");
        await AfirmarRechazoAsync(
            await PagarAsync(ctx, factura, null, (notaDelOtro, 10m)), HttpStatusCode.Conflict, "compra_de_otro_proveedor");
        await AfirmarRechazoAsync(
            await PagarAsync(ctx, factura, null, (notaChica, 10m), (notaChica, 10m)), HttpStatusCode.BadRequest, "aplicacion_nota_repetida");
        await AfirmarRechazoAsync(
            await PagarAsync(ctx, factura, null, (notaChica, 0m)), HttpStatusCode.BadRequest, "aplicacion_importe_invalido");
        await AfirmarRechazoAsync(
            await PagarAsync(ctx, factura, null, (999999, 10m)), HttpStatusCode.NotFound, "no_encontrado");
        Assert.Equal(1000m, (await LeerCompraAsync(ctx, factura)).SaldoPendiente);
        Assert.Equal(100m, (await EstadoDeLaNotaAsync(ctx, notaChica)).Disponible);
    }

    // ---- lecturas -------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task LasListasDeNotasDisponiblesSoloTraenNotasConfirmadasDelProveedorConCredito()
    {
        var ctx = await PrepararAsync(nameof(LasListasDeNotasDisponiblesSoloTraenNotasConfirmadasDelProveedorConCredito));
        var factura = await FacturaAsync(ctx, 5000m);
        var vieja = await NotaAsync(ctx, 100m, fecha: new DateOnly(2026, 9, 1));
        var agotada = await NotaAsync(ctx, 200m, fecha: new DateOnly(2026, 9, 2));
        var parcial = await NotaAsync(ctx, 300m, fecha: new DateOnly(2026, 9, 3));
        await NotaAsync(ctx, 400m, EstadoCompra.Borrador);
        await NotaAsync(ctx, 500m, EstadoCompra.Anulada);
        await NotaAsync(ctx, 600m, idProveedor: ctx.IdProveedor2);
        await AplicarNotaOkAsync(ctx, agotada, (factura, 200m));
        await AplicarNotaOkAsync(ctx, parcial, (factura, 120m));

        var delProveedor = (await ctx.Admin.GetFromJsonAsync<NotasDeCreditoDisponibles>(
            $"/api/proveedores/{ctx.IdProveedor}/notas-de-credito-disponibles", OpcionesJson))!;
        var paraLaFactura = (await ctx.Admin.GetFromJsonAsync<NotasDeCreditoDisponibles>(
            $"/api/compras/{factura}/notas-de-credito-aplicables", OpcionesJson))!;

        Assert.Equal(delProveedor.Notas, paraLaFactura.Notas);
        Assert.Equal([vieja, parcial], delProveedor.Notas.Select(n => n.IdNotaDeCredito).ToList());
        Assert.Equal([100m, 300m], delProveedor.Notas.Select(n => n.Total).ToList());
        Assert.Equal([100m, 180m], delProveedor.Notas.Select(n => n.Disponible).ToList());
        Assert.All(delProveedor.Notas, n => Assert.Equal(ctx.IdProveedor, n.IdProveedor));

        var deLaNota = await ctx.Admin.GetAsync($"/api/compras/{vieja}/notas-de-credito-aplicables");
        await AfirmarRechazoAsync(deLaNota, HttpStatusCode.BadRequest, "compra_es_nota_de_credito");
        Assert.Equal(
            HttpStatusCode.NotFound, (await ctx.Admin.GetAsync("/api/proveedores/999999/notas-de-credito-disponibles")).StatusCode);
    }

    [Fact]
    public async Task LasNotasAplicadasDeUnaFacturaTraenElNumeroDeCadaNotaYElOrigen()
    {
        var ctx = await PrepararAsync(nameof(LasNotasAplicadasDeUnaFacturaTraenElNumeroDeCadaNotaYElOrigen));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");
        var notaAsociada = await NotaApiAsync(ctx, "0001-00000050", factura.Id, unidades: 2m);
        var notaLibre = await NotaApiAsync(ctx, "0001-00000051", asociada: null, unidades: 1m);
        await AplicarNotaOkAsync(ctx, notaLibre.Id, (factura.Id, 500m));

        var aplicadas = (await ctx.Admin.GetFromJsonAsync<NotasDeCreditoAplicadas>(
            $"/api/compras/{factura.Id}/notas-de-credito-aplicadas", OpcionesJson))!;

        Assert.Equal(factura.Id, aplicadas.IdComprobanteCompra);
        Assert.Equal(notaAsociada.Total + 500m, aplicadas.TotalAplicado);
        Assert.Equal(
            [
                (notaAsociada.Id, notaAsociada.NumeroExterno, notaAsociada.Total, OrigenAplicacionNotaCredito.Automatica),
                (notaLibre.Id, notaLibre.NumeroExterno, 500m, OrigenAplicacionNotaCredito.Manual)
            ],
            aplicadas.Aplicaciones.Select(a => (a.IdNotaDeCredito, a.NumeroExterno, a.Importe, a.Origen)).ToList());

        var deUnaNota = await ctx.Admin.GetAsync($"/api/compras/{notaLibre.Id}/notas-de-credito-aplicadas");
        await AfirmarRechazoAsync(deUnaNota, HttpStatusCode.BadRequest, "compra_es_nota_de_credito");
        var estadoDeUnaFactura = await ctx.Admin.GetAsync($"/api/compras/{factura.Id}/aplicaciones-de-nota-de-credito");
        await AfirmarRechazoAsync(estadoDeUnaFactura, HttpStatusCode.BadRequest, "compra_no_es_nota_de_credito");
    }

    // ---- edición de la factura y de un pago aplicado ---------------------------------------------------------------------

    private static SolicitudDeCompra EdicionDeFactura(Contexto ctx, CompraDetalle factura, decimal unidades, int? idProveedor = null) =>
        new(
            idProveedor ?? factura.IdProveedor, ctx.IdTipoFA, ctx.IdPuntoVenta, factura.NumeroExterno, factura.FechaComprobante, null,
            [new LineaDeCompraSolicitada(ctx.IdArticulo, "Item", unidades, null, null, 1000m, 0m, ctx.IdAlicuotaIva21, true)]);

    /// <summary>El total nuevo de una factura con notas aplicadas: los pagos se recortan hasta total menos lo de las notas (que
    /// nunca se recorta solo), y si las notas solas superan el total nuevo la edición se rechaza.</summary>
    [Fact]
    public async Task BajarElTotalDeUnaFacturaRecortaLosPagosSobreLoQueDejanLasNotasYRechazaSiLasNotasSolasNoCaben()
    {
        var ctx = await PrepararAsync(nameof(BajarElTotalDeUnaFacturaRecortaLosPagosSobreLoQueDejanLasNotasYRechazaSiLasNotasSolasNoCaben));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");
        var nota = await NotaAsync(ctx, 6050m);
        await AplicarNotaOkAsync(ctx, nota, (factura.Id, 6050m));
        var pago = await PagoAdminAsync(ctx, 6050m);
        await AplicarPagoOkAsync(ctx, pago.Id, (factura.Id, 6050m));
        Assert.Equal(0m, (await LeerCompraAsync(ctx, factura.Id)).SaldoPendiente);

        // 7 unidades = 8470: lo de las notas (6050) se conserva y el pago queda en 2420.
        var edicion = await ctx.Admin.PutAsJsonAsync($"/api/compras/{factura.Id}", EdicionDeFactura(ctx, factura, 7m));
        Assert.True(edicion.StatusCode == HttpStatusCode.OK, await edicion.Content.ReadAsStringAsync());

        var despues = await LeerCompraAsync(ctx, factura.Id);
        Assert.Equal((8470m, 0m), (despues.Total, despues.SaldoPendiente));
        Assert.Equal(6050m, (await EstadoDeLaNotaAsync(ctx, nota)).Aplicado);
        await using (var db = Db(ctx))
        {
            Assert.Equal(2420m, await db.AplicacionesPago.Where(a => a.IdComprobanteCompra == factura.Id).SumAsync(a => a.Importe));
        }

        // 4 unidades = 4840 < 6050 de notas: 409 y nada cambia.
        var rechazada = await ctx.Admin.PutAsJsonAsync($"/api/compras/{factura.Id}", EdicionDeFactura(ctx, factura, 4m));
        await AfirmarRechazoAsync(rechazada, HttpStatusCode.Conflict, "compra_con_notas_de_credito_aplicadas");
        Assert.Equal(8470m, (await LeerCompraAsync(ctx, factura.Id)).Total);
    }

    [Fact]
    public async Task CambiarElProveedorDeUnaFacturaLiberaLasNotasAplicadasYElCreditoVuelveALaNota()
    {
        var ctx = await PrepararAsync(nameof(CambiarElProveedorDeUnaFacturaLiberaLasNotasAplicadasYElCreditoVuelveALaNota));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");
        var nota = await NotaAsync(ctx, 3000m);
        await AplicarNotaOkAsync(ctx, nota, (factura.Id, 3000m));

        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/compras/{factura.Id}", EdicionDeFactura(ctx, factura, 10m, idProveedor: ctx.IdProveedor2));
        Assert.True(edicion.StatusCode == HttpStatusCode.OK, await edicion.Content.ReadAsStringAsync());

        var estado = await EstadoDeLaNotaAsync(ctx, nota);
        Assert.Empty(estado.Aplicaciones);
        Assert.Equal(3000m, estado.Disponible);
        Assert.Equal(0m, (await LeerCompraAsync(ctx, factura.Id)).Pagado);
    }

    /// <summary>Editar un pago hacia arriba solo agranda su aplicación hasta el lugar que le deja la factura: el lugar descuenta
    /// también lo aplicado de notas. Sin eso la aplicación crecería sobre un total ya cubierto y el trigger rechazaría el commit.</summary>
    [Fact]
    public async Task SubirElImporteDeUnPagoNoAgrandaSuAplicacionSobreElLugarQueTomaronLasNotas()
    {
        var ctx = await PrepararAsync(nameof(SubirElImporteDeUnPagoNoAgrandaSuAplicacionSobreElLugarQueTomaronLasNotas));
        var factura = await FacturaApiAsync(ctx, "0001-00000001");
        var pago = await PagoAdminAsync(ctx, 2000m, factura.Id);
        var nota = await NotaAsync(ctx, factura.Total - 2000m);
        await AplicarNotaOkAsync(ctx, nota, (factura.Id, factura.Total - 2000m));
        Assert.Equal(0m, (await LeerCompraAsync(ctx, factura.Id)).SaldoPendiente);

        var edicion = await ctx.Admin.PutAsJsonAsync(
            $"/api/pagos/administracion/{pago.Id}",
            new SolicitudDeEdicionDePagoConLineas(
                CategoriaPago.Proveedor, ctx.IdProveedor, null, "Pago de prueba", null, null,
                [new LineaDePago(ctx.IdEfectivo, 5000m, null)]));
        Assert.True(edicion.StatusCode == HttpStatusCode.OK, await edicion.Content.ReadAsStringAsync());

        await using var db = Db(ctx);
        Assert.Equal(2000m, await db.AplicacionesPago.Where(a => a.IdPago == pago.Id).SumAsync(a => a.Importe));
        Assert.Equal(0m, (await LeerCompraAsync(ctx, factura.Id)).SaldoPendiente);
    }

    // ---- ef-retry-safe-writes ----------------------------------------------------------------------------------------

    /// <summary>Forma (b) de ef-retry-safe-writes con un fallo transitorio real: el primer INSERT de la aplicación falla con 40001 y la
    /// escritura NO se reintenta (un solo intento, <c>503 resultado_incierto</c> central) ni deja nada escrito; el mismo pedido sin el
    /// fallo escribe exactamente una aplicación y una fila de auditoría.</summary>
    [Fact]
    public async Task UnFalloTransitorioAlAplicarNoSeReintentaYNoDejaNada()
    {
        var ctx = await PrepararAsync(nameof(UnFalloTransitorioAlAplicarNoSeReintentaYNoDejaNada));
        var nota = await NotaAsync(ctx, 100m);
        var factura = await FacturaAsync(ctx, 500m);
        var interceptor = new InterceptorQueRompeLaPrimeraEscritura("aplicaciones_nota_credito_compra", "40001");

        HttpResponseMessage respuesta;
        using (fixture.ConInterceptorEnElHost(interceptor))
        {
            respuesta = await AplicarNotaAsync(ctx, nota, (factura, 30m));
        }

        await AfirmarRechazoAsync(respuesta, HttpStatusCode.ServiceUnavailable, "resultado_incierto");
        Assert.Equal(1, interceptor.Intentos);
        await using (var db = Db(ctx))
        {
            Assert.Equal(0, await db.AplicacionesNotaCreditoCompra.CountAsync(a => a.IdNotaCredito == nota));
            Assert.Equal(0, await db.Auditoria.CountAsync(a => a.Accion == "compra.notaaplicacion" && a.IdEntidad == nota));
        }

        await AplicarNotaOkAsync(ctx, nota, (factura, 30m));
        await using var despues = Db(ctx);
        Assert.Equal(1, await despues.AplicacionesNotaCreditoCompra.CountAsync(a => a.IdNotaCredito == nota));
        Assert.Equal(1, await despues.Auditoria.CountAsync(a => a.Accion == "compra.notaaplicacion" && a.IdEntidad == nota));
    }

    // ---- autorización -------------------------------------------------------------------------------------------------

    [Fact]
    public async Task SoloElAdminAplicaYConsultaElCreditoDeLasNotas()
    {
        var ctx = await PrepararAsync(nameof(SoloElAdminAplicaYConsultaElCreditoDeLasNotas));
        var nota = await NotaAsync(ctx, 100m);
        var factura = await FacturaAsync(ctx, 100m);
        var aplicacion = Assert.Single((await AplicarNotaOkAsync(ctx, nota, (factura, 10m))).Aplicaciones);

        var mail = $"{ctx.Nombre.ToLowerInvariant()}-vendedor@ways.test";
        var alta = await ctx.Admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario("vendedor-notas", mail, (int)RolConocido.Vendedor, PasswordVendedor));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        var vendedor = fixture.CreateClient();
        Assert.Equal(
            HttpStatusCode.OK, (await vendedor.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, PasswordVendedor))).StatusCode);

        var respuestas = new[]
        {
            await vendedor.GetAsync($"/api/compras/{nota}/aplicaciones-de-nota-de-credito"),
            await vendedor.PostAsJsonAsync(
                $"/api/compras/{nota}/aplicaciones-de-nota-de-credito",
                new SolicitudDeAplicarNotaDeCredito([new AplicacionDeNotaDeCreditoPedida(factura, 10m)])),
            await vendedor.DeleteAsync($"/api/compras/{nota}/aplicaciones-de-nota-de-credito/{aplicacion.Id}"),
            await vendedor.GetAsync($"/api/compras/{factura}/notas-de-credito-aplicables"),
            await vendedor.GetAsync($"/api/compras/{factura}/notas-de-credito-aplicadas"),
            await vendedor.GetAsync($"/api/proveedores/{ctx.IdProveedor}/notas-de-credito-disponibles")
        };

        Assert.All(respuestas, r => Assert.Equal(HttpStatusCode.Forbidden, r.StatusCode));
        Assert.Equal(10m, (await EstadoDeLaNotaAsync(ctx, nota)).Aplicado);
    }

    // ---- concurrencia ----------------------------------------------------------------------------------------------------

    /// <summary>Carrera sobre la NOTA: dos pedidos que por separado entran en su crédito (60 y 60 de 100) y juntos no. Los dos toman
    /// facturas distintas y se serializan en el lock de la nota: exactamente uno aplica y el otro lee lo ya aplicado y responde
    /// 409 <c>aplicacion_excede_disponible</c>, nunca un 500 del trigger.</summary>
    [Fact]
    public async Task DosPedidosConcurrentesSobreLaMismaNotaAplicanUnoSolo()
    {
        var ctx = await PrepararAsync(nameof(DosPedidosConcurrentesSobreLaMismaNotaAplicanUnoSolo));
        var nota = await NotaAsync(ctx, 100m);
        var facturaA = await FacturaAsync(ctx, 1000m);
        var facturaB = await FacturaAsync(ctx, 1000m);

        var respuestas = await Task.WhenAll(AplicarNotaAsync(ctx, nota, (facturaA, 60m)), AplicarNotaAsync(ctx, nota, (facturaB, 60m)));

        Assert.Equal(1, respuestas.Count(r => r.StatusCode == HttpStatusCode.OK));
        var rechazada = Assert.Single(respuestas, r => r.StatusCode != HttpStatusCode.OK);
        await AfirmarRechazoAsync(rechazada, HttpStatusCode.Conflict, "aplicacion_excede_disponible");
        Assert.Equal(60m, (await EstadoDeLaNotaAsync(ctx, nota)).Aplicado);
    }

    /// <summary>Carrera sobre la FACTURA: dos notas que cada una entra en el saldo (600 y 600 de 1000) y juntas no. Se serializan en
    /// el lock de la factura: uno aplica y el otro responde 409 <c>aplicacion_excede_saldo</c>.</summary>
    [Fact]
    public async Task DosNotasConcurrentesSobreLaMismaFacturaAplicanUnaSola()
    {
        var ctx = await PrepararAsync(nameof(DosNotasConcurrentesSobreLaMismaFacturaAplicanUnaSola));
        var factura = await FacturaAsync(ctx, 1000m);
        var notaA = await NotaAsync(ctx, 600m);
        var notaB = await NotaAsync(ctx, 600m);

        var respuestas = await Task.WhenAll(AplicarNotaAsync(ctx, notaA, (factura, 600m)), AplicarNotaAsync(ctx, notaB, (factura, 600m)));

        Assert.Equal(1, respuestas.Count(r => r.StatusCode == HttpStatusCode.OK));
        var rechazada = Assert.Single(respuestas, r => r.StatusCode != HttpStatusCode.OK);
        await AfirmarRechazoAsync(rechazada, HttpStatusCode.Conflict, "aplicacion_excede_saldo");
        Assert.Equal(400m, (await LeerCompraAsync(ctx, factura)).SaldoPendiente);
    }

    /// <summary>Carrera sobre la FACTURA ASOCIADA: dos notas que se confirman a la vez contra la misma factura y que juntas superan su
    /// saldo (2420 + 2420 de 3630). La aplicación automática mide el saldo DESPUÉS del lock de la fila del proveedor, que serializa las
    /// dos confirmaciones: la segunda ve lo que aplicó la primera y aplica solo el resto, así que las dos confirman y la factura queda
    /// saldada. Si la medición se hiciera antes de ese lock las dos leerían el mismo saldo y el trigger rechazaría el commit de una.
    /// Best-effort: depende de que las dos transacciones se solapen; no prueba el modo del lock de la factura (<c>FOR SHARE</c>).</summary>
    [Fact]
    public async Task DosNotasQueSeConfirmanAlMismoTiempoContraLaMismaFacturaSeRepartenSuSaldo()
    {
        var ctx = await PrepararAsync(nameof(DosNotasQueSeConfirmanAlMismoTiempoContraLaMismaFacturaSeRepartenSuSaldo));
        await FacturaApiAsync(ctx, "0001-00000001");
        var factura = await FacturaApiAsync(ctx, "0001-00000002", unidades: 3m);
        var notaA = await PostCompraAsync(ctx, NotaBorrador(ctx, "0001-00000050", factura.Id, unidades: 2m));
        var notaB = await PostCompraAsync(ctx, NotaBorrador(ctx, "0001-00000051", factura.Id, unidades: 2m));

        var respuestas = await Task.WhenAll(
            ctx.Admin.PostAsync($"/api/compras/{notaA.Id}/confirmar", null),
            ctx.Admin.PostAsync($"/api/compras/{notaB.Id}/confirmar", null));

        foreach (var respuesta in respuestas)
        {
            Assert.True(respuesta.StatusCode == HttpStatusCode.OK, await respuesta.Content.ReadAsStringAsync());
        }

        var despues = await LeerCompraAsync(ctx, factura.Id);
        Assert.Equal((factura.Total, 0m), (despues.Pagado, despues.SaldoPendiente));
        var aplicado = (await EstadoDeLaNotaAsync(ctx, notaA.Id)).Aplicado + (await EstadoDeLaNotaAsync(ctx, notaB.Id)).Aplicado;
        Assert.Equal(factura.Total, aplicado);
    }

    private static SolicitudDeCompra NotaBorrador(Contexto ctx, string numero, int asociada, decimal unidades) =>
        new(
            ctx.IdProveedor, ctx.IdTipoNCA, ctx.IdPuntoVenta, numero, FechaDelNegocio.Hoy().AddDays(-1), null,
            [new LineaDeCompraSolicitada(ctx.IdArticulo, "Devolución", unidades, null, null, 1000m, 0m, ctx.IdAlicuotaIva21, null)],
            IdComprobanteCompraAsociado: asociada);

    // ---- traducción de los respaldos de esquema --------------------------------------------------------------------------

    private sealed class ProblemDetailsFalso : IProblemDetailsService
    {
        public ProblemDetailsContext? Ultimo { get; private set; }

        public ValueTask<bool> TryWriteAsync(ProblemDetailsContext context)
        {
            Ultimo = context;
            return ValueTask.FromResult(true);
        }

        public ValueTask WriteAsync(ProblemDetailsContext context)
        {
            Ultimo = context;
            return ValueTask.CompletedTask;
        }
    }

    [Theory]
    [InlineData("23505", "ux_aplicaciones_nota_credito_compra_par", StatusCodes.Status409Conflict, "aplicacion_nota_de_credito_duplicada")]
    [InlineData("23514", "ck_aplicaciones_nota_credito_compra_importe_positivo", StatusCodes.Status400BadRequest, "aplicacion_importe_invalido")]
    [InlineData("23514", "tg_aplicaciones_nota_credito_no_excede_nota", StatusCodes.Status409Conflict, "aplicacion_excede_nota_de_credito")]
    [InlineData("23514", "tg_aplicaciones_nota_credito_no_excede_compra", StatusCodes.Status409Conflict, "aplicacion_nota_de_credito_no_admitida")]
    public async Task LosRespaldosDeAplicacionesDeNotasSeTraducenAlCodigoDeNegocio(
        string sqlState, string constraint, int estado, string codigo)
    {
        var postgres = new PostgresException("rechazo de la base", "ERROR", "ERROR", sqlState, constraintName: constraint);
        var falso = new ProblemDetailsFalso();
        var manejador = new ManejadorDeErrores(falso, NullLogger<ManejadorDeErrores>.Instance);
        var contexto = new DefaultHttpContext();

        var manejado = await manejador.TryHandleAsync(contexto, new DbUpdateException("respaldo", postgres), CancellationToken.None);

        Assert.True(manejado);
        Assert.Equal(estado, contexto.Response.StatusCode);
        Assert.Equal(codigo, falso.Ultimo!.ProblemDetails.Extensions["codigo"] as string);
    }
}
