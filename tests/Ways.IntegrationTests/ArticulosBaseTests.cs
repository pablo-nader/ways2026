using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Ways.Application.ArticulosBase;
using Ways.Application.Articulos;
using Ways.Application.Catalogos;
using Ways.Infrastructure.Multitenancy;
using static Ways.IntegrationTests.ApoyoDeNombresDeArticulos;

namespace Ways.IntegrationTests;

/// <summary>
/// Los catálogos que componen el nombre de un artículo (productos, variantes, presentaciones, unidades de medida) y el ABM
/// de artículos base (doc 10 §3), contra Postgres real y sobre <c>ways_app</c>.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ArticulosBaseTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private readonly ApoyoDeFamilias _apoyo = new(fixture);

    [Theory]
    [InlineData("productos", "producto_en_uso")]
    [InlineData("variantes", "variante_en_uso")]
    [InlineData("presentaciones", "presentacion_en_uso")]
    [InlineData("unidades-medida", "unidad_medida_en_uso")]
    public async Task ElCatalogoSeAdministraYSoloSeDaDeBajaSinUso(string recurso, string codigoEnUso)
    {
        using var e = await _apoyo.PrepararAsync($"catalogo-{recurso}");
        var url = $"/api/catalogos/{recurso}";

        object Cuerpo(string nombre) => new { nombre, idEmpresa = (int?)null, abreviatura = "ab", activo = true };

        var libre = await LeerAsync<ProductoListado>(
            await e.Admin.PostAsJsonAsync(url, Cuerpo("Libre")), HttpStatusCode.Created);
        var usado = await LeerAsync<ProductoListado>(
            await e.Admin.PostAsJsonAsync(url, Cuerpo("Usado")), HttpStatusCode.Created);

        await ExigirErrorAsync(await e.Admin.PostAsJsonAsync(url, Cuerpo("usado")), HttpStatusCode.Conflict, "nombre_duplicado");

        var editado = await LeerAsync<ProductoListado>(
            await e.Admin.PutAsJsonAsync($"{url}/{libre.Id}", Cuerpo("Renombrado")));
        Assert.Equal("Renombrado", editado.Nombre);

        var caracteristicas = recurso switch
        {
            "productos" => new CaracteristicasDeArticulo(IdProducto: usado.Id),
            "variantes" => new CaracteristicasDeArticulo(IdVariante: usado.Id),
            "presentaciones" => new CaracteristicasDeArticulo(IdPresentacion: usado.Id),
            _ => new CaracteristicasDeArticulo(Tamano: 1m, IdUnidadMedida: usado.Id)
        };
        await CrearArticuloAsync(e.Admin, Alta(e, "Con referencia", caracteristicas));

        await ExigirErrorAsync(await e.Admin.DeleteAsync($"{url}/{usado.Id}"), HttpStatusCode.Conflict, codigoEnUso);
        Assert.Equal(HttpStatusCode.NoContent, (await e.Admin.DeleteAsync($"{url}/{libre.Id}")).StatusCode);

        var listado = await LeerAsync<List<ProductoListado>>(await e.Admin.GetAsync(url));
        Assert.Equal([usado.Id], listado.Select(x => x.Id));

        await ExigirErrorAsync(
            await e.Admin.PutAsJsonAsync($"{url}/{libre.Id}", Cuerpo("")), HttpStatusCode.NotFound, "no_encontrado");
    }

    [Fact]
    public async Task LaPresentacionInformaSuAbreviaturaYCuantosArticulosLaUsan()
    {
        using var e = await _apoyo.PrepararAsync("presentacion-cuenta");
        var usada = await CrearPresentacionAsync(e.Admin, "Lata", " lata ");
        var libre = await CrearPresentacionAsync(e.Admin, "Botella", null);
        var caracteristicas = new CaracteristicasDeArticulo(IdPresentacion: usada);
        await CrearArticuloAsync(e.Admin, Alta(e, "Uno", caracteristicas));
        await CrearArticuloAsync(e.Admin, Alta(e, "Dos", caracteristicas));

        var listado = await LeerAsync<List<PresentacionListado>>(await e.Admin.GetAsync("/api/catalogos/presentaciones"));

        var lata = listado.Single(p => p.Id == usada);
        Assert.Equal(("lata", 2), (lata.Abreviatura, lata.Articulos));
        var botella = listado.Single(p => p.Id == libre);
        Assert.Equal((null, 0), (botella.Abreviatura, botella.Articulos));

        var detalle = await LeerAsync<PresentacionListado>(await e.Admin.GetAsync($"/api/catalogos/presentaciones/{usada}"));
        Assert.Equal(2, detalle.Articulos);
    }

    [Fact]
    public async Task LaUnidadDeMedidaExigeAbreviaturaDeHastaVeinteCaracteres()
    {
        using var e = await _apoyo.PrepararAsync("unidad-abreviatura");
        const string Url = "/api/catalogos/unidades-medida";

        await ExigirErrorAsync(
            await e.Admin.PostAsJsonAsync(Url, new UnidadMedidaAlta("Sin", null, "  ")),
            HttpStatusCode.BadRequest, "abreviatura_requerida");
        await ExigirErrorAsync(
            await e.Admin.PostAsJsonAsync(Url, new UnidadMedidaAlta("Larga", null, new string('a', 21))),
            HttpStatusCode.BadRequest, "abreviatura_muy_larga");
        await ExigirErrorAsync(
            await e.Admin.PostAsJsonAsync("/api/catalogos/presentaciones", new PresentacionAlta("Larga", null, new string('a', 21))),
            HttpStatusCode.BadRequest, "abreviatura_muy_larga");
    }

    [Fact]
    public async Task LaBaseSeCreaListaYDetallaSinArticulos()
    {
        using var e = await _apoyo.PrepararAsync("base-alta");
        var producto = await CrearProductoAsync(e.Admin, "Gaseosa");
        var marca = await CrearMarcaAsync(e.Admin, "Acme");
        var variante = await CrearVarianteAsync(e.Admin, "Cola");

        var completa = await CrearBaseAsync(e.Admin, producto, marca, variante);
        var soloMarca = await CrearBaseAsync(e.Admin, null, marca, null);

        Assert.Equal("Gaseosa Acme Cola", completa.Nombre);
        Assert.Equal(("Gaseosa", "Acme", "Cola"), (completa.Producto, completa.Marca, completa.Variante));
        Assert.Empty(completa.Articulos);

        var listado = await LeerAsync<List<ArticuloBaseListado>>(await e.Admin.GetAsync("/api/articulos-base"));
        Assert.Equal(["Acme", "Gaseosa Acme Cola"], listado.Select(b => b.Nombre));
        Assert.Equal(soloMarca.Id, listado[0].Id);
        Assert.All(listado, b => Assert.Equal(0, b.CantidadArticulos));
    }

    [Fact]
    public async Task LaBaseExigeAlgunDatoReferenciasVivasYUnaCombinacionUnica()
    {
        using var e = await _apoyo.PrepararAsync("base-reglas");
        var marca = await CrearMarcaAsync(e.Admin, "Única");
        var otra = await CrearMarcaAsync(e.Admin, "Otra");

        await ExigirErrorAsync(
            await PostBaseAsync(e.Admin, null, null, null), HttpStatusCode.BadRequest, "articulo_base_sin_datos");
        await ExigirErrorAsync(
            await PostBaseAsync(e.Admin, 999_999, null, null), HttpStatusCode.BadRequest, "referencia_invalida");
        await ExigirErrorAsync(
            await PostBaseAsync(e.Admin, null, 999_999, null), HttpStatusCode.BadRequest, "referencia_invalida");
        await ExigirErrorAsync(
            await PostBaseAsync(e.Admin, null, null, 999_999), HttpStatusCode.BadRequest, "referencia_invalida");

        await CrearBaseAsync(e.Admin, null, marca, null);
        await ExigirErrorAsync(
            await PostBaseAsync(e.Admin, null, marca, null), HttpStatusCode.Conflict, "articulo_base_duplicado");

        var segunda = await CrearBaseAsync(e.Admin, null, otra, null);
        await ExigirErrorAsync(
            await e.Admin.PutAsJsonAsync($"/api/articulos-base/{segunda.Id}", new EdicionArticuloBase(IdMarca: marca), Json),
            HttpStatusCode.Conflict, "articulo_base_duplicado");

        // Guardar la propia combinación no es un duplicado.
        await LeerAsync<ArticuloBaseDetalle>(
            await e.Admin.PutAsJsonAsync($"/api/articulos-base/{segunda.Id}", new EdicionArticuloBase(IdMarca: otra), Json));
    }

    [Fact]
    public async Task UnaBaseInexistenteRindeNoEncontradoAntesDeValidarElPedido()
    {
        using var e = await _apoyo.PrepararAsync("base-404");

        await ExigirErrorAsync(
            await e.Admin.PutAsJsonAsync("/api/articulos-base/999999", new EdicionArticuloBase(), Json),
            HttpStatusCode.NotFound, "no_encontrado");
        await ExigirErrorAsync(await e.Admin.GetAsync("/api/articulos-base/999999"), HttpStatusCode.NotFound, "no_encontrado");
        await ExigirErrorAsync(
            await e.Admin.DeleteAsync("/api/articulos-base/999999"), HttpStatusCode.NotFound, "no_encontrado");
    }

    [Fact]
    public async Task QuitarUnArticuloLoSacaConservandoSusDatosYLaBaseSoloSeBorraVacia()
    {
        using var e = await _apoyo.PrepararAsync("base-quitar");
        var marca = await CrearMarcaAsync(e.Admin, "Acme");
        var otraMarca = await CrearMarcaAsync(e.Admin, "Beta");
        var baseDeArticulos = await CrearBaseAsync(e.Admin, null, marca, null);
        var caracteristicas = new CaracteristicasDeArticulo(
            IdArticuloBase: baseDeArticulos.Id, Tamano: 2m, NombrePersonalizado: false);
        var quitado = await CrearArticuloAsync(e.Admin, Alta(e, null, caracteristicas));
        var queda = await CrearArticuloAsync(e.Admin, Alta(e, "A mano", new CaracteristicasDeArticulo(baseDeArticulos.Id)));
        var ajeno = await CrearArticuloAsync(e.Admin, Alta(e, "Sin base"));
        var url = $"/api/articulos-base/{baseDeArticulos.Id}";

        await ExigirErrorAsync(await e.Admin.DeleteAsync(url), HttpStatusCode.Conflict, "articulo_base_en_uso");

        await ExigirErrorAsync(
            await e.Admin.PutAsJsonAsync(
                url, new EdicionArticuloBase(IdMarca: otraMarca, IdsArticulosAQuitar: [ajeno.Id]), Json),
            HttpStatusCode.BadRequest, "referencia_invalida");
        Assert.Equal(marca, (await ArticuloAsync(e.Admin, queda.Id)).IdMarca);

        var editada = await LeerAsync<ArticuloBaseDetalle>(await e.Admin.PutAsJsonAsync(
            url, new EdicionArticuloBase(IdMarca: otraMarca, IdsArticulosAQuitar: [quitado.Id]), Json));

        Assert.Equal([queda.Id], editada.Articulos.Select(a => a.Id));
        Assert.Equal(1, editada.CantidadArticulos);

        var fuera = await ArticuloAsync(e.Admin, quitado.Id);
        Assert.Equal((null, marca, "Acme 2"), (fuera.IdArticuloBase, fuera.IdMarca, fuera.Nombre));
        Assert.False(fuera.NombrePersonalizado);

        var dentro = await ArticuloAsync(e.Admin, queda.Id);
        Assert.Equal((baseDeArticulos.Id, otraMarca, "A mano"), (dentro.IdArticuloBase!.Value, dentro.IdMarca, dentro.Nombre));

        await LeerAsync<ArticuloBaseDetalle>(await e.Admin.PutAsJsonAsync(
            url, new EdicionArticuloBase(IdMarca: otraMarca, IdsArticulosAQuitar: [queda.Id]), Json));
        Assert.Equal(HttpStatusCode.NoContent, (await e.Admin.DeleteAsync(url)).StatusCode);
        await ExigirErrorAsync(await e.Admin.GetAsync(url), HttpStatusCode.NotFound, "no_encontrado");

        // La combinación de una base dada de baja vuelve a estar libre.
        await CrearBaseAsync(e.Admin, null, otraMarca, null);
    }

    [Fact]
    public async Task OtroTenantNoVeNiTocaNiReferenciaLasFilas()
    {
        using var a = await _apoyo.PrepararAsync("nombres-tenant-a");
        using var b = await _apoyo.PrepararAsync("nombres-tenant-b");
        var producto = await CrearProductoAsync(a.Admin, "De A");
        var baseDeA = await CrearBaseAsync(a.Admin, producto, null, null);
        var url = $"/api/articulos-base/{baseDeA.Id}";

        Assert.Empty(await LeerAsync<List<ArticuloBaseListado>>(await b.Admin.GetAsync("/api/articulos-base")));
        Assert.Empty(await LeerAsync<List<ProductoListado>>(await b.Admin.GetAsync("/api/catalogos/productos")));
        await ExigirErrorAsync(await b.Admin.GetAsync(url), HttpStatusCode.NotFound, "no_encontrado");
        await ExigirErrorAsync(
            await b.Admin.PutAsJsonAsync(url, new EdicionArticuloBase(), Json), HttpStatusCode.NotFound, "no_encontrado");
        await ExigirErrorAsync(await b.Admin.DeleteAsync(url), HttpStatusCode.NotFound, "no_encontrado");
        await ExigirErrorAsync(
            await PostBaseAsync(b.Admin, producto, null, null), HttpStatusCode.BadRequest, "referencia_invalida");
        await ExigirErrorAsync(
            await PostArticuloAsync(b.Admin, Alta(b, "Ajeno", new CaracteristicasDeArticulo(IdProducto: producto))),
            HttpStatusCode.BadRequest, "referencia_invalida");
        await ExigirErrorAsync(
            await PostArticuloAsync(b.Admin, Alta(b, "Ajeno", new CaracteristicasDeArticulo(IdArticuloBase: baseDeA.Id))),
            HttpStatusCode.BadRequest, "referencia_invalida");
    }

    /// <summary>La carrera que el pre-chequeo no ve: otra transacción insertó la misma combinación y todavía no confirmó.
    /// El INSERT de la API espera el índice y cae con 23505. Las dos partes en NULL chocan igual
    /// (<c>NULLS NOT DISTINCT</c>).</summary>
    [Fact]
    public async Task UnaBaseRepetidaEnCarreraCaeEnElIndiceUnico()
    {
        using var e = await _apoyo.PrepararAsync("base-carrera");
        var marca = await CrearMarcaAsync(e.Admin, "En carrera");

        await using var conexion = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);
        await using var observador = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);
        await using var transaccion = await conexion.BeginTransactionAsync();
        await using (var insercion = new NpgsqlCommand(
            "INSERT INTO articulos_base (id_marca, id_tenant, created_at, updated_at) VALUES ($1, $2, now(), now())",
            conexion, transaccion))
        {
            insercion.Parameters.AddWithValue(marca);
            insercion.Parameters.AddWithValue(e.IdTenant);
            await insercion.ExecuteNonQueryAsync();
        }

        var alta = PostBaseAsync(e.Admin, null, marca, null);
        Assert.True(await EsperarBloqueadoPorAsync(observador, conexion.ProcessID), "El alta nunca llegó al índice.");
        await transaccion.CommitAsync();

        await ExigirErrorAsync(await alta, HttpStatusCode.Conflict, "articulo_base_duplicado");

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        Assert.Equal(1, await db.ArticulosBase.CountAsync(x => x.IdTenant == e.IdTenant));
    }

    [Theory]
    [InlineData("productos", "productos", "")]
    [InlineData("variantes", "variantes", "")]
    [InlineData("presentaciones", "presentaciones", "")]
    [InlineData("unidades-medida", "unidades_medida", "abreviatura")]
    public async Task UnNombreRepetidoEnCarreraCaeEnElIndiceDelCatalogo(string recurso, string tabla, string extra)
    {
        using var e = await _apoyo.PrepararAsync($"carrera-{recurso}");

        await using var conexion = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);
        await using var observador = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenant);
        await using var transaccion = await conexion.BeginTransactionAsync();
        var columnas = extra.Length == 0 ? string.Empty : $", {extra}";
        var valores = extra.Length == 0 ? string.Empty : ", 'x'";
        await using (var insercion = new NpgsqlCommand(
            $"INSERT INTO {tabla} (nombre, id_tenant, created_at, updated_at{columnas}) " +
            $"VALUES ('Repetido', $1, now(), now(){valores})", conexion, transaccion))
        {
            insercion.Parameters.AddWithValue(e.IdTenant);
            await insercion.ExecuteNonQueryAsync();
        }

        var alta = e.Admin.PostAsJsonAsync(
            $"/api/catalogos/{recurso}", new { nombre = "Repetido", idEmpresa = (int?)null, abreviatura = "x", activo = true });
        Assert.True(await EsperarBloqueadoPorAsync(observador, conexion.ProcessID), "El alta nunca llegó al índice.");
        await transaccion.CommitAsync();

        await ExigirErrorAsync(await alta, HttpStatusCode.Conflict, "nombre_duplicado");
    }
}
