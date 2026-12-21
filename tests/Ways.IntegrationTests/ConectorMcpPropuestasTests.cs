using System.Net;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Ways.Api.Seguridad;
using Ways.Application.Asistente;
using Ways.Domain.Asistente;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;
using Ways.Infrastructure.Persistencia;
using Ways.Application.Abstracciones;
using static Ways.IntegrationTests.ApoyoDeConectorMcp;
using static Ways.IntegrationTests.ApoyoDeHerramientasDeCompras;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>proponer_ajuste_de_stock</c>, <c>mis_propuestas</c> y <c>descartar_propuesta</c> llamadas por <c>/mcp</c> con un token
/// real, contra Postgres como <c>ways_app</c>. Cada escritura, o su ausencia, se verifica leyendo la base: proponer no mueve
/// stock, y ninguna herramienta confirma.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ConectorMcpPropuestasTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string Proponer = "proponer_ajuste_de_stock";
    private const string Mis = "mis_propuestas";
    private const string Descartar = "descartar_propuesta";

    private readonly ApoyoDeConectorMcp _apoyo = new(fixture);
    private readonly ApoyoDeHerramientasDeCompras _compras = new(fixture);

    private sealed record Sesion(HttpClient Cliente, string Token, UsuarioDeTenant Usuario);

    private sealed record Escenario(
        WebApplicationFactory<Program> Host, Sesion Admin, Sesion OtroAdmin, int IdPuntoVenta, int IdArticulo)
        : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            Admin.Cliente.Dispose();
            OtroAdmin.Cliente.Dispose();
            await Host.DisposeAsync();
        }
    }

    private async Task<Escenario> PrepararAsync(string nombre)
    {
        var admin = await _apoyo.SembrarUsuarioDeTenantAsync(nombre);
        var otro = await _apoyo.SembrarUsuarioDeTenantAsync(nombre + "-otro", admin);
        var (_, idPuntoVenta) = await _compras.SembrarEmpresaConPuntoDeVentaAsync(admin.IdTenant, "Almacén Propio SA", "Local centro");
        var articulo = await _compras.SembrarArticuloAsync(admin.IdTenant, "Yerba Mate Suave 1 kg");

        var host = _apoyo.HostConConector($"{admin.Mail},{otro.Mail}");
        return new Escenario(host, await IniciarAsync(host, admin), await IniciarAsync(host, otro), idPuntoVenta, articulo.Id);
    }

    private static async Task<Sesion> IniciarAsync(WebApplicationFactory<Program> host, UsuarioDeTenant usuario)
    {
        var cliente = Cliente(host);
        var tokens = await ObtenerTokensAsync(cliente, usuario.Mail);
        return new Sesion(cliente, tokens.GetProperty("access_token").GetString()!, usuario);
    }

    private static Task<RespuestaDeHerramienta> LlamarAsync(Sesion sesion, string herramienta, object argumentos) =>
        LlamarHerramientaAsync(sesion.Cliente, sesion.Token, herramienta, argumentos);

    private static object Ajuste(Escenario e, decimal cantidad = 5m, string? observaciones = "Reposición contada") => new
    {
        idArticulo = e.IdArticulo, idPuntoVenta = e.IdPuntoVenta, cantidad, observaciones
    };

    private WaysDbContext Db(int idTenant) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, idTenant));

    private async Task<List<PropuestaAsistente>> PropuestasAsync(int idTenant)
    {
        await using var db = Db(idTenant);
        return await db.PropuestasAsistente.AsNoTracking().OrderBy(p => p.Id).ToListAsync();
    }

    private async Task<decimal> StockAsync(int idTenant, int idArticulo)
    {
        await using var db = Db(idTenant);
        return await db.Stock.Where(s => s.IdArticulo == idArticulo).SumAsync(s => s.Cantidad);
    }

    private static string Link(int id) => $"{UrlPublica}/admin/asistente/propuestas?id={id}";

    [Fact]
    public async Task ProponerCreaLaPropuestaPendienteConSuLinkYNoMueveStock()
    {
        await using var e = await PrepararAsync("mcp-proponer");

        var respuesta = await LlamarAsync(e.Admin, Proponer, Ajuste(e, 5m, "  Reposición contada  "));

        Assert.False(respuesta.EsError, respuesta.Texto);
        var propuesta = Assert.Single(await PropuestasAsync(e.Admin.Usuario.IdTenant));
        Assert.Equal(EstadosDePropuesta.Pendiente, propuesta.Estado);
        Assert.Equal(EjecutorDeAjusteDeStock.TipoDeAjuste, propuesta.Tipo);
        Assert.Equal(e.Admin.Usuario.IdUsuario, propuesta.IdUsuarioAutor);
        Assert.Equal(propuesta.CreatedAt.AddDays(PropuestaAsistente.DiasDeVigencia), propuesta.VenceEl);
        Assert.Contains("Yerba Mate Suave 1 kg", propuesta.Resumen, StringComparison.Ordinal);
        Assert.Contains("Reposición contada", propuesta.Resumen, StringComparison.Ordinal);
        Assert.DoesNotContain("  Reposición", propuesta.Resumen, StringComparison.Ordinal);
        using (var payload = System.Text.Json.JsonDocument.Parse(propuesta.Payload))
        {
            Assert.Equal(5m, payload.RootElement.GetProperty("cantidad").GetDecimal());
            Assert.Equal(e.IdArticulo, payload.RootElement.GetProperty("idArticulo").GetInt32());
        }

        Assert.Contains(Link(propuesta.Id), respuesta.Texto, StringComparison.Ordinal);
        Assert.Equal(0m, await StockAsync(e.Admin.Usuario.IdTenant, e.IdArticulo));

        await using var db = Db(e.Admin.Usuario.IdTenant);
        var auditoria = await db.Auditoria
            .Where(a => a.Entidad == "propuesta_asistente" && a.IdEntidad == propuesta.Id).ToListAsync();
        var fila = Assert.Single(auditoria);
        Assert.Equal("propuesta.creada", fila.Accion);
        Assert.Equal(e.Admin.Usuario.IdUsuario, fila.IdActor);
    }

    [Theory]
    [InlineData(0, "Reposición", "no puede ser cero")]
    [InlineData(1.2345, "Reposición", "hasta 3 decimales")]
    [InlineData(5, "   ", "observación")]
    public async Task ProponerRechazaUnAjusteInvalidoYNoCreaNada(double cantidad, string observaciones, string fragmento)
    {
        await using var e = await PrepararAsync("mcp-proponer-invalido-" + fragmento.Length);

        var respuesta = await LlamarAsync(e.Admin, Proponer, Ajuste(e, (decimal)cantidad, observaciones));

        Assert.True(respuesta.EsError);
        Assert.Contains(fragmento, respuesta.Texto, StringComparison.Ordinal);
        Assert.Empty(await PropuestasAsync(e.Admin.Usuario.IdTenant));
    }

    [Fact]
    public async Task ProponerRechazaObservacionesMasLargasQueElTope()
    {
        await using var e = await PrepararAsync("mcp-proponer-largo");

        var respuesta = await LlamarAsync(
            e.Admin, Proponer, Ajuste(e, 5m, new string('x', EjecutorDeAjusteDeStock.LargoMaximoDeObservaciones + 1)));

        Assert.True(respuesta.EsError);
        Assert.Contains($"hasta {EjecutorDeAjusteDeStock.LargoMaximoDeObservaciones} caracteres", respuesta.Texto, StringComparison.Ordinal);
        Assert.Empty(await PropuestasAsync(e.Admin.Usuario.IdTenant));
    }

    [Fact]
    public async Task ProponerRechazaUnArticuloOUnPuntoDeVentaQueNoSonDelTenant()
    {
        await using var e = await PrepararAsync("mcp-proponer-ajeno");
        var ajeno = await _apoyo.SembrarUsuarioDeTenantAsync("mcp-proponer-ajeno-otro-tenant");
        var (_, pvAjeno) = await _compras.SembrarEmpresaConPuntoDeVentaAsync(ajeno.IdTenant, "Otra SA", "Local ajeno");
        var articuloAjeno = await _compras.SembrarArticuloAsync(ajeno.IdTenant, "Artículo ajeno");

        var conArticuloAjeno = await LlamarAsync(
            e.Admin, Proponer, new { idArticulo = articuloAjeno.Id, idPuntoVenta = e.IdPuntoVenta, cantidad = 1m, observaciones = "x" });
        var conPuntoAjeno = await LlamarAsync(
            e.Admin, Proponer, new { idArticulo = e.IdArticulo, idPuntoVenta = pvAjeno, cantidad = 1m, observaciones = "x" });

        Assert.True(conArticuloAjeno.EsError);
        Assert.Contains("No existe el artículo", conArticuloAjeno.Texto, StringComparison.Ordinal);
        Assert.True(conPuntoAjeno.EsError);
        Assert.Contains("No existe el punto de venta", conPuntoAjeno.Texto, StringComparison.Ordinal);
        Assert.Empty(await PropuestasAsync(e.Admin.Usuario.IdTenant));
    }

    [Fact]
    public async Task UnRolSinPermisoNoPuedeProponerNiListarNiDescartar()
    {
        var usuario = await _apoyo.SembrarUsuarioDeTenantAsync("mcp-propuestas-supervisor");
        var (_, idPuntoVenta) = await _compras.SembrarEmpresaConPuntoDeVentaAsync(usuario.IdTenant, "Almacén SA", "Local");
        var articulo = await _compras.SembrarArticuloAsync(usuario.IdTenant, "Fideos");
        await _compras.CambiarRolAsync(usuario.IdUsuario, RolConocido.Supervisor);
        await using var host = _apoyo.HostConConector(usuario.Mail);
        using var cliente = Cliente(host);
        var token = (await ObtenerTokensAsync(cliente, usuario.Mail)).GetProperty("access_token").GetString()!;

        var proponer = await LlamarHerramientaAsync(
            cliente, token, Proponer, new { idArticulo = articulo.Id, idPuntoVenta, cantidad = 1m, observaciones = "x" });
        var mis = await LlamarHerramientaAsync(cliente, token, Mis, new { });
        var descartar = await LlamarHerramientaAsync(cliente, token, Descartar, new { idPropuesta = 1 });

        foreach (var respuesta in new[] { proponer, mis, descartar })
        {
            Assert.True(respuesta.EsError);
            Assert.Equal(Ways.Api.ConectorMcp.HerramientasDePropuestas.MensajeSinPermisoParaProponer, respuesta.Texto);
        }

        Assert.Empty(await PropuestasAsync(usuario.IdTenant));
    }

    [Fact]
    public async Task MisPropuestasListaSoloLasPropiasConSuEstadoYFiltraPorEstado()
    {
        await using var e = await PrepararAsync("mcp-mis");
        await LlamarAsync(e.Admin, Proponer, Ajuste(e, 1m, "Primera"));
        await LlamarAsync(e.Admin, Proponer, Ajuste(e, 2m, "Segunda"));
        await LlamarAsync(e.OtroAdmin, Proponer, Ajuste(e, 3m, "De otro"));
        var propias = (await PropuestasAsync(e.Admin.Usuario.IdTenant)).Where(p => p.IdUsuarioAutor == e.Admin.Usuario.IdUsuario).ToList();
        await LlamarAsync(e.Admin, Descartar, new { idPropuesta = propias[0].Id });

        var todas = await LlamarAsync(e.Admin, Mis, new { });
        var pendientes = await LlamarAsync(e.Admin, Mis, new { estado = "pendiente" });
        var descartadas = await LlamarAsync(e.Admin, Mis, new { estado = "descartada", limite = 1 });

        Assert.False(todas.EsError, todas.Texto);
        Assert.Contains("Primera", todas.Texto, StringComparison.Ordinal);
        Assert.Contains("Segunda", todas.Texto, StringComparison.Ordinal);
        Assert.DoesNotContain("De otro", todas.Texto, StringComparison.Ordinal);
        Assert.Contains(Link(propias[1].Id), todas.Texto, StringComparison.Ordinal);
        Assert.Contains("Segunda", pendientes.Texto, StringComparison.Ordinal);
        Assert.DoesNotContain("Primera", pendientes.Texto, StringComparison.Ordinal);
        Assert.Contains("Primera", descartadas.Texto, StringComparison.Ordinal);
        Assert.Contains("| descartada |", descartadas.Texto, StringComparison.Ordinal);
    }

    [Fact]
    public async Task MisPropuestasInformaUnaPendienteConElPlazoCumplidoComoVencidaYValidaElLimite()
    {
        await using var e = await PrepararAsync("mcp-mis-vencida");
        await LlamarAsync(e.Admin, Proponer, Ajuste(e, 1m, "Vieja"));
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            await db.PropuestasAsistente.ExecuteUpdateAsync(
                s => s.SetProperty(p => p.VenceEl, DateTimeOffset.UtcNow.AddMinutes(-1)));
        }

        var vencidas = await LlamarAsync(e.Admin, Mis, new { estado = "vencida" });
        var pendientes = await LlamarAsync(e.Admin, Mis, new { estado = "pendiente" });
        var limiteInvalido = await LlamarAsync(e.Admin, Mis, new { limite = 0 });
        var limiteExcedido = await LlamarAsync(
            e.Admin, Mis, new { limite = Ways.Api.ConectorMcp.HerramientasDePropuestas.LimiteMaximo + 1 });

        Assert.Contains("Vieja", vencidas.Texto, StringComparison.Ordinal);
        Assert.StartsWith("No hay propuestas", pendientes.Texto, StringComparison.Ordinal);
        Assert.True(limiteInvalido.EsError);
        Assert.True(limiteExcedido.EsError);
    }

    [Fact]
    public async Task DescartarCierraUnaPropiaPendienteYRepetirLoInformaSinError()
    {
        await using var e = await PrepararAsync("mcp-descartar");
        await LlamarAsync(e.Admin, Proponer, Ajuste(e));
        var id = Assert.Single(await PropuestasAsync(e.Admin.Usuario.IdTenant)).Id;

        var primera = await LlamarAsync(e.Admin, Descartar, new { idPropuesta = id });
        var segunda = await LlamarAsync(e.Admin, Descartar, new { idPropuesta = id });

        Assert.False(primera.EsError, primera.Texto);
        Assert.False(segunda.EsError, segunda.Texto);
        Assert.Contains("ya estaba descartada", segunda.Texto, StringComparison.Ordinal);
        var fila = Assert.Single(await PropuestasAsync(e.Admin.Usuario.IdTenant));
        Assert.Equal(EstadosDePropuesta.Descartada, fila.Estado);
        Assert.Equal(e.Admin.Usuario.IdUsuario, fila.IdUsuarioResolvio);
        Assert.Equal(0m, await StockAsync(e.Admin.Usuario.IdTenant, e.IdArticulo));
    }

    [Fact]
    public async Task RepetirElDescarteDeUnaPropiaMuyViejaLoInformaAunConMasDeCienPropuestasMasNuevas()
    {
        await using var e = await PrepararAsync("mcp-descartar-vieja");
        await LlamarAsync(e.Admin, Proponer, Ajuste(e));
        var idTenant = e.Admin.Usuario.IdTenant;
        var id = Assert.Single(await PropuestasAsync(idTenant)).Id;
        Assert.False((await LlamarAsync(e.Admin, Descartar, new { idPropuesta = id })).EsError);

        // Más propias y más nuevas que el tope de ListarPropiasAsync: la vieja ya no entra en ninguna página del listado.
        var ahora = DateTimeOffset.UtcNow.AddMinutes(1);
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            db.PropuestasAsistente.AddRange(Enumerable.Range(0, ServicioDePropuestasAsistente.LimiteMaximo + 1).Select(i =>
                PropuestaAsistente.Crear(
                    idTenant, EjecutorDeAjusteDeStock.TipoDeAjuste, "{}", $"Ajuste {i}", e.Admin.Usuario.IdUsuario,
                    ahora.AddSeconds(i))));
            await db.SaveChangesAsync();
        }

        var repetida = await LlamarAsync(e.Admin, Descartar, new { idPropuesta = id });

        Assert.False(repetida.EsError, repetida.Texto);
        Assert.Contains("ya estaba descartada", repetida.Texto, StringComparison.Ordinal);
    }

    [Fact]
    public async Task DescartarUnaPropuestaDeOtroUsuarioOInexistenteRespondeComoInexistenteYNoLaToca()
    {
        await using var e = await PrepararAsync("mcp-descartar-ajena");
        await LlamarAsync(e.OtroAdmin, Proponer, Ajuste(e));
        var id = Assert.Single(await PropuestasAsync(e.Admin.Usuario.IdTenant)).Id;

        var ajena = await LlamarAsync(e.Admin, Descartar, new { idPropuesta = id });
        var inexistente = await LlamarAsync(e.Admin, Descartar, new { idPropuesta = 99_999_999 });

        Assert.True(ajena.EsError);
        Assert.Contains("No existe la propuesta", ajena.Texto, StringComparison.Ordinal);
        Assert.True(inexistente.EsError);
        Assert.Equal(EstadosDePropuesta.Pendiente, Assert.Single(await PropuestasAsync(e.Admin.Usuario.IdTenant)).Estado);
    }

    [Fact]
    public async Task NoSePuedeDescartarUnaPropuestaYaConfirmada()
    {
        await using var e = await PrepararAsync("mcp-descartar-confirmada");
        await LlamarAsync(e.Admin, Proponer, Ajuste(e));
        var id = Assert.Single(await PropuestasAsync(e.Admin.Usuario.IdTenant)).Id;
        await using (var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            await db.PropuestasAsistente.Where(p => p.Id == id).ExecuteUpdateAsync(
                s => s.SetProperty(p => p.Estado, EstadosDePropuesta.Confirmada)
                    .SetProperty(p => p.IdUsuarioResolvio, e.OtroAdmin.Usuario.IdUsuario)
                    .SetProperty(p => p.ResueltaEl, DateTimeOffset.UtcNow));
        }

        var respuesta = await LlamarAsync(e.Admin, Descartar, new { idPropuesta = id });

        Assert.True(respuesta.EsError);
        Assert.Contains("ya está confirmada", respuesta.Texto, StringComparison.Ordinal);
        Assert.Equal(EstadosDePropuesta.Confirmada, Assert.Single(await PropuestasAsync(e.Admin.Usuario.IdTenant)).Estado);
    }

    [Fact]
    public async Task ElConectorNoPublicaNingunaHerramientaQueConfirme()
    {
        await using var e = await PrepararAsync("mcp-sin-confirmar");

        var (estado, lista) = await LlamarMcpAsync(e.Admin.Cliente, e.Admin.Token, "tools/list");

        Assert.Equal(HttpStatusCode.OK, estado);
        var nombres = lista!.Value.GetProperty("result").GetProperty("tools").EnumerateArray()
            .Select(h => h.GetProperty("name").GetString()!).ToList();
        Assert.DoesNotContain(nombres, n => n.Contains("confirm", StringComparison.OrdinalIgnoreCase));
        Assert.Contains(Proponer, nombres);
    }

    /// <summary>El ejecutor lleva el nombre de la política en Application, que no referencia a la API: tiene que ser el mismo
    /// texto que la política que protege <c>POST /api/stock/ajustes</c> y que exigen las herramientas.</summary>
    [Fact]
    public void LaPoliticaDelEjecutorDeAjusteEsLaDelEndpointDeAjustesDeStock() =>
        Assert.Equal(Politicas.GestionDeCatalogo, EjecutorDeAjusteDeStock.PoliticaDeAjuste);
}
