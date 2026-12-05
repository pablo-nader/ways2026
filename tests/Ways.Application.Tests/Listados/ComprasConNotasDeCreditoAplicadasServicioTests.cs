using Ways.Application.Compras;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.Pagos;
using Ways.Infrastructure.Multitenancy;

namespace Ways.Application.Tests.Listados;

/// <summary>Pendiente, estado de pago, orden, totales y lectores del pagado cuando una factura recibió crédito de notas de crédito
/// (<c>aplicaciones_nota_credito_compra</c>), sobre InMemory. Posiciones (1 a 5, en orden de alta):
/// <code>
/// pos tipo estado     total pagos  notas              pendiente  estadoPago
///  1  FA   Confirmada 1000  -      1000               0          Pagada
///  2  FA   Confirmada 1000  200    300                500        Pendiente
///  3  FA   Confirmada 1000  -      400 (liberada)     1000       Pendiente
///  4  FA   Confirmada 1000  -      -                  1000       Pendiente
///  5  NC   Confirmada 1500  -      (es la nota)       0          -
/// </code>
/// La nota (5) aplicó 1000 a la 1, 300 a la 2 y 400 a la 3 (esta última liberada, que no cuenta). Sin filtros: importe 2500 (la
/// nota resta) y pendiente 2500. Cada aserción distingue la fuente: sin sumar las aplicaciones de notas, la 1 sería 1000 pendiente.</summary>
public class ComprasConNotasDeCreditoAplicadasServicioTests : OrdenDeDocumentosBase
{
    private static async Task<(ServicioDeCompras Servicio, string BaseDeDatos, int[] Ids)> PrepararAsync(string baseDeDatos)
    {
        var ids = new int[5];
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

            (int Tipo, decimal Total)[] filas =
            [
                (factura.Id, 1000m), (factura.Id, 1000m), (factura.Id, 1000m), (factura.Id, 1000m), (nota.Id, 1500m)
            ];
            for (var i = 0; i < filas.Length; i++)
            {
                var compra = new ComprobanteCompra
                {
                    IdTenant = IdTenant, IdPuntoVenta = pv.Id, IdProveedor = proveedor.Id, IdTipoComprobante = filas[i].Tipo,
                    NumeroExterno = $"N-{i + 1}", Estado = EstadoCompra.Confirmada, FechaRecepcion = Dia(8, i + 1),
                    FechaComprobante = new DateOnly(2026, 8, i + 1), Total = filas[i].Total, CreatedAt = Ahora, UpdatedAt = Ahora
                };
                siembra.ComprobantesCompra.Add(compra);
                await siembra.SaveChangesAsync();
                ids[i] = compra.Id;
            }

            AplicacionNotaCreditoCompra DeLaNota(int posicion, decimal importe, bool liberada = false) => new()
            {
                IdTenant = IdTenant, IdNotaCredito = ids[4], IdComprobanteCompra = ids[posicion - 1], Importe = importe,
                Origen = OrigenAplicacionNotaCredito.Manual, IdEmpleado = 1, Fecha = Ahora, CreatedAt = Ahora, UpdatedAt = Ahora,
                DeletedAt = liberada ? Ahora : null
            };
            siembra.AplicacionesNotaCreditoCompra.AddRange(DeLaNota(1, 1000m), DeLaNota(2, 300m), DeLaNota(3, 400m, liberada: true));
            siembra.AplicacionesPago.Add(new AplicacionPago
            {
                IdTenant = IdTenant, IdPago = 1, IdComprobanteCompra = ids[1], Importe = 200m, IdEmpleado = 1, Fecha = Ahora,
                CreatedAt = Ahora, UpdatedAt = Ahora
            });
            await siembra.SaveChangesAsync();
        }

        return (new ServicioDeCompras(ContextoDelTenant(baseDeDatos), Reloj, Contexto, null!, null!), baseDeDatos, ids);
    }

    private static async Task<List<int>> RecorrerAsync(
        ServicioDeCompras servicio, string orden, string direccion, FiltrosDeListadoDeCompras? filtros = null)
    {
        var ids = new List<int>();
        for (var pagina = 1; pagina <= 5; pagina++)
        {
            var p = await servicio.ListarAsync(filtros, pagina: pagina, tamanio: 2, orden: orden, direccion: direccion);
            ids.AddRange(p.Items.Select(i => i.Id));
            if (pagina * 2 >= p.Total) break;
        }

        return ids;
    }

    [Fact]
    public async Task LaFilaTraeElPendienteYElEstadoDePagoDescontandoLasNotasAplicadasVivas()
    {
        var (servicio, _, ids) = await PrepararAsync("compras-notas-fila");

        var pagina = await servicio.ListarAsync(tamanio: 50);
        var porId = pagina.Items.ToDictionary(i => i.Id);

        Assert.Equal([0m, 500m, 1000m, 1000m, 0m], ids.Select(id => porId[id].SaldoPendiente).ToArray());
        Assert.Equal(["Pagada", "Pendiente", "Pendiente", "Pendiente", null], ids.Select(id => porId[id].EstadoPago).ToArray());
    }

    [Fact]
    public async Task LosTotalesSumanElPendienteConLasNotasAplicadasYLaNotaRestaDelImporte()
    {
        var (servicio, _, _) = await PrepararAsync("compras-notas-totales");

        var pagina = await servicio.ListarAsync(tamanio: 2);

        Assert.Equal(5, pagina.Total);
        Assert.Equal(2500m, pagina.TotalImporte);
        Assert.Equal(2500m, pagina.TotalPendiente);
    }

    [Fact]
    public async Task ElFiltroPorEstadoDePagoCuentaLasNotasAplicadas()
    {
        var (servicio, _, ids) = await PrepararAsync("compras-notas-filtro");

        var pagadas = await servicio.ListarAsync(new FiltrosDeListadoDeCompras(EstadoPago: "pagada"), tamanio: 50);
        var pendientes = await servicio.ListarAsync(new FiltrosDeListadoDeCompras(EstadoPago: "pendiente"), tamanio: 50);

        Assert.Equal([ids[0]], pagadas.Items.Select(i => i.Id).ToList());
        Assert.Equal([ids[1], ids[2], ids[3]], pendientes.Items.Select(i => i.Id).Order().ToList());
        Assert.Equal(2500m, pendientes.TotalPendiente);
    }

    [Theory]
    [InlineData("ascendente", "1,5,2,3,4")]
    [InlineData("descendente", "3,4,2,1,5")]
    public async Task ElOrdenPorPendienteUsaElSaldoQueDescuentaLasNotasAplicadas(string direccion, string esperado)
    {
        var (servicio, _, ids) = await PrepararAsync($"compras-notas-orden-{direccion}");

        var posiciones = esperado.Split(',').Select(p => ids[int.Parse(p) - 1]).ToList();
        Assert.Equal(posiciones, await RecorrerAsync(servicio, "pendiente", direccion));
    }

    /// <summary>La fuente única del pagado suma pagos y notas vivas, y no cuenta las notas liberadas ni lo de otra compra.</summary>
    [Fact]
    public async Task ElLectorDelPagadoSumaPagosYNotasVivasYNoLasLiberadas()
    {
        var (_, baseDeDatos, ids) = await PrepararAsync("compras-notas-lector");
        await using var db = ContextoDelTenant(baseDeDatos);

        var pagado = await LectorDePagadoPorCompra.LeerAsync(db, ids, CancellationToken.None);

        Assert.Equal([1000m, 500m, 0m, 0m, 0m], ids.Select(id => pagado[id]).ToArray());
    }

    [Fact]
    public async Task LosLectoresDeNotasSumanPorFacturaYPorNotaSoloLoVivo()
    {
        var (_, baseDeDatos, ids) = await PrepararAsync("compras-notas-lectores-de-notas");
        await using var db = ContextoDelTenant(baseDeDatos);

        var porFactura = await LectorDeAplicacionesDeNotaDeCredito.LeerAplicadoALasFacturasAsync(db, ids, CancellationToken.None);
        var porNota = await LectorDeAplicacionesDeNotaDeCredito.LeerAplicadoDeLasNotasAsync(db, ids, CancellationToken.None);

        Assert.Equal([1000m, 300m], [porFactura[ids[0]], porFactura[ids[1]]]);
        Assert.False(porFactura.ContainsKey(ids[2]));
        Assert.False(porFactura.ContainsKey(ids[3]));
        Assert.Equal(1300m, porNota[ids[4]]);
        Assert.Single(porNota);
        Assert.Empty(await LectorDeAplicacionesDeNotaDeCredito.LeerAplicadoALasFacturasAsync(db, [], CancellationToken.None));
        Assert.Empty(await LectorDeAplicacionesDeNotaDeCredito.LeerAplicadoDeLasNotasAsync(db, [], CancellationToken.None));
    }
}
