using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Ways.Api.Seguridad;
using Ways.Application.Ventas;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDeCompuestos;
using static Ways.IntegrationTests.ApoyoDeFamilias;

namespace Ways.IntegrationTests;

/// <summary>Las restricciones de las tablas de consumos (db-error-backstops): la base las rechaza y el manejador de
/// errores las traduce. Las escribe solo el servidor, así que no hay carrera alcanzable por HTTP.</summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ComposicionBackstopTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeCompuestos apoyo = new(fixture);

    [Fact]
    public async Task LasTablasDeConsumosRechazanRepetidosYNegativos()
    {
        using var local = await apoyo.PrepararAsync(nameof(LasTablasDeConsumosRechazanRepetidosYNegativos));
        var a = await apoyo.ArticuloAsync(local, "a", 10m);
        var compuesto = await apoyo.ArticuloAsync(local, "compuesto");
        await RecetaAsync(local, compuesto, (a, 1m));
        var venta = await VenderAsync(local, new LineaDeVenta(compuesto, 1m, null));
        var remito = await local.Admin.PostAsync(
            "/api/remitos",
            System.Net.Http.Json.JsonContent.Create(
                new SolicitudDeRemito(local.E.IdPuntoVenta, null, "Calle 1", null, [new LineaDeRemito(compuesto, 1m, null)])));
        var idRemito = System.Text.Json.JsonDocument.Parse(await remito.Content.ReadAsStringAsync())
            .RootElement.GetProperty("id").GetInt32();
        await ExigirAsync(
            await local.Admin.PostAsync($"/api/remitos/{idRemito}/emitir", null), System.Net.HttpStatusCode.OK);

        int idItemDeVenta;
        int idItemDeRemito;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            idItemDeVenta = await db.ItemsComprobanteVenta.IgnoreQueryFilters()
                .Where(i => i.IdComprobanteVenta == venta.Id).Select(i => i.Id).SingleAsync();
            idItemDeRemito = await db.ItemsRemito.IgnoreQueryFilters()
                .Where(i => i.IdRemito == idRemito).Select(i => i.Id).SingleAsync();
        }

        foreach (var (tabla, columna, idItem) in new[]
        {
            ("items_comprobante_venta_consumos", "id_item_comprobante_venta", idItemDeVenta),
            ("items_remito_consumos", "id_item_remito", idItemDeRemito)
        })
        {
            var insercion = $"INSERT INTO {tabla} (id_tenant, {columna}, id_articulo, cantidad) VALUES ($1, $2, $3, $4)";

            await ExigirViolacionAsync(
                local.E.IdTenant, insercion, "23505", $"ux_{tabla}_articulo", local.E.IdTenant, idItem, a, 1m);
            await ExigirViolacionAsync(
                local.E.IdTenant, insercion, "23514", $"ck_{tabla}_cantidad_no_negativa", local.E.IdTenant, idItem, compuesto,
                -1m);
        }
    }

    private async Task ExigirViolacionAsync(
        int idTenant, string sql, string sqlState, string restriccion, params object[] parametros)
    {
        await using var conexion = await fixture.AbrirConexionCrudaAsync("tenant", idTenant);
        await using var transaccion = await conexion.BeginTransactionAsync();

        var error = await Assert.ThrowsAsync<PostgresException>(
            () => EjecutarAsync(conexion, transaccion, sql, parametros));

        Assert.Equal((sqlState, restriccion), (error.SqlState, error.ConstraintName));
    }

    [Theory]
    [InlineData("23505", "ux_items_comprobante_venta_consumos_articulo", 409, "consumo_duplicado")]
    [InlineData("23505", "ux_items_remito_consumos_articulo", 409, "consumo_duplicado")]
    [InlineData("23514", "ck_items_comprobante_venta_consumos_cantidad_no_negativa", 400, "consumo_invalido")]
    [InlineData("23514", "ck_items_remito_consumos_cantidad_no_negativa", 400, "consumo_invalido")]
    public async Task ElManejadorTraduceCadaRestriccion(string sqlState, string restriccion, int estado, string codigo)
    {
        var problemas = new ProblemasCapturados();
        var manejador = new ManejadorDeErrores(problemas, NullLogger<ManejadorDeErrores>.Instance);
        var contexto = new DefaultHttpContext();
        var error = new PostgresException(
            "mensaje de prueba", "ERROR", "ERROR", sqlState, constraintName: restriccion);

        Assert.True(await manejador.TryHandleAsync(contexto, new DbUpdateException("x", error), CancellationToken.None));

        Assert.Equal((estado, codigo), (contexto.Response.StatusCode, problemas.Codigo));
    }

    private sealed class ProblemasCapturados : IProblemDetailsService
    {
        public string? Codigo { get; private set; }

        public ValueTask<bool> TryWriteAsync(ProblemDetailsContext context)
        {
            Codigo = context.ProblemDetails.Extensions["codigo"] as string;
            return ValueTask.FromResult(true);
        }

        public ValueTask WriteAsync(ProblemDetailsContext context)
        {
            Codigo = context.ProblemDetails.Extensions["codigo"] as string;
            return ValueTask.CompletedTask;
        }
    }
}
