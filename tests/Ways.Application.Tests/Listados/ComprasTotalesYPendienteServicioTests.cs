using Ways.Application.Compras;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Pagos;
using Ways.Domain.Proveedores;
using Ways.Infrastructure.Multitenancy;

namespace Ways.Application.Tests.Listados;

/// <summary>Pendiente, estado de pago, orden y totales del listado de compras, sobre InMemory. Posiciones (1 a 7, en
/// orden de alta):
/// <code>
/// pos tipo estado     total pagado        pendiente  estadoPago
///  1  FA   Confirmada 1000  1100 (de más) 0          Pagada
///  2  FA   Confirmada 1000  400           600        Pendiente
///  3  FA   Confirmada 1000  600+400 redo  0          Pagada
///  4  FA   Confirmada  500  0 (+500 libre) 500        Pendiente
///  5  FA   Borrador    700  -             0          -
///  6  FA   Anulada     300  -             0          -
///  7  NC   Confirmada  200  -             0          -
/// </code>
/// La 1 está sobrepagada: el pendiente nunca es negativo. La aplicación de 500 de la 4 está liberada (baja lógica) y no cuenta. Sin filtros: importe 4000 (la nota resta,
/// la anulada no entra) y pendiente 1100.</summary>
public class ComprasTotalesYPendienteServicioTests : OrdenDeDocumentosBase
{
    private static async Task<(ServicioDeCompras Servicio, int[] Ids)> PrepararAsync(string baseDeDatos)
    {
        var ids = new int[7];
        await using (var siembra = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma))
        {
            var proveedor = Prov("P");
            var pv = Pv("PV");
            TipoComprobante Tipo(string codigo, short signo) => new()
            {
                Clase = ClaseComprobante.Compra, Codigo = codigo, Nombre = codigo, Signo = signo,
                CreatedAt = Ahora, UpdatedAt = Ahora
            };
            var factura = Tipo("FA", 1);
            var nota = Tipo("NC", -1);
            siembra.AddRange(proveedor, pv, factura, nota);
            await siembra.SaveChangesAsync();

            (int Tipo, EstadoCompra Estado, decimal Total)[] filas =
            [
                (factura.Id, EstadoCompra.Confirmada, 1000m),
                (factura.Id, EstadoCompra.Confirmada, 1000m),
                (factura.Id, EstadoCompra.Confirmada, 1000m),
                (factura.Id, EstadoCompra.Confirmada, 500m),
                (factura.Id, EstadoCompra.Borrador, 700m),
                (factura.Id, EstadoCompra.Anulada, 300m),
                (nota.Id, EstadoCompra.Confirmada, 200m),
            ];
            for (var i = 0; i < filas.Length; i++)
            {
                var f = filas[i];
                var compra = new ComprobanteCompra
                {
                    IdTenant = IdTenant, IdPuntoVenta = pv.Id, IdProveedor = proveedor.Id, IdTipoComprobante = f.Tipo,
                    NumeroExterno = $"N-{i + 1}", Estado = f.Estado, FechaRecepcion = Dia(8, i + 1),
                    FechaComprobante = new DateOnly(2026, 8, i + 1), Total = f.Total, CreatedAt = Ahora, UpdatedAt = Ahora
                };
                siembra.ComprobantesCompra.Add(compra);
                await siembra.SaveChangesAsync();
                ids[i] = compra.Id;
            }

            AplicacionPago Aplicacion(int posicion, decimal importe, bool liberada = false) => new()
            {
                IdTenant = IdTenant, IdPago = 1, IdComprobanteCompra = ids[posicion - 1], Importe = importe,
                IdEmpleado = 1, Fecha = Ahora, CreatedAt = Ahora, UpdatedAt = Ahora, DeletedAt = liberada ? Ahora : null
            };
            siembra.AplicacionesPago.AddRange(
                Aplicacion(1, 1100m), Aplicacion(2, 400m), Aplicacion(3, 600m), Aplicacion(4, 500m, liberada: true));
            siembra.MovimientosCuentaCorrienteProveedor.Add(new MovimientoCuentaCorrienteProveedor
            {
                IdTenant = IdTenant, IdProveedor = proveedor.Id, Fecha = Ahora, Tipo = TipoMovimientoCcProveedor.Redondeo,
                IdComprobanteCompra = ids[2], Importe = -400m
            });
            await siembra.SaveChangesAsync();
        }

        return (new ServicioDeCompras(ContextoDelTenant(baseDeDatos), Reloj, Contexto, null!, null!), ids);
    }

    private static async Task<List<int>> RecorrerAsync(
        ServicioDeCompras servicio, string? orden, string? direccion, FiltrosDeListadoDeCompras? filtros = null)
    {
        var ids = new List<int>();
        for (var pagina = 1; pagina <= 7; pagina++)
        {
            var p = await servicio.ListarAsync(filtros, pagina: pagina, tamanio: 2, orden: orden, direccion: direccion);
            ids.AddRange(p.Items.Select(i => i.Id));
            if (pagina * 2 >= p.Total) break;
        }

        return ids;
    }

    [Fact]
    public async Task LaFilaTraeElPendienteYElEstadoDePagoCalculadosEnLaConsulta()
    {
        var (servicio, ids) = await PrepararAsync("compras-pendiente-fila");

        var pagina = await servicio.ListarAsync(tamanio: 50);
        var porId = pagina.Items.ToDictionary(i => i.Id);

        Assert.Equal([0m, 600m, 0m, 500m, 0m, 0m, 0m], ids.Select(id => porId[id].SaldoPendiente).ToArray());
        Assert.Equal(
            ["Pagada", "Pendiente", "Pagada", "Pendiente", null, null, null],
            ids.Select(id => porId[id].EstadoPago).ToArray());
    }

    [Fact]
    public async Task LaFilaTraeCuantosPagosAplicadosTieneSinContarLoPerdonadoNiLasAplicacionesLiberadas()
    {
        var (servicio, ids) = await PrepararAsync("compras-pagos-aplicados-fila");

        var pagina = await servicio.ListarAsync(tamanio: 50);
        var porId = pagina.Items.ToDictionary(i => i.Id);

        Assert.Equal([1, 1, 1, 0, 0, 0, 0], ids.Select(id => porId[id].CantidadDePagos).ToArray());
        Assert.Equal([1100m, 400m, 600m, 0m, 0m, 0m, 0m], ids.Select(id => porId[id].ImportePagado).ToArray());
    }

    /// <summary>Prueba la cláusula <c>IdArticulo != null</c> de <c>TieneArticulos</c>: una compra con línea de artículo
    /// lo trae en true, una solo de conceptos y una sin líneas en false.</summary>
    [Fact]
    public async Task LaFilaTraeSiTieneLineasDeArticuloYUnConceptoNoCuenta()
    {
        const string baseDeDatos = "compras-tiene-articulos-fila";
        var (servicio, ids) = await PrepararAsync(baseDeDatos);
        await using (var siembra = CrearContexto(baseDeDatos, TenantActualFijo.Plataforma))
        {
            ItemComprobanteCompra Linea(int posicion, int? idArticulo) => new()
            {
                IdTenant = IdTenant, IdComprobanteCompra = ids[posicion - 1], Orden = 1, IdArticulo = idArticulo,
                Descripcion = "Línea", Cantidad = 1m, CostoUnitario = 1m, Total = 1m, IdAlicuotaIva = 1,
                CreatedAt = Ahora, UpdatedAt = Ahora
            };
            siembra.ItemsComprobanteCompra.AddRange(Linea(1, 7), Linea(2, null), Linea(3, 7), Linea(3, null));
            await siembra.SaveChangesAsync();
        }

        var pagina = await servicio.ListarAsync(tamanio: 50);
        var porId = pagina.Items.ToDictionary(i => i.Id);

        Assert.Equal(
            [true, false, true, false, false, false, false],
            ids.Select(id => porId[id].TieneArticulos).ToArray());
    }

    [Fact]
    public async Task LosTotalesSumanTodoElConjuntoSinLasAnuladasYConLaNotaRestando()
    {
        var (servicio, _) = await PrepararAsync("compras-totales");

        var pagina = await servicio.ListarAsync(pagina: 1, tamanio: 2);

        Assert.Equal(7, pagina.Total);
        Assert.Equal(2, pagina.Items.Count);
        Assert.Equal(4000m, pagina.TotalImporte);
        Assert.Equal(1100m, pagina.TotalPendiente);
    }

    [Fact]
    public async Task LosTotalesRespetanLosFiltros()
    {
        var (servicio, _) = await PrepararAsync("compras-totales-filtrados");

        var pendientes = await servicio.ListarAsync(new FiltrosDeListadoDeCompras(EstadoPago: "pendiente"), tamanio: 1);
        var anuladas = await servicio.ListarAsync(new FiltrosDeListadoDeCompras(Estado: EstadoCompra.Anulada));

        Assert.Equal(2, pendientes.Total);
        Assert.Equal(1500m, pendientes.TotalImporte);
        Assert.Equal(1100m, pendientes.TotalPendiente);
        Assert.Equal(1, anuladas.Total);
        Assert.Equal(0m, anuladas.TotalImporte);
        Assert.Equal(0m, anuladas.TotalPendiente);
    }

    [Theory]
    [InlineData("estadoPago", "ascendente", "1,3,2,4,5,6,7")]
    [InlineData("estadoPago", "descendente", "2,4,1,3,5,6,7")]
    [InlineData("pendiente", "ascendente", "1,3,5,6,7,4,2")]
    [InlineData("pendiente", "descendente", "2,4,1,3,5,6,7")]
    [InlineData("total", "ascendente", "7,6,4,5,1,2,3")]
    [InlineData("total", "descendente", "1,2,3,5,4,6,7")]
    [InlineData("fechaComprobante", "ascendente", "1,2,3,4,5,6,7")]
    [InlineData("fechaComprobante", "descendente", "7,6,5,4,3,2,1")]
    public async Task LasPaginasContinuanElOrdenDelEstadoDePagoElPendienteElTotalYLaFechaDelComprobante(
        string orden, string direccion, string esperado)
    {
        var (servicio, ids) = await PrepararAsync($"compras-orden-pendiente-{orden}-{direccion}");

        Assert.Equal(PorPosicion(ids, esperado), await RecorrerAsync(servicio, orden, direccion));
    }

    [Fact]
    public async Task SinOrdenElListadoVaPorLaFechaDelComprobanteDescendente()
    {
        var (servicio, ids) = await PrepararAsync("compras-orden-defecto-fecha");

        Assert.Equal(PorPosicion(ids, "7,6,5,4,3,2,1"), await RecorrerAsync(servicio, null, null));
    }
}
