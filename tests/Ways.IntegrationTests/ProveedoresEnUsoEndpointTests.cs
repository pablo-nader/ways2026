using System.Net;
using Ways.Domain.Articulos;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Proveedores;
using Ways.Domain.Catalogos;
using Microsoft.EntityFrameworkCore;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDePadrones;

namespace Ways.IntegrationTests;

/// <summary><c>enUso</c> de <c>GET /api/proveedores</c> contra Postgres real: dice por fila lo mismo que va a contestar
/// el <c>DELETE</c> de ese proveedor.</summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ProveedoresEnUsoEndpointTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string Ruta = "/api/proveedores";

    /// <summary>Cinco proveedores, uno por situación: 0 sin nada, 1 solo con días de pedido (no bloquean), 2 con un
    /// movimiento de cuenta corriente, 3 habitual de un artículo vivo y 4 habitual de un artículo dado de baja.</summary>
    private async Task<int[]> SembrarAsync(Escenario e)
    {
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;
        var proveedores = Enumerable.Range(0, 5)
            .Select(i => new Proveedor
            {
                IdTenant = e.IdTenant, RazonSocial = $"Proveedor {i}", IdCondicionFiscal = e.IdCondicionFiscalCf,
                CreatedAt = ahora, UpdatedAt = ahora
            })
            .ToList();
        db.Proveedores.AddRange(proveedores);
        await db.SaveChangesAsync();

        db.ProveedoresDiasPedido.Add(new ProveedorDiaPedido
        {
            IdTenant = e.IdTenant, IdProveedor = proveedores[1].Id, DiaPedido = 1, DiaEntrega = 2,
            CreatedAt = ahora, UpdatedAt = ahora
        });
        db.MovimientosCuentaCorrienteProveedor.Add(new MovimientoCuentaCorrienteProveedor
        {
            IdTenant = e.IdTenant, IdProveedor = proveedores[2].Id, Fecha = ahora,
            Tipo = TipoMovimientoCcProveedor.Apertura, Importe = 0m, SaldoResultante = 0m
        });

        var area = new Area { IdTenant = e.IdTenant, Nombre = "Área en uso", CreatedAt = ahora, UpdatedAt = ahora };
        db.Areas.Add(area);
        await db.SaveChangesAsync();

        var idAlicuota = await db.AlicuotasIva.Select(a => a.Id).FirstAsync();
        foreach (var (indice, baja) in new[] { (3, (DateTimeOffset?)null), (4, ahora) })
        {
            db.Articulos.Add(new Articulo
            {
                IdTenant = e.IdTenant, CodigoInterno = $"USO{indice}", Nombre = $"Artículo {indice}", IdArea = area.Id,
                IdProveedorHabitual = proveedores[indice].Id, IdAlicuotaIva = idAlicuota, UnidadVenta = UnidadVenta.Unidad,
                EsProducto = true, DisponibleParaTodas = true, CreatedAt = ahora, UpdatedAt = ahora, DeletedAt = baja
            });
        }

        await db.SaveChangesAsync();

        return [.. proveedores.Select(p => p.Id)];
    }

    [Fact]
    public async Task EnUsoDiceDeCadaFilaLoMismoQueVaAContestarSuBaja()
    {
        var e = await AprovisionarAsync("ProvEnUso", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        var ids = await SembrarAsync(e);

        var pagina = await PedirAsync(admin, Ruta, "orden=razonSocial&direccion=ascendente");
        var enUso = pagina.GetProperty("items").EnumerateArray()
            .ToDictionary(i => i.GetProperty("id").GetInt32(), i => i.GetProperty("enUso").GetBoolean());

        Assert.Equal([false, false, true, true, true], ids.Select(id => enUso[id]));

        var bajas = new List<HttpStatusCode>();
        foreach (var id in ids)
        {
            bajas.Add((await admin.DeleteAsync($"{Ruta}/{id}")).StatusCode);
        }

        Assert.Equal(
            ids.Select(id => enUso[id] ? HttpStatusCode.Conflict : HttpStatusCode.NoContent),
            bajas);
    }

    [Fact]
    public async Task EnUsoSigueALaFilaEnCadaPagina()
    {
        var e = await AprovisionarAsync("ProvEnUsoPaginas", fixture);
        using var admin = await ClienteAsync(e.MailAdmin, e.PasswordAdmin, fixture);
        await SembrarAsync(e);

        var segunda = await PedirAsync(admin, Ruta, "orden=razonSocial&direccion=descendente&tamanio=2&pagina=2");

        Assert.Equal(
            [("Proveedor 2", true), ("Proveedor 1", false)],
            segunda.GetProperty("items").EnumerateArray()
                .Select(i => (i.GetProperty("razonSocial").GetString()!, i.GetProperty("enUso").GetBoolean())));
    }
}
