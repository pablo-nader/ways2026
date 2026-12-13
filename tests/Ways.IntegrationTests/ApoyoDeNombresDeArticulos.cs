using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Npgsql;
using Ways.Application.Articulos;
using Ways.Application.ArticulosBase;
using Ways.Application.Catalogos;
using Ways.Domain.Articulos;

namespace Ways.IntegrationTests;

/// <summary>Pedidos y lecturas compartidos por las pruebas de artículos base y nombre automático.</summary>
internal static class ApoyoDeNombresDeArticulos
{
    public static readonly JsonSerializerOptions Json = ApoyoDeFamilias.OpcionesJson;

    public static async Task<T> LeerAsync<T>(HttpResponseMessage respuesta, HttpStatusCode esperado = HttpStatusCode.OK)
    {
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == esperado, $"Se esperaba {esperado} y llegó {respuesta.StatusCode}: {cuerpo}");

        return JsonSerializer.Deserialize<T>(cuerpo, Json)!;
    }

    public static async Task ExigirErrorAsync(HttpResponseMessage respuesta, HttpStatusCode estado, string codigo)
    {
        var cuerpo = await LeerAsync<JsonElement>(respuesta, estado);
        Assert.Equal(codigo, cuerpo.GetProperty("codigo").GetString());
    }

    public static async Task<int> CrearProductoAsync(HttpClient c, string nombre) =>
        (await LeerAsync<ProductoListado>(
            await c.PostAsJsonAsync("/api/catalogos/productos", new ProductoAlta(nombre, null)), HttpStatusCode.Created)).Id;

    public static async Task<int> CrearMarcaAsync(HttpClient c, string nombre) =>
        (await LeerAsync<MarcaListado>(
            await c.PostAsJsonAsync("/api/catalogos/marcas", new MarcaAlta(nombre, null)), HttpStatusCode.Created)).Id;

    public static async Task<int> CrearVarianteAsync(HttpClient c, string nombre) =>
        (await LeerAsync<VarianteListado>(
            await c.PostAsJsonAsync("/api/catalogos/variantes", new VarianteAlta(nombre, null)), HttpStatusCode.Created)).Id;

    public static async Task<int> CrearPresentacionAsync(HttpClient c, string nombre, string? abreviatura) =>
        (await LeerAsync<PresentacionListado>(
            await c.PostAsJsonAsync("/api/catalogos/presentaciones", new PresentacionAlta(nombre, null, abreviatura)),
            HttpStatusCode.Created)).Id;

    public static async Task<int> CrearUnidadAsync(HttpClient c, string nombre, string abreviatura) =>
        (await LeerAsync<UnidadMedidaListado>(
            await c.PostAsJsonAsync("/api/catalogos/unidades-medida", new UnidadMedidaAlta(nombre, null, abreviatura)),
            HttpStatusCode.Created)).Id;

    public static Task<HttpResponseMessage> PostBaseAsync(HttpClient c, int? idProducto, int? idMarca, int? idVariante) =>
        c.PostAsJsonAsync("/api/articulos-base", new AltaArticuloBase(idProducto, idMarca, idVariante), Json);

    public static async Task<ArticuloBaseDetalle> CrearBaseAsync(
        HttpClient c, int? idProducto, int? idMarca, int? idVariante) =>
        await LeerAsync<ArticuloBaseDetalle>(
            await PostBaseAsync(c, idProducto, idMarca, idVariante), HttpStatusCode.Created);

    public static AltaArticulo Alta(
        ApoyoDeFamilias.Entorno e, string? nombre, CaracteristicasDeArticulo? caracteristicas = null, int? idMarca = null,
        int? idFamilia = null, string? familiaNueva = null) => new(
        CodigoInterno: null, Nombre: nombre, Descripcion: null, IdArea: e.Areas[0], IdCategoria: null, IdMarca: idMarca,
        IdGrupo: null, IdProveedorHabitual: null, IdAlicuotaIva: e.Alicuotas[0], UnidadVenta: UnidadVenta.Unidad,
        UnidadesPorBulto: null, EsProducto: true, CostoLista: null, DescuentoProveedor: null, IdFamilia: idFamilia,
        NombreFamiliaNueva: familiaNueva, Caracteristicas: caracteristicas);

    public static Task<HttpResponseMessage> PostArticuloAsync(HttpClient c, AltaArticulo alta) =>
        c.PostAsJsonAsync("/api/articulos", alta, Json);

    public static async Task<ArticuloListado> CrearArticuloAsync(HttpClient c, AltaArticulo alta) =>
        await LeerAsync<ArticuloListado>(await PostArticuloAsync(c, alta), HttpStatusCode.Created);

    /// <summary>El PUT que reenvía lo guardado, con el nombre y las características que se indiquen.</summary>
    public static EdicionArticulo Edicion(
        ArticuloListado actual, string? nombre, CaracteristicasDeArticulo? caracteristicas = null, int? idMarca = null) => new(
        Nombre: nombre, Descripcion: actual.Descripcion, IdArea: actual.IdArea, IdCategoria: actual.IdCategoria,
        IdMarca: idMarca, IdGrupo: actual.IdGrupo, IdProveedorHabitual: actual.IdProveedorHabitual,
        IdAlicuotaIva: actual.IdAlicuotaIva, UnidadVenta: actual.UnidadVenta, UnidadesPorBulto: actual.UnidadesPorBulto,
        EsProducto: actual.EsProducto, CostoLista: actual.CostoLista, DescuentoProveedor: actual.DescuentoProveedor,
        DisponibleParaTodas: true, IdsEmpresas: null, Activo: true, ControlaLote: false, Caracteristicas: caracteristicas);

    public static Task<HttpResponseMessage> PutArticuloAsync(HttpClient c, int id, EdicionArticulo edicion) =>
        c.PutAsJsonAsync($"/api/articulos/{id}", edicion, Json);

    public static async Task<ArticuloListado> ArticuloAsync(HttpClient c, int id) =>
        await LeerAsync<ArticuloListado>(await c.GetAsync($"/api/articulos/{id}"));

    /// <summary>Exige que entre <paramref name="concedidos"/> esté, una sola vez y en modo compartido, el lock de
    /// nombres del tenant —el que toda alta y edición de artículos toma primero— y devuelve los demás.</summary>
    public static List<ApoyoDeFamilias.Candado> SinElLockDeNombres(List<ApoyoDeFamilias.Candado> concedidos, int idTenant)
    {
        var clave = LockDeNombresDeArticulos.ClaveDe(idTenant);
        var deNombres = Assert.Single(concedidos, c => (c.ClassId, c.ObjId) == (clave >> 32, clave & 0xFFFFFFFFL));
        Assert.Equal("ShareLock", deNombres.Modo);

        return [.. concedidos.Where(c => c != deNombres)];
    }

    /// <summary>Espera a que alguien quede encolado en el lock de nombres del tenant.</summary>
    public static async Task<bool> EsperarPedidoDelLockDeNombresAsync(NpgsqlConnection conexion, int idTenant)
    {
        var clave = LockDeNombresDeArticulos.ClaveDe(idTenant);
        var limite = DateTime.UtcNow.AddSeconds(30);

        while (DateTime.UtcNow < limite)
        {
            await using var comando = new NpgsqlCommand(
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1 " +
                "AND classid::bigint = $1 AND objid::bigint = $2", conexion);
            comando.Parameters.AddWithValue(clave >> 32);
            comando.Parameters.AddWithValue(clave & 0xFFFFFFFFL);

            if ((long)(await comando.ExecuteScalarAsync())! > 0)
            {
                return true;
            }

            await Task.Delay(25);
        }

        return false;
    }

    /// <summary>Espera a que otra conexión quede bloqueada detrás de <paramref name="pid"/>.</summary>
    public static async Task<bool> EsperarBloqueadoPorAsync(NpgsqlConnection conexion, int pid)
    {
        var limite = DateTime.UtcNow.AddSeconds(30);

        while (DateTime.UtcNow < limite)
        {
            await using var comando = new NpgsqlCommand(
                "SELECT count(*) FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", conexion);
            comando.Parameters.AddWithValue(pid);

            if ((long)(await comando.ExecuteScalarAsync())! > 0)
            {
                return true;
            }

            await Task.Delay(25);
        }

        return false;
    }
}
