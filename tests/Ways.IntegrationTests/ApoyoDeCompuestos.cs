using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Ways.Application.Composicion;
using Ways.Application.Ventas;
using Ways.Domain.Articulos;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Precios;
using Ways.Domain.Stock;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>Siembra, ventas y lecturas de las pruebas de artículos compuestos. Las recetas se cargan siempre por el
/// endpoint; el stock se siembra y se lee directo sobre la base.</summary>
internal sealed class ApoyoDeCompuestos(WaysApiFixture fixture)
{
    /// <summary>Por encima del costo de cualquier receta de estas pruebas: el piso de costo no lo toca.</summary>
    public const decimal Precio = 1000m;

    private readonly ApoyoDeFamilias apoyo = new(fixture);

    public sealed record Local(ApoyoDeFamilias.Entorno E, int IdSucursal, int IdMedioEfectivo) : IDisposable
    {
        public HttpClient Admin => E.Admin;

        public void Dispose() => E.Dispose();
    }

    public async Task<Local> PrepararAsync(string nombre)
    {
        var e = await apoyo.PrepararAsync(nombre);

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        db.TurnosCaja.Add(new TurnoCaja
        {
            IdTenant = e.IdTenant, IdPuntoVenta = e.IdPuntoVenta, IdEmpleadoApertura = e.IdActorAdmin, FechaApertura = ahora,
            FondoInicial = 0m, Estado = EstadoTurno.Abierto, CreatedAt = ahora, UpdatedAt = ahora
        });
        await db.SaveChangesAsync();

        return new Local(
            e, await SucursalDePrueba.DeAsync(db, e.IdPuntoVenta),
            await db.MediosPago
                .IgnoreQueryFilters()
                .Where(m => m.IdTenant == e.IdTenant && m.Comportamiento == ComportamientoMedioPago.Efectivo)
                .Select(m => m.Id)
                .FirstAsync());
    }

    /// <summary>Un artículo con precio en la lista general. Sin <paramref name="stock"/> no tiene fila de stock.</summary>
    public async Task<int> ArticuloAsync(
        Local local, string nombre, decimal? stock = null, UnidadVenta unidad = UnidadVenta.Unidad, bool controlaLote = false,
        decimal costoNominal = 45m)
    {
        var id = await apoyo.SembrarArticuloAsync(local.E, nombre, ApoyoDeFamilias.ValoresBase(local.E) with
        {
            UnidadVenta = unidad, ControlaLote = controlaLote, CostoNominal = costoNominal,
            AcumulaEnVenta = unidad != UnidadVenta.Importe
        });

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        db.Precios.Add(new Precio
        {
            IdTenant = local.E.IdTenant, IdArticulo = id, IdListaPrecio = local.E.IdListaGeneral, Monto = Precio,
            VigenteDesde = ahora.AddDays(-1), CreatedAt = ahora, UpdatedAt = ahora
        });
        await db.SaveChangesAsync();

        if (stock is { } cantidad)
        {
            await SembrarStockAsync(local, id, cantidad);
        }

        return id;
    }

    public async Task SembrarStockAsync(Local local, int idArticulo, decimal cantidad)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        db.Stock.Add(new Stock
        {
            IdArticulo = idArticulo, IdSucursal = local.IdSucursal, IdTenant = local.E.IdTenant, Cantidad = cantidad
        });
        await db.SaveChangesAsync();
    }

    public static Task<HttpResponseMessage> GuardarRecetaAsync(
        HttpClient cliente, int idCompuesto, params (int Id, decimal Cantidad)[] componentes) =>
        cliente.PutAsJsonAsync(
            $"/api/articulos/{idCompuesto}/composicion",
            new GuardadoDeComposicion([.. componentes.Select(c => new ComponenteSolicitado(c.Id, c.Cantidad))], null),
            ApoyoDeFamilias.OpcionesJson);

    public static async Task RecetaAsync(Local local, int idCompuesto, params (int Id, decimal Cantidad)[] componentes) =>
        await ExigirAsync(await GuardarRecetaAsync(local.Admin, idCompuesto, componentes), HttpStatusCode.OK);

    public static async Task<ComposicionDeArticulo> ComposicionAsync(HttpClient cliente, int idArticulo, int? idPuntoVenta)
    {
        var respuesta = await cliente.GetAsync(
            $"/api/articulos/{idArticulo}/composicion" + (idPuntoVenta is { } pv ? $"?idPuntoVenta={pv}" : ""));
        await ExigirAsync(respuesta, HttpStatusCode.OK);

        return (await respuesta.Content.ReadFromJsonAsync<ComposicionDeArticulo>(ApoyoDeFamilias.OpcionesJson))!;
    }

    public static SolicitudDeVenta Venta(Local local, params LineaDeVenta[] lineas)
    {
        var total = lineas.Sum(l => l.Cantidad * Precio);

        return new SolicitudDeVenta(
            local.E.IdPuntoVenta, null, "TX", null, lineas, [new PagoDeVenta(local.IdMedioEfectivo, total, null, 0m)], null,
            null);
    }

    public static async Task<ComprobanteEmitido> VenderAsync(Local local, params LineaDeVenta[] lineas)
    {
        var respuesta = await local.Admin.PostAsJsonAsync("/api/ventas", Venta(local, lineas));
        await ExigirAsync(respuesta, HttpStatusCode.Created);

        return (await respuesta.Content.ReadFromJsonAsync<ComprobanteEmitido>(ApoyoDeFamilias.OpcionesJson))!;
    }

    public static async Task<ComprobanteEmitido> DevolverAsync(Local local, int idTicket, int idArticulo, decimal unidades)
    {
        var respuesta = await ApoyoDeDevoluciones.PostearAsync(
            local.Admin,
            new SolicitudDeVenta(
                local.E.IdPuntoVenta, null, "NCX", idTicket, [new LineaDeVenta(idArticulo, unidades, null)], [], null, null),
            local.IdMedioEfectivo);
        await ExigirAsync(respuesta, HttpStatusCode.Created);

        return (await respuesta.Content.ReadFromJsonAsync<ComprobanteEmitido>(ApoyoDeFamilias.OpcionesJson))!;
    }

    public async Task<decimal> StockAsync(Local local, int idArticulo)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        return await db.Stock.IgnoreQueryFilters()
            .Where(s => s.IdArticulo == idArticulo && s.IdSucursal == local.IdSucursal)
            .Select(s => s.Cantidad)
            .FirstOrDefaultAsync();
    }

    /// <summary>Lo consumido por los items de un comprobante, como (componente, lote, cantidad) ordenado.</summary>
    public async Task<List<(int IdArticulo, int? IdLote, decimal Cantidad)>> ConsumosDeVentaAsync(int idComprobante)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        var filas = await (
                from i in db.ItemsComprobanteVenta.IgnoreQueryFilters()
                join c in db.ItemsComprobanteVentaConsumos.IgnoreQueryFilters() on i.Id equals c.IdItemComprobanteVenta
                where i.IdComprobanteVenta == idComprobante
                orderby i.Id, c.IdArticulo
                select new { c.IdArticulo, c.IdLote, c.Cantidad })
            .ToListAsync();

        return [.. filas.Select(f => (f.IdArticulo, f.IdLote, f.Cantidad))];
    }

    public async Task<List<(int IdArticulo, decimal Cantidad)>> ConsumosDeRemitoAsync(int idRemito)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);

        var filas = await (
                from i in db.ItemsRemito.IgnoreQueryFilters()
                join c in db.ItemsRemitoConsumos.IgnoreQueryFilters() on i.Id equals c.IdItemRemito
                where i.IdRemito == idRemito
                orderby i.Id, c.IdArticulo
                select new { c.IdArticulo, c.Cantidad })
            .ToListAsync();

        return [.. filas.Select(f => (f.IdArticulo, f.Cantidad))];
    }

    public static async Task ExigirAsync(HttpResponseMessage respuesta, HttpStatusCode estado)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == estado, $"{(int)respuesta.StatusCode}: {cuerpo}");
    }

    public static async Task ExigirRechazoAsync(HttpResponseMessage respuesta, HttpStatusCode estado, string codigo)
    {
        await ExigirAsync(respuesta, estado);
        var cuerpo = JsonDocument.Parse(await respuesta.Content.ReadAsStringAsync()).RootElement;
        Assert.Equal(codigo, cuerpo.GetProperty("codigo").GetString());
    }

    /// <summary>Rendezvous determinístico: una conexión cruda ejecuta <paramref name="sostener"/> y lo deja sin
    /// confirmar, el pedido queda observado esperando ese lock, y recién ahí se ejecuta <paramref name="antesDeSoltar"/> y
    /// se confirma.</summary>
    public async Task<HttpResponseMessage> ConElLockTomadoAsync(
        int idTenant, Func<NpgsqlConnection, NpgsqlTransaction, Task> sostener, Func<Task<HttpResponseMessage>> pedido,
        Func<NpgsqlConnection, NpgsqlTransaction, Task>? antesDeSoltar = null)
    {
        var (poll, sostenedor, transaccion) = await apoyo.AbrirSostenedorAsync(idTenant);

        await using (poll)
        await using (sostenedor)
        {
            await sostener(sostenedor, transaccion);
            var enCurso = pedido();

            await ApoyoDeFamilias.EsperarAsync(
                async () => enCurso.IsCompleted
                    ? throw new Xunit.Sdk.XunitException(
                        $"El pedido terminó sin esperar el lock: {await (await enCurso).Content.ReadAsStringAsync()}")
                    : await EsperandoAlgunLockAsync(poll),
                "El pedido no quedó esperando ningún lock.");

            if (antesDeSoltar is not null)
            {
                await antesDeSoltar(sostenedor, transaccion);
            }

            await transaccion.CommitAsync();

            return await enCurso;
        }
    }

    private static async Task<ApoyoDeFamilias.Pid?> EsperandoAlgunLockAsync(NpgsqlConnection poll)
    {
        await using var comando = new NpgsqlCommand("SELECT pid FROM pg_locks WHERE NOT granted LIMIT 1", poll);

        return await comando.ExecuteScalarAsync() is int pid ? new ApoyoDeFamilias.Pid(pid) : null;
    }
}
