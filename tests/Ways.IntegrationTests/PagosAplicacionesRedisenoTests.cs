using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Caja;
using Ways.Application.Compras;
using Ways.Application.Organizacion;
using Ways.Application.Pagos;
using Ways.Application.Usuarios;
using Ways.Domain.Articulos;
using Ways.Domain.Auditoria;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Organizacion;
using Ways.Domain.Pagos;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.IntegrationTests;

/// <summary>
/// Rediseño de Pagos, S2: el alta de administración con aplicaciones atómicas y el cambio de importe de una aplicación
/// (<c>PUT /api/pagos/{id}/aplicaciones/{idAplicacion}</c>), con el caso del dueño en los dos sentidos: un pago de 10.000
/// aplicado a una compra de 9.999,95 deja 0,05 sin aplicar (que <c>ajuste-de-redondeo</c> cierra) y aplicar de más que el
/// saldo entra solo dentro de la tolerancia (500 por defecto). Requieren Docker: la prueba es el job <c>backend-integration</c> de CI.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class PagosAplicacionesRedisenoTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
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
        int IdTenant, int IdEmpresa, int IdPuntoVenta, HttpClient Admin, int IdProveedor, int IdProveedor2,
        int IdArticulo, int IdAlicuotaSinIva, int IdTipoCFA, int IdMedioEfectivo, string Nombre);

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

        var area = new Area { IdTenant = resultado.IdTenant, Nombre = "Rediseno-area", Orden = 1, CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var idAlicuotaSinIva = await db.AlicuotasIva.Where(a => a.Nombre == "0%").Select(a => a.Id).FirstAsync();

        await using var dbTenant = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, resultado.IdTenant));
        var idMedioEfectivo = await dbTenant.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();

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
            IdArea = area.Id, IdAlicuotaIva = idAlicuotaSinIva, UnidadVenta = UnidadVenta.Unidad, EsProducto = true,
            CreatedAt = ahora, UpdatedAt = ahora
        };
        db.Articulos.Add(articulo);
        await db.SaveChangesAsync();

        var idTipoCFA = await db.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();

        return new Contexto(
            resultado.IdTenant, resultado.IdEmpresa, resultado.IdPuntoVenta, admin, proveedor.Id, proveedor2.Id,
            articulo.Id, idAlicuotaSinIva, idTipoCFA, idMedioEfectivo, nombre);
    }

    private WaysDbContext Db(Contexto ctx) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));

    private static int _numeroDeCompra;

    /// <summary>Compra confirmada de UNA unidad al costo pedido: con la factura C el total es el costo.</summary>
    private static async Task<CompraDetalle> CrearCompraAsync(Contexto ctx, decimal costo, int? idProveedor = null)
    {
        var numero = $"0001-{Interlocked.Increment(ref _numeroDeCompra):D8}";
        var solicitud = new SolicitudDeCompra(
            idProveedor ?? ctx.IdProveedor, ctx.IdTipoCFA, ctx.IdPuntoVenta, numero, FechaDelNegocio.Hoy(), null,
            [new LineaDeCompraSolicitada(ctx.IdArticulo, "Item de prueba", 1m, null, null, costo, 0m, ctx.IdAlicuotaSinIva, true)]);
        var respuestaCrear = await ctx.Admin.PostAsJsonAsync("/api/compras", solicitud);
        var cuerpoCrear = await respuestaCrear.Content.ReadAsStringAsync();
        Assert.True(respuestaCrear.StatusCode == HttpStatusCode.Created, cuerpoCrear);
        var creada = JsonSerializer.Deserialize<CompraDetalle>(cuerpoCrear, OpcionesJson)!;

        var respuestaConfirmar = await ctx.Admin.PostAsync($"/api/compras/{creada.Id}/confirmar", null);
        var cuerpoConfirmar = await respuestaConfirmar.Content.ReadAsStringAsync();
        Assert.True(respuestaConfirmar.StatusCode == HttpStatusCode.OK, cuerpoConfirmar);
        var confirmada = JsonSerializer.Deserialize<CompraDetalle>(cuerpoConfirmar, OpcionesJson)!;
        Assert.Equal(costo, confirmada.Total);
        return confirmada;
    }

    private static SolicitudDePagoDeAdministracionConLineas SolicitudDeAlta(
        Contexto ctx, decimal importe, IReadOnlyList<AplicacionSolicitada>? aplicaciones,
        CategoriaPago categoria = CategoriaPago.Proveedor, int? idProveedor = -1, int? idComprobanteCompra = null)
    {
        var baseDeLaSolicitud = PagoDeUnMedio.Administracion(
            FechaDelNegocio.Hoy(), ctx.IdEmpresa, ctx.IdPuntoVenta, categoria,
            idProveedor == -1 ? ctx.IdProveedor : idProveedor, null, "Pago de prueba", null, ctx.IdMedioEfectivo, null,
            importe, idComprobanteCompra);
        return baseDeLaSolicitud with { Aplicaciones = aplicaciones };
    }

    private static Task<HttpResponseMessage> AltaAsync(Contexto ctx, SolicitudDePagoDeAdministracionConLineas solicitud) =>
        ctx.Admin.PostAsJsonAsync("/api/pagos/administracion", solicitud);

    private static async Task<PagoConLineas> AltaOkAsync(Contexto ctx, SolicitudDePagoDeAdministracionConLineas solicitud)
    {
        var respuesta = await AltaAsync(ctx, solicitud);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.Created, cuerpo);
        return JsonSerializer.Deserialize<PagoConLineas>(cuerpo, OpcionesJson)!;
    }

    private static async Task<(PagoConLineas Pago, int IdAplicacion)> PagoAplicadoAsync(
        Contexto ctx, decimal importe, int idCompra, decimal aplicado)
    {
        var pago = await AltaOkAsync(ctx, SolicitudDeAlta(ctx, importe, [new AplicacionSolicitada(idCompra, aplicado)]));
        return (pago, Assert.Single(pago.Aplicaciones!).IdAplicacion);
    }

    private static Task<HttpResponseMessage> ActualizarAsync(
        Contexto ctx, int idPago, int idAplicacion, decimal importe) =>
        ctx.Admin.PutAsJsonAsync($"/api/pagos/{idPago}/aplicaciones/{idAplicacion}", new SolicitudDeActualizarAplicacion(importe));

    private static async Task<ResultadoDeActualizarAplicacion> ActualizarOkAsync(
        Contexto ctx, int idPago, int idAplicacion, decimal importe)
    {
        var respuesta = await ActualizarAsync(ctx, idPago, idAplicacion, importe);
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<ResultadoDeActualizarAplicacion>(cuerpo, OpcionesJson)!;
    }

    private static async Task<string> CodigoDeErrorAsync(HttpResponseMessage respuesta) =>
        JsonDocument.Parse(await respuesta.Content.ReadAsStringAsync()).RootElement.GetProperty("codigo").GetString()!;

    private static async Task<PagoDeAdministracionListado> LeerPagoAsync(Contexto ctx, int idPago) =>
        (await ctx.Admin.GetFromJsonAsync<PagoDeAdministracionListado>($"/api/pagos/administracion/{idPago}", OpcionesJson))!;

    private static async Task<CompraDetalle> LeerCompraAsync(Contexto ctx, int idCompra) =>
        (await ctx.Admin.GetFromJsonAsync<CompraDetalle>($"/api/compras/{idCompra}", OpcionesJson))!;

    private async Task<int> CantidadDeAuditoriasAsync(Contexto ctx, AccionAuditada accion, int idPago)
    {
        await using var db = Db(ctx);
        return await db.Auditoria.CountAsync(a => a.Accion == accion.Accion && a.IdEntidad == idPago);
    }

    private async Task<int> CantidadDePagosAsync(Contexto ctx)
    {
        await using var db = Db(ctx);
        return await db.Pagos.CountAsync();
    }

    private async Task<int> OtraEmpresaConPuntoDeVentaAsync(Contexto ctx, bool soloEmpresa = false)
    {
        await using var db = Db(ctx);
        var ahora = DateTimeOffset.UtcNow;
        var empresa = new Empresa { IdTenant = ctx.IdTenant, RazonSocial = "Otra empresa", CreatedAt = ahora, UpdatedAt = ahora };
        db.Empresas.Add(empresa);
        await db.SaveChangesAsync();
        var puntoVenta = new PuntoVenta
        {
            IdTenant = ctx.IdTenant, IdEmpresa = empresa.Id, Nombre = "Otra empresa - Local", CreatedAt = ahora, UpdatedAt = ahora
        };
        db.PuntosVenta.Add(puntoVenta);
        await db.SaveChangesAsync();
        return soloEmpresa ? empresa.Id : puntoVenta.Id;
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

    // ---- alta con aplicaciones, atómica ----------------------------------------------------------------------

    [Fact]
    public async Task ElAltaConAplicacionesAplicaAVariasComprasYDevuelveElSinAplicar()
    {
        var ctx = await PrepararAsync(nameof(ElAltaConAplicacionesAplicaAVariasComprasYDevuelveElSinAplicar));
        var primera = await CrearCompraAsync(ctx, 300m);
        var segunda = await CrearCompraAsync(ctx, 200m);

        var pago = await AltaOkAsync(ctx, SolicitudDeAlta(
            ctx, 1000m, [new AplicacionSolicitada(segunda.Id, 200m), new AplicacionSolicitada(primera.Id, 300m)]));

        Assert.Equal(2, pago.Aplicaciones!.Count);
        Assert.Equal(500m, pago.Disponible);
        Assert.Equal(300m, pago.Aplicaciones.Single(a => a.IdComprobanteCompra == primera.Id).Importe);
        Assert.Equal(300m, (await LeerCompraAsync(ctx, primera.Id)).Pagado);
        Assert.Equal(200m, (await LeerCompraAsync(ctx, segunda.Id)).Pagado);
        Assert.Equal(500m, (await LeerPagoAsync(ctx, pago.Id)).Disponible);
        Assert.Equal(1, await CantidadDeAuditoriasAsync(ctx, AccionAuditada.PagoAplicacion, pago.Id));
    }

    [Fact]
    public async Task ElAltaSinAplicacionesOConUnaListaVaciaNoCambiaElPago()
    {
        var ctx = await PrepararAsync(nameof(ElAltaSinAplicacionesOConUnaListaVaciaNoCambiaElPago));

        var sin = await AltaOkAsync(ctx, SolicitudDeAlta(ctx, 100m, null));
        var vacia = await AltaOkAsync(ctx, SolicitudDeAlta(ctx, 100m, []));

        Assert.Empty(sin.Aplicaciones!);
        Assert.Equal(100m, sin.Disponible);
        Assert.Empty(vacia.Aplicaciones!);
        Assert.Equal(100m, vacia.Disponible);
    }

    [Fact]
    public async Task ElCasoDelDuenoUnPagoDe10000AplicadoA999995DejaCincoCentavosQueElAjusteCierra()
    {
        var ctx = await PrepararAsync(nameof(ElCasoDelDuenoUnPagoDe10000AplicadoA999995DejaCincoCentavosQueElAjusteCierra));
        var compra = await CrearCompraAsync(ctx, 9999.95m);

        var pago = await AltaOkAsync(ctx, SolicitudDeAlta(ctx, 10000m, [new AplicacionSolicitada(compra.Id, 9999.95m)]));

        Assert.Equal(0.05m, pago.Disponible);
        Assert.Equal(0m, (await LeerCompraAsync(ctx, compra.Id)).SaldoPendiente);

        // El listado de administración muestra los 0,05 como sin aplicar.
        var pagina = (await ctx.Admin.GetFromJsonAsync<PaginaDePagosDeAdministracion>("/api/pagos/administracion", OpcionesJson))!;
        Assert.Equal(0.05m, pagina.Items.Single(i => i.Id == pago.Id).Disponible);
        Assert.Equal(0.05m, pagina.TotalSinAplicar);

        // Cerrar en cero reutiliza el endpoint existente de ajuste de redondeo.
        var ajuste = await ctx.Admin.PostAsync($"/api/pagos/{pago.Id}/ajuste-de-redondeo", null);
        var cuerpo = await ajuste.Content.ReadAsStringAsync();
        Assert.True(ajuste.StatusCode == HttpStatusCode.OK, cuerpo);
        var resultado = JsonSerializer.Deserialize<ResultadoDeRedondeoDePago>(cuerpo, OpcionesJson)!;
        Assert.Equal((0.05m, 0m), (resultado.Redondeo, resultado.Disponible));
        Assert.Equal(0m, (await LeerPagoAsync(ctx, pago.Id)).Disponible);
    }

    [Fact]
    public async Task UnaAplicacionInvalidaDeshaceTodoElAltaYNoDejaElPago()
    {
        var ctx = await PrepararAsync(nameof(UnaAplicacionInvalidaDeshaceTodoElAltaYNoDejaElPago));
        var buena = await CrearCompraAsync(ctx, 300m);
        var chica = await CrearCompraAsync(ctx, 100m);
        var pagosAntes = await CantidadDePagosAsync(ctx);

        var respuesta = await AltaAsync(ctx, SolicitudDeAlta(
            ctx, 1000m, [new AplicacionSolicitada(buena.Id, 300m), new AplicacionSolicitada(chica.Id, 600.01m)]));

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("aplicacion_excede_saldo", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));
        Assert.Equal(0m, (await LeerCompraAsync(ctx, buena.Id)).Pagado);
        await using var db = Db(ctx);
        Assert.Equal(0, await db.AplicacionesPago.CountAsync());
        Assert.Equal(0, await db.MovimientosCuentaCorrienteProveedor.CountAsync(m => m.Tipo == TipoMovimientoCcProveedor.Pago));
        Assert.Equal(0, await db.MovimientosTesoreria.CountAsync());
    }

    [Fact]
    public async Task AplicarMasQueElImporteDelPagoEnElAltaEsConflictoYNoDejaElPago()
    {
        var ctx = await PrepararAsync(nameof(AplicarMasQueElImporteDelPagoEnElAltaEsConflictoYNoDejaElPago));
        var primera = await CrearCompraAsync(ctx, 600m);
        var segunda = await CrearCompraAsync(ctx, 600m);
        var pagosAntes = await CantidadDePagosAsync(ctx);

        var respuesta = await AltaAsync(ctx, SolicitudDeAlta(
            ctx, 1000m, [new AplicacionSolicitada(primera.Id, 600m), new AplicacionSolicitada(segunda.Id, 400.01m)]));

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("aplicacion_excede_disponible", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));
    }

    [Fact]
    public async Task UnaCompraDeOtroProveedorEnElAltaEsConflictoYNoDejaElPago()
    {
        var ctx = await PrepararAsync(nameof(UnaCompraDeOtroProveedorEnElAltaEsConflictoYNoDejaElPago));
        var delOtro = await CrearCompraAsync(ctx, 100m, ctx.IdProveedor2);
        var pagosAntes = await CantidadDePagosAsync(ctx);

        var respuesta = await AltaAsync(ctx, SolicitudDeAlta(ctx, 500m, [new AplicacionSolicitada(delOtro.Id, 50m)]));

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("compra_de_otro_proveedor", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));
    }

    [Fact]
    public async Task LasAplicacionesDelAltaSeRechazanSiNoTienenDondeUsarse()
    {
        var ctx = await PrepararAsync(nameof(LasAplicacionesDelAltaSeRechazanSiNoTienenDondeUsarse));
        var compra = await CrearCompraAsync(ctx, 100m);
        AplicacionSolicitada[] una = [new(compra.Id, 50m)];
        var pagosAntes = await CantidadDePagosAsync(ctx);

        var deOtraCategoria = await AltaAsync(ctx, SolicitudDeAlta(ctx, 500m, una, CategoriaPago.Servicios, null));
        var sinProveedor = await AltaAsync(ctx, SolicitudDeAlta(ctx, 500m, una, CategoriaPago.Proveedor, null));
        var conCompraLigada = await AltaAsync(ctx, SolicitudDeAlta(ctx, 500m, una, idComprobanteCompra: compra.Id));
        var repetida = await AltaAsync(ctx, SolicitudDeAlta(
            ctx, 500m, [new AplicacionSolicitada(compra.Id, 10m), new AplicacionSolicitada(compra.Id, 10m)]));
        var invalida = await AltaAsync(ctx, SolicitudDeAlta(ctx, 500m, [new AplicacionSolicitada(compra.Id, 0m)]));
        var inexistente = await AltaAsync(ctx, SolicitudDeAlta(ctx, 500m, [new AplicacionSolicitada(999999, 10m)]));

        Assert.Equal(HttpStatusCode.BadRequest, deOtraCategoria.StatusCode);
        Assert.Equal("aplicaciones_requieren_proveedor", await CodigoDeErrorAsync(deOtraCategoria));
        Assert.Equal(HttpStatusCode.BadRequest, sinProveedor.StatusCode);
        Assert.Equal("aplicaciones_requieren_proveedor", await CodigoDeErrorAsync(sinProveedor));
        Assert.Equal(HttpStatusCode.BadRequest, conCompraLigada.StatusCode);
        Assert.Equal("aplicaciones_con_compra_ligada", await CodigoDeErrorAsync(conCompraLigada));
        Assert.Equal(HttpStatusCode.BadRequest, repetida.StatusCode);
        Assert.Equal("aplicacion_compra_repetida", await CodigoDeErrorAsync(repetida));
        Assert.Equal(HttpStatusCode.BadRequest, invalida.StatusCode);
        Assert.Equal("aplicacion_importe_invalido", await CodigoDeErrorAsync(invalida));
        Assert.Equal(HttpStatusCode.NotFound, inexistente.StatusCode);
        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));
    }

    [Fact]
    public async Task ElAltaAplicaHastaElSaldoYAbsorbeElExcesoDentroDeLaToleranciaComoRedondeoDelPago()
    {
        var ctx = await PrepararAsync(nameof(ElAltaAplicaHastaElSaldoYAbsorbeElExcesoDentroDeLaToleranciaComoRedondeoDelPago));
        var compra = await CrearCompraAsync(ctx, 100m);

        var pago = await AltaOkAsync(ctx, SolicitudDeAlta(ctx, 1000m, [new AplicacionSolicitada(compra.Id, 100.01m)]));

        Assert.Equal(0.01m, pago.RedondeoAbsorbido);
        Assert.Equal(100m, Assert.Single(pago.Aplicaciones!).Importe);
        Assert.Equal(899.99m, pago.Disponible);
        var compraFinal = await LeerCompraAsync(ctx, compra.Id);
        Assert.Equal((100m, 0m), (compraFinal.Pagado, compraFinal.SaldoPendiente));
        await using var db = Db(ctx);
        var redondeo = Assert.Single(await db.MovimientosCuentaCorrienteProveedor
            .Where(m => m.Tipo == TipoMovimientoCcProveedor.Redondeo).ToListAsync());
        Assert.Equal((pago.Id, 0.01m), (redondeo.IdPago, redondeo.Importe));
    }

    [Fact]
    public async Task ElAltaAdmiteElLimiteExactoDeLaToleranciaYRechazaUnCentavoMasYUnaCompraSinSaldo()
    {
        var ctx = await PrepararAsync(nameof(ElAltaAdmiteElLimiteExactoDeLaToleranciaYRechazaUnCentavoMasYUnaCompraSinSaldo));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var saldada = await CrearCompraAsync(ctx, 100m);
        await AltaOkAsync(ctx, SolicitudDeAlta(ctx, 100m, [new AplicacionSolicitada(saldada.Id, 100m)]));
        var pagosAntes = await CantidadDePagosAsync(ctx);

        var excedida = await AltaAsync(ctx, SolicitudDeAlta(ctx, 5000m, [new AplicacionSolicitada(compra.Id, 1500.01m)]));
        var sinSaldo = await AltaAsync(ctx, SolicitudDeAlta(ctx, 5000m, [new AplicacionSolicitada(saldada.Id, 0.01m)]));

        Assert.Equal(HttpStatusCode.Conflict, excedida.StatusCode);
        Assert.Equal("aplicacion_excede_saldo", await CodigoDeErrorAsync(excedida));
        Assert.Equal(HttpStatusCode.Conflict, sinSaldo.StatusCode);
        Assert.Equal("aplicacion_excede_saldo", await CodigoDeErrorAsync(sinSaldo));
        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));

        var enElLimite = await AltaOkAsync(ctx, SolicitudDeAlta(ctx, 5000m, [new AplicacionSolicitada(compra.Id, 1500m)]));
        Assert.Equal(500m, enElLimite.RedondeoAbsorbido);
        Assert.Equal(1000m, Assert.Single(enElLimite.Aplicaciones!).Importe);
        Assert.Equal(4000m - 500m, enElLimite.Disponible);
    }

    [Fact]
    public async Task LaToleranciaDelAltaEsPorPagoYSumaLoAbsorbidoEnTodasLasCompras()
    {
        var ctx = await PrepararAsync(nameof(LaToleranciaDelAltaEsPorPagoYSumaLoAbsorbidoEnTodasLasCompras));
        var primera = await CrearCompraAsync(ctx, 1000m);
        var segunda = await CrearCompraAsync(ctx, 1000m);
        var pagosAntes = await CantidadDePagosAsync(ctx);

        var sobreLaTolerancia = await AltaAsync(ctx, SolicitudDeAlta(
            ctx, 5000m, [new AplicacionSolicitada(primera.Id, 1300m), new AplicacionSolicitada(segunda.Id, 1300m)]));
        var unCentavoMas = await AltaAsync(ctx, SolicitudDeAlta(
            ctx, 5000m, [new AplicacionSolicitada(primera.Id, 1250m), new AplicacionSolicitada(segunda.Id, 1250.01m)]));

        Assert.Equal(HttpStatusCode.Conflict, sobreLaTolerancia.StatusCode);
        Assert.Equal("aplicacion_excede_saldo", await CodigoDeErrorAsync(sobreLaTolerancia));
        Assert.Equal(HttpStatusCode.Conflict, unCentavoMas.StatusCode);
        Assert.Equal("aplicacion_excede_saldo", await CodigoDeErrorAsync(unCentavoMas));
        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));

        var enElLimite = await AltaOkAsync(ctx, SolicitudDeAlta(
            ctx, 5000m, [new AplicacionSolicitada(primera.Id, 1250m), new AplicacionSolicitada(segunda.Id, 1250m)]));

        Assert.Equal(500m, enElLimite.RedondeoAbsorbido);
        Assert.Equal([1000m, 1000m], enElLimite.Aplicaciones!.Select(a => a.Importe).ToArray());
        Assert.Equal(5000m - 2000m - 500m, enElLimite.Disponible);
        Assert.Equal(0m, (await LeerCompraAsync(ctx, primera.Id)).SaldoPendiente);
        Assert.Equal(0m, (await LeerCompraAsync(ctx, segunda.Id)).SaldoPendiente);
        await using var db = Db(ctx);
        var redondeos = await db.MovimientosCuentaCorrienteProveedor
            .Where(m => m.Tipo == TipoMovimientoCcProveedor.Redondeo && m.IdPago == enElLimite.Id)
            .ToListAsync();
        Assert.Equal([250m, 250m], redondeos.Select(r => r.Importe).ToArray());
    }

    [Fact]
    public async Task UnaCompraDeOtraEmpresaEnElAltaEsCompraDeOtraEmpresaYNoDejaElPago()
    {
        var ctx = await PrepararAsync(nameof(UnaCompraDeOtraEmpresaEnElAltaEsCompraDeOtraEmpresaYNoDejaElPago));
        var compra = await CrearCompraAsync(ctx, 100m);
        var idPuntoVentaAjeno = await OtraEmpresaConPuntoDeVentaAsync(ctx);
        await using var db = Db(ctx);
        var idEmpresaAjena = await db.PuntosVenta.Where(p => p.Id == idPuntoVentaAjeno).Select(p => p.IdEmpresa).SingleAsync();
        var pagosAntes = await CantidadDePagosAsync(ctx);
        var solicitud = PagoDeUnMedio.Administracion(
            FechaDelNegocio.Hoy(), idEmpresaAjena, idPuntoVentaAjeno, CategoriaPago.Proveedor, ctx.IdProveedor, null,
            "Pago de otra empresa", null, ctx.IdMedioEfectivo, null, 500m, null) with
        {
            Aplicaciones = [new AplicacionSolicitada(compra.Id, 50m)]
        };

        var respuesta = await AltaAsync(ctx, solicitud);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal("compra_de_otra_empresa", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));
    }

    [Fact]
    public async Task ElAltaRechazaMasDeVeinteAplicacionesYUnImporteInvalidoSinDejarElPago()
    {
        var ctx = await PrepararAsync(nameof(ElAltaRechazaMasDeVeinteAplicacionesYUnImporteInvalidoSinDejarElPago));
        var compra = await CrearCompraAsync(ctx, 100m);
        var pagosAntes = await CantidadDePagosAsync(ctx);
        var veintiuna = Enumerable.Range(1, 21).Select(i => new AplicacionSolicitada(compra.Id + i, 1m)).ToList();

        var demasiadas = await AltaAsync(ctx, SolicitudDeAlta(ctx, 500m, veintiuna));
        var invalida = await AltaAsync(ctx, SolicitudDeAlta(ctx, 500m, [new AplicacionSolicitada(compra.Id, 10.005m)]));

        Assert.Equal(HttpStatusCode.BadRequest, demasiadas.StatusCode);
        Assert.Equal("aplicacion_demasiadas_compras", await CodigoDeErrorAsync(demasiadas));
        Assert.Equal(HttpStatusCode.BadRequest, invalida.StatusCode);
        Assert.Equal("aplicacion_importe_invalido", await CodigoDeErrorAsync(invalida));
        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));
    }

    [Fact]
    public async Task UnAltaConAplicacionesEnUnPeriodoConciliadoEsConflictoYNoDejaElPago()
    {
        var ctx = await PrepararAsync(nameof(UnAltaConAplicacionesEnUnPeriodoConciliadoEsConflictoYNoDejaElPago));
        var compra = await CrearCompraAsync(ctx, 100m);
        await ConciliarHastaMananaAsync(ctx);
        var pagosAntes = await CantidadDePagosAsync(ctx);

        var respuesta = await AltaAsync(ctx, SolicitudDeAlta(ctx, 500m, [new AplicacionSolicitada(compra.Id, 50m)]));

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("periodo_conciliado", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));
        Assert.Equal(0m, (await LeerCompraAsync(ctx, compra.Id)).Pagado);
    }

    [Fact]
    public async Task UnImporteSobreElTopeEs400EnElAltaEnAplicarYEnElCambioSinDesbordarElDecimal()
    {
        var ctx = await PrepararAsync(nameof(UnImporteSobreElTopeEs400EnElAltaEnAplicarYEnElCambioSinDesbordarElDecimal));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 800m, compra.Id, 300m);
        const decimal enorme = 50_000_000_000_000_000_000_000_000_000m;
        var pagosAntes = await CantidadDePagosAsync(ctx);

        var alta = await AltaAsync(ctx, SolicitudDeAlta(
            ctx, 500m, [new AplicacionSolicitada(compra.Id, enorme), new AplicacionSolicitada(compra.Id + 1, enorme)]));
        var aplicar = await ctx.Admin.PostAsJsonAsync(
            $"/api/pagos/{pago.Id}/aplicaciones", new SolicitudDeAplicarPago([new AplicacionSolicitada(compra.Id, enorme)]));
        var cambio = await ActualizarAsync(ctx, pago.Id, idAplicacion, enorme);
        var enElTope = await ActualizarAsync(ctx, pago.Id, idAplicacion, 1_000_000_000_000m);

        foreach (var respuesta in new[] { alta, aplicar, cambio, enElTope })
        {
            Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
            Assert.Equal("aplicacion_importe_invalido", await CodigoDeErrorAsync(respuesta));
        }

        Assert.Equal(pagosAntes, await CantidadDePagosAsync(ctx));
        Assert.Equal(300m, (await LeerCompraAsync(ctx, compra.Id)).Pagado);
    }

    [Fact]
    public async Task BajarUnaAplicacionRevierteElRedondeoDeLaCompraQueElCierreEnCeroHabiaPerdonado()
    {
        var ctx = await PrepararAsync(nameof(BajarUnaAplicacionRevierteElRedondeoDeLaCompraQueElCierreEnCeroHabiaPerdonado));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var pagar = await ctx.Admin.PostAsJsonAsync(
            $"/api/pagos/de-compra/{compra.Id}",
            new SolicitudDePagoDeCompraConLineas(
                FechaDelNegocio.Hoy(), [new LineaDePago(ctx.IdMedioEfectivo, 996.50m, null)], null, null, true));
        var cuerpo = await pagar.Content.ReadAsStringAsync();
        Assert.True(pagar.StatusCode == HttpStatusCode.Created, cuerpo);
        var pagado = JsonSerializer.Deserialize<ResultadoDePagoDeCompraConLineas>(cuerpo, OpcionesJson)!;
        Assert.Equal(0m, (await LeerCompraAsync(ctx, compra.Id)).SaldoPendiente);
        var aplicacion = Assert.Single(pagado.Aplicaciones);

        await ActualizarOkAsync(ctx, aplicacion.IdPago, aplicacion.IdAplicacion, 500m);

        Assert.Equal(500m, (await LeerCompraAsync(ctx, compra.Id)).SaldoPendiente);
        await using var db = Db(ctx);
        Assert.Equal(0m, await db.MovimientosCuentaCorrienteProveedor
            .Where(m => m.Tipo == TipoMovimientoCcProveedor.Redondeo && m.IdComprobanteCompra == compra.Id)
            .SumAsync(m => m.Importe));
    }

    // ---- cambiar el importe de una aplicación -----------------------------------------------------------------

    [Fact]
    public async Task SubirUnaAplicacionTomaDelSinAplicarDelPagoYAchicaElSaldoDeLaCompra()
    {
        var ctx = await PrepararAsync(nameof(SubirUnaAplicacionTomaDelSinAplicarDelPagoYAchicaElSaldoDeLaCompra));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 800m, compra.Id, 300m);

        var resultado = await ActualizarOkAsync(ctx, pago.Id, idAplicacion, 500m);

        Assert.Equal((500m, 0m, 500m), (resultado.Importe, resultado.RedondeoAbsorbido, resultado.SaldoPendienteDeLaCompra));
        Assert.Equal(300m, resultado.Pago.Disponible);
        Assert.Equal(500m, Assert.Single(resultado.Pago.Aplicaciones!).Importe);
        Assert.Equal(500m, (await LeerCompraAsync(ctx, compra.Id)).Pagado);
        Assert.Equal(2, await CantidadDeAuditoriasAsync(ctx, AccionAuditada.PagoAplicacion, pago.Id));
    }

    [Fact]
    public async Task SubirMasQueElSinAplicarDelPagoEsConflictoYNoCambiaNada()
    {
        var ctx = await PrepararAsync(nameof(SubirMasQueElSinAplicarDelPagoEsConflictoYNoCambiaNada));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 400m, compra.Id, 300m);

        var respuesta = await ActualizarAsync(ctx, pago.Id, idAplicacion, 400.01m);

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("aplicacion_excede_disponible", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(300m, (await LeerCompraAsync(ctx, compra.Id)).Pagado);
        Assert.Equal(100m, (await LeerPagoAsync(ctx, pago.Id)).Disponible);
    }

    [Fact]
    public async Task BajarUnaAplicacionDevuelveLaDiferenciaAlPagoYALaCompra()
    {
        var ctx = await PrepararAsync(nameof(BajarUnaAplicacionDevuelveLaDiferenciaAlPagoYALaCompra));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 800m, compra.Id, 500m);

        var resultado = await ActualizarOkAsync(ctx, pago.Id, idAplicacion, 200m);

        Assert.Equal((200m, 0m, 800m), (resultado.Importe, resultado.RedondeoAbsorbido, resultado.SaldoPendienteDeLaCompra));
        Assert.Equal(600m, resultado.Pago.Disponible);
        Assert.Equal(200m, (await LeerCompraAsync(ctx, compra.Id)).Pagado);
        Assert.Equal(800m, (await LeerCompraAsync(ctx, compra.Id)).SaldoPendiente);
    }

    [Fact]
    public async Task BajarUnaAplicacionRevierteElRedondeoQueElAjusteHabiaAbsorbidoDelPago()
    {
        var ctx = await PrepararAsync(nameof(BajarUnaAplicacionRevierteElRedondeoQueElAjusteHabiaAbsorbidoDelPago));
        var compra = await CrearCompraAsync(ctx, 9999.95m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 10000m, compra.Id, 9999.95m);
        Assert.Equal(HttpStatusCode.OK, (await ctx.Admin.PostAsync($"/api/pagos/{pago.Id}/ajuste-de-redondeo", null)).StatusCode);
        Assert.Equal(0m, (await LeerPagoAsync(ctx, pago.Id)).Disponible);

        var resultado = await ActualizarOkAsync(ctx, pago.Id, idAplicacion, 9000m);

        Assert.Equal(1000m, resultado.Pago.Disponible);
    }

    [Fact]
    public async Task SubirPorEncimaDelSaldoDentroDeLaToleranciaAplicaHastaElSaldoYAbsorbeElResto()
    {
        var ctx = await PrepararAsync(nameof(SubirPorEncimaDelSaldoDentroDeLaToleranciaAplicaHastaElSaldoYAbsorbeElResto));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 1100m, compra.Id, 900m);

        var resultado = await ActualizarOkAsync(ctx, pago.Id, idAplicacion, 1050m);

        Assert.Equal((1000m, 50m, 0m), (resultado.Importe, resultado.RedondeoAbsorbido, resultado.SaldoPendienteDeLaCompra));
        Assert.Equal(50m, resultado.Pago.Disponible);
        var compraFinal = await LeerCompraAsync(ctx, compra.Id);
        Assert.Equal((1000m, 0m), (compraFinal.Pagado, compraFinal.SaldoPendiente));
        await using var db = Db(ctx);
        var redondeo = Assert.Single(await db.MovimientosCuentaCorrienteProveedor
            .Where(m => m.Tipo == TipoMovimientoCcProveedor.Redondeo).ToListAsync());
        Assert.Equal(pago.Id, redondeo.IdPago);
        Assert.Equal(50m, redondeo.Importe);
    }

    [Fact]
    public async Task ElExcesoQueEntraEnLaToleranciaIncluyeElLimiteExactoYRechazaUnCentavoMas()
    {
        var ctx = await PrepararAsync(nameof(ElExcesoQueEntraEnLaToleranciaIncluyeElLimiteExactoYRechazaUnCentavoMas));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 5000m, compra.Id, 900m);

        var excedida = await ActualizarAsync(ctx, pago.Id, idAplicacion, 1500.01m);
        Assert.Equal(HttpStatusCode.Conflict, excedida.StatusCode);
        Assert.Equal("aplicacion_excede_saldo", await CodigoDeErrorAsync(excedida));
        Assert.Equal(900m, (await LeerCompraAsync(ctx, compra.Id)).Pagado);
        Assert.Equal(4100m, (await LeerPagoAsync(ctx, pago.Id)).Disponible);

        var enElLimite = await ActualizarOkAsync(ctx, pago.Id, idAplicacion, 1500m);
        Assert.Equal((1000m, 500m), (enElLimite.Importe, enElLimite.RedondeoAbsorbido));
        Assert.Equal(3500m, enElLimite.Pago.Disponible);
    }

    [Fact]
    public async Task LaToleranciaDelCambioDeImporteCuentaElRedondeoQueElPagoYaAbsorbio()
    {
        var ctx = await PrepararAsync(nameof(LaToleranciaDelCambioDeImporteCuentaElRedondeoQueElPagoYaAbsorbio));
        var primera = await CrearCompraAsync(ctx, 1000m);
        var segunda = await CrearCompraAsync(ctx, 1000m);
        var pago = await AltaOkAsync(ctx, SolicitudDeAlta(
            ctx, 5000m, [new AplicacionSolicitada(primera.Id, 1000m), new AplicacionSolicitada(segunda.Id, 1000m)]));
        var idPrimera = pago.Aplicaciones!.Single(a => a.IdComprobanteCompra == primera.Id).IdAplicacion;
        var idSegunda = pago.Aplicaciones!.Single(a => a.IdComprobanteCompra == segunda.Id).IdAplicacion;
        var primerExceso = await ActualizarOkAsync(ctx, pago.Id, idPrimera, 1300m);
        Assert.Equal(300m, primerExceso.RedondeoAbsorbido);

        var cruzaLaTolerancia = await ActualizarAsync(ctx, pago.Id, idSegunda, 1300m);

        Assert.Equal(HttpStatusCode.Conflict, cruzaLaTolerancia.StatusCode);
        Assert.Equal("aplicacion_excede_saldo", await CodigoDeErrorAsync(cruzaLaTolerancia));
        Assert.Equal(1000m, (await LeerCompraAsync(ctx, segunda.Id)).Pagado);

        var enElLimite = await ActualizarOkAsync(ctx, pago.Id, idSegunda, 1200m);
        Assert.Equal(200m, enElLimite.RedondeoAbsorbido);
    }

    [Fact]
    public async Task BajarDespuesDeAbsorberUnExcesoRevierteElRedondeoDelPago()
    {
        var ctx = await PrepararAsync(nameof(BajarDespuesDeAbsorberUnExcesoRevierteElRedondeoDelPago));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 1100m, compra.Id, 900m);
        await ActualizarOkAsync(ctx, pago.Id, idAplicacion, 1050m);

        var resultado = await ActualizarOkAsync(ctx, pago.Id, idAplicacion, 900m);

        Assert.Equal(200m, resultado.Pago.Disponible);
        Assert.Equal(100m, (await LeerCompraAsync(ctx, compra.Id)).SaldoPendiente);
    }

    [Fact]
    public async Task ElMismoImporteNoEscribeNadaNiAudita()
    {
        var ctx = await PrepararAsync(nameof(ElMismoImporteNoEscribeNadaNiAudita));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 800m, compra.Id, 300m);
        var auditoriasAntes = await CantidadDeAuditoriasAsync(ctx, AccionAuditada.PagoAplicacion, pago.Id);

        var resultado = await ActualizarOkAsync(ctx, pago.Id, idAplicacion, 300m);

        Assert.Equal((300m, 0m, 700m), (resultado.Importe, resultado.RedondeoAbsorbido, resultado.SaldoPendienteDeLaCompra));
        Assert.Equal(auditoriasAntes, await CantidadDeAuditoriasAsync(ctx, AccionAuditada.PagoAplicacion, pago.Id));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-5)]
    [InlineData(10.005)]
    public async Task UnImporteNoPositivoOConMasDeDosDecimalesEs400(double importe)
    {
        var ctx = await PrepararAsync($"{nameof(UnImporteNoPositivoOConMasDeDosDecimalesEs400)}{Math.Abs(importe * 1000):0}");
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 800m, compra.Id, 300m);

        var respuesta = await ActualizarAsync(ctx, pago.Id, idAplicacion, (decimal)importe);

        Assert.Equal(HttpStatusCode.BadRequest, respuesta.StatusCode);
        Assert.Equal("aplicacion_importe_invalido", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(300m, (await LeerCompraAsync(ctx, compra.Id)).Pagado);
    }

    [Fact]
    public async Task UnPeriodoConciliadoBloqueaElCambioDeImporte()
    {
        var ctx = await PrepararAsync(nameof(UnPeriodoConciliadoBloqueaElCambioDeImporte));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 800m, compra.Id, 300m);
        var auditoriasAntes = await CantidadDeAuditoriasAsync(ctx, AccionAuditada.PagoAplicacion, pago.Id);
        await ConciliarHastaMananaAsync(ctx);

        var respuesta = await ActualizarAsync(ctx, pago.Id, idAplicacion, 200m);

        Assert.Equal(HttpStatusCode.Conflict, respuesta.StatusCode);
        Assert.Equal("periodo_conciliado", await CodigoDeErrorAsync(respuesta));
        Assert.Equal(300m, (await LeerCompraAsync(ctx, compra.Id)).Pagado);
        Assert.Equal(auditoriasAntes, await CantidadDeAuditoriasAsync(ctx, AccionAuditada.PagoAplicacion, pago.Id));
    }

    [Fact]
    public async Task UnPagoOUnaAplicacionQueNoExistenSon404AntesDeValidarElCuerpo()
    {
        var ctx = await PrepararAsync(nameof(UnPagoOUnaAplicacionQueNoExistenSon404AntesDeValidarElCuerpo));
        var otro = await PrepararAsync($"{nameof(UnPagoOUnaAplicacionQueNoExistenSon404AntesDeValidarElCuerpo)}Otro");
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 800m, compra.Id, 300m);
        var (otroPago, _) = await PagoAplicadoAsync(ctx, 800m, (await CrearCompraAsync(ctx, 500m)).Id, 100m);

        // Con el cuerpo inválido (importe 0) y todo lo que no existe: 404, nunca 400.
        var pagoInexistente = await ActualizarAsync(ctx, 999999, idAplicacion, 0m);
        var aplicacionInexistente = await ActualizarAsync(ctx, pago.Id, 999999, 0m);
        var deOtroPago = await ActualizarAsync(ctx, otroPago.Id, idAplicacion, 0m);
        var deOtroTenant = await ActualizarAsync(otro, pago.Id, idAplicacion, 0m);

        Assert.Equal(HttpStatusCode.NotFound, pagoInexistente.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, aplicacionInexistente.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, deOtroPago.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, deOtroTenant.StatusCode);

        // Una aplicación liberada ya no existe.
        Assert.Equal(
            HttpStatusCode.NoContent, (await ctx.Admin.DeleteAsync($"/api/pagos/{pago.Id}/aplicaciones/{idAplicacion}")).StatusCode);
        var liberada = await ActualizarAsync(ctx, pago.Id, idAplicacion, 0m);
        Assert.Equal(HttpStatusCode.NotFound, liberada.StatusCode);

        // Un pago dado de baja tampoco.
        Assert.Equal(HttpStatusCode.NoContent, (await ctx.Admin.DeleteAsync($"/api/pagos/administracion/{otroPago.Id}")).StatusCode);
        var dadoDeBaja = await ActualizarAsync(ctx, otroPago.Id, idAplicacion, 10m);
        Assert.Equal(HttpStatusCode.NotFound, dadoDeBaja.StatusCode);
    }

    [Fact]
    public async Task UnUsuarioSinGestionDeCatalogoRecibe403()
    {
        var ctx = await PrepararAsync(nameof(UnUsuarioSinGestionDeCatalogoRecibe403));
        var compra = await CrearCompraAsync(ctx, 1000m);
        var (pago, idAplicacion) = await PagoAplicadoAsync(ctx, 800m, compra.Id, 300m);

        var mail = $"{ctx.Nombre.ToLowerInvariant()}-vendedor@ways.test";
        var alta = await ctx.Admin.PostAsJsonAsync(
            "/api/usuarios", new CrearUsuario("vendedor-rediseno", mail, (int)RolConocido.Vendedor, PasswordVendedor));
        Assert.Equal(HttpStatusCode.Created, alta.StatusCode);
        using var vendedor = fixture.CreateClient();
        Assert.Equal(
            HttpStatusCode.OK, (await vendedor.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mail, PasswordVendedor))).StatusCode);

        var respuesta = await vendedor.PutAsJsonAsync(
            $"/api/pagos/{pago.Id}/aplicaciones/{idAplicacion}", new SolicitudDeActualizarAplicacion(100m));

        Assert.Equal(HttpStatusCode.Forbidden, respuesta.StatusCode);
        Assert.Equal(300m, (await LeerCompraAsync(ctx, compra.Id)).Pagado);
    }

    [Fact]
    public async Task VariosCambiosEnParaleloNoPuedenAplicarMasDeLoQueTieneElPago()
    {
        var ctx = await PrepararAsync(nameof(VariosCambiosEnParaleloNoPuedenAplicarMasDeLoQueTieneElPago));
        const int cantidad = 6;
        var compras = new List<CompraDetalle>();
        for (var i = 0; i < cantidad; i++)
        {
            compras.Add(await CrearCompraAsync(ctx, 2000m));
        }

        // 6 aplicaciones de 50 sobre un pago de 1000: quedan 700 sin aplicar.
        var pago = await AltaOkAsync(ctx, SolicitudDeAlta(
            ctx, 1000m, compras.Select(c => new AplicacionSolicitada(c.Id, 50m)).ToList()));

        // Cada una pide +600: solo una cabe. Sin serializar sobre el pago, varias leerían los mismos 700 sin aplicar.
        var respuestas = await Task.WhenAll(pago.Aplicaciones!.Select(a => ActualizarAsync(ctx, pago.Id, a.IdAplicacion, 650m)));

        Assert.Equal(1, respuestas.Count(r => r.StatusCode == HttpStatusCode.OK));
        foreach (var rechazada in respuestas.Where(r => r.StatusCode != HttpStatusCode.OK))
        {
            Assert.Equal(HttpStatusCode.Conflict, rechazada.StatusCode);
            Assert.Equal("aplicacion_excede_disponible", await CodigoDeErrorAsync(rechazada));
        }

        var final = await LeerPagoAsync(ctx, pago.Id);
        Assert.Equal(900m, final.Aplicado);
        Assert.Equal(100m, final.Disponible);
    }
}
