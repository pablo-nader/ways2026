using System.ComponentModel;
using Microsoft.AspNetCore.Authorization;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Ways.Api.Seguridad;
using Ways.Application.Articulos;
using Ways.Application.ArticulosBase;
using Ways.Application.Catalogos;
using Ways.Application.Composicion;
using Ways.Application.Precios;
using Ways.Domain.Common;
using static Ways.Api.ConectorMcp.TextosDeConsulta;

namespace Ways.Api.ConectorMcp;

/// <summary>Lecturas de artículos del conector MCP. Reusan los servicios de la web, que son los que ocultan los costos a
/// quien no los puede ver.</summary>
[McpServerToolType]
public sealed class HerramientasDeArticulos
{
    public const int TopeDeArticulos = 50;
    public const int TopeDeFilasDeDetalle = 50;

    private const string VistaCatalogo = "catalogo";
    private const string VistaGrilla = "grilla";

    private const string Ficha = "ficha";
    private const string CodigosDeBarra = "codigos_de_barra";
    private const string CodigosDeProveedor = "codigos_de_proveedor";
    private const string Composicion = "composicion";
    private const string Precios = "precios";
    private const string Historial = "historial_de_precios";
    private const string Sugerencia = "sugerencia_de_precio";

    private static readonly (string, string)[] Secciones =
    [
        (Ficha, Politicas.OperacionDePos),
        (CodigosDeBarra, Politicas.OperacionDePos),
        (CodigosDeProveedor, Politicas.OperacionDePos),
        (Composicion, Politicas.OperacionDePos),
        (Precios, Politicas.OperacionDePos),
        (Historial, Politicas.OperacionDePos),
        (Sugerencia, Politicas.LecturaDeCostos)
    ];

    [McpServerTool(
        Name = "listar_articulos", Title = "Listar artículos",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "Lista artículos del catálogo, de a páginas de 50 artículos, e informa el total y si hay más páginas. Con vista=catalogo " +
        "(por defecto) busca por texto y por área, categoría o marca y muestra la clasificación de cada uno. Con " +
        "vista=grilla muestra el precio de la lista por defecto, el stock, el proveedor y la familia, y filtra por código, " +
        "nombre, precio, proveedor, familia, stock u oferta vigente. El costo solo se muestra a Supervisor y Admin. Cada " +
        "vista rechaza los filtros de la otra. Todos los roles.")]
    public static Task<CallToolResult> ListarArticulosAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeArticulos articulos,
        ServicioDeGrillaDeArticulos grilla,
        LectorDeNombresDelConector nombres,
        ILogger<HerramientasDeArticulos> log,
        [Description("catalogo (por defecto) o grilla.")] string? vista = null,
        [Description("Solo vista catalogo: texto en el nombre o los códigos.")] string? busqueda = null,
        [Description("Solo vista catalogo: id del área.")] int? idArea = null,
        [Description("Solo vista catalogo: id de la categoría.")] int? idCategoria = null,
        [Description("Solo vista catalogo: id de la marca.")] int? idMarca = null,
        [Description("Solo vista catalogo: deja solo los artículos disponibles a la venta.")] bool? soloVendibles = null,
        [Description("Solo vista grilla: id del proveedor.")] int? idProveedor = null,
        [Description("Solo vista grilla: código del artículo.")] string? codigo = null,
        [Description("Solo vista grilla: texto del nombre.")] string? nombre = null,
        [Description("Solo vista grilla: precio mínimo.")] decimal? precioDesde = null,
        [Description("Solo vista grilla: precio máximo.")] decimal? precioHasta = null,
        [Description("Solo vista grilla: solo los artículos sin proveedor.")] bool? sinProveedor = null,
        [Description("Solo vista grilla: true solo activos, false solo inactivos.")] bool? activo = null,
        [Description("Solo vista grilla: id de la familia.")] int? idFamilia = null,
        [Description("Solo vista grilla: solo los artículos sin familia.")] bool? sinFamilia = null,
        [Description("Solo vista grilla: con, sin o negativo.")] string? stock = null,
        [Description("Solo vista grilla: solo con oferta vigente; exige idPuntoVenta e idListaPrecio.")] bool? conOfertaVigente = null,
        [Description("Solo vista grilla: punto de venta de la oferta vigente.")] int? idPuntoVenta = null,
        [Description("Solo vista grilla: lista de precios de la oferta vigente.")] int? idListaPrecio = null,
        [Description("Solo vista grilla: columna de orden (codigo, nombre, costo, precio, proveedor, familia o stock).")] string? orden = null,
        [Description("Solo vista grilla: ascendente o descendente.")] string? direccion = null,
        [Description("Número de página, desde 1 y hasta 10000.")] int pagina = 1,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(autorizacion, http, Politicas.OperacionDePos, SinPermiso("los artículos"));

            var pedida = vista is null ? VistaCatalogo : Elegir(vista, "vista", [VistaCatalogo, VistaGrilla]);
            var deCatalogo = new (string, object?)[]
            {
                ("busqueda", busqueda), ("idArea", idArea), ("idCategoria", idCategoria), ("idMarca", idMarca),
                ("soloVendibles", soloVendibles)
            };
            var deGrilla = new (string, object?)[]
            {
                ("idProveedor", idProveedor), ("codigo", codigo), ("nombre", nombre), ("precioDesde", precioDesde), ("precioHasta", precioHasta),
                ("sinProveedor", sinProveedor), ("activo", activo), ("idFamilia", idFamilia), ("sinFamilia", sinFamilia),
                ("stock", stock), ("conOfertaVigente", conOfertaVigente), ("idPuntoVenta", idPuntoVenta),
                ("idListaPrecio", idListaPrecio), ("orden", orden), ("direccion", direccion)
            };
            Rechazar($"vista={pedida}", pedida == VistaCatalogo ? deGrilla : deCatalogo);
            pagina = Pagina(pagina);
            var lineas = new List<string>();
            if (pedida == VistaCatalogo)
            {
                var resultado = await articulos.ListarAsync(
                    busqueda: busqueda, pagina: pagina, tamanio: TopeDeArticulos, idArea: idArea, idCategoria: idCategoria,
                    idMarca: idMarca, soloVendibles: soloVendibles ?? false, ct: ct);
                var areas = await nombres.AreasAsync(ct);
                var categorias = await nombres.CategoriasAsync(ct);
                var marcas = await nombres.MarcasAsync(ct);
                var conCosto = resultado.Items.Any(a => a.CostoNominal is not null);

                lineas.Add($"Artículos: {resultado.Total} en total, página {pagina}.");
                TablaPaginada(
                    lineas, "Artículos",
                    ["id", "código", "nombre", "área", "categoría", "marca", "activo", .. conCosto ? ["costo nominal"] : Array.Empty<string>()],
                    resultado.Items.Select(a => (string[])
                    [
                        $"{a.Id}", a.CodigoInterno, a.Nombre, Nombre(areas, a.IdArea, "(sin área)"),
                        Nombre(categorias, a.IdCategoria, "(sin categoría)"), Nombre(marcas, a.IdMarca, "(sin marca)"),
                        SiNo(a.Activo), .. conCosto ? [Dinero(a.CostoNominal)] : Array.Empty<string>()
                    ]).ToList(),
                    TopeDeArticulos, resultado.Total, pagina);
            }
            else
            {
                var resultado = await grilla.ListarAsync(
                    codigo, nombre, precioDesde, precioHasta, idProveedor, sinProveedor ?? false, activo, pagina, TopeDeArticulos,
                    ct, orden, direccion, conOfertaVigente ?? false, idPuntoVenta, idListaPrecio, idFamilia, sinFamilia ?? false,
                    stock);
                var conCosto = resultado.Items.Any(a => a.CostoNominal is not null);

                lineas.Add($"Artículos: {resultado.Total} en total, página {pagina}. Lista de precios: {resultado.NombreListaPrecio ?? "(sin lista por defecto)"}.");
                TablaPaginada(
                    lineas, "Artículos",
                    ["id", "código", "nombre", "precio", "stock", "proveedor", "familia", "activo", .. conCosto ? ["costo nominal"] : Array.Empty<string>()],
                    resultado.Items.Select(a => (string[])
                    [
                        $"{a.Id}", a.CodigoInterno, a.Nombre, Dinero(a.Precio),
                        a.EsCompuesto ? $"compuesto, alcanza para {Cantidad(a.AlcanzaPara)}" : Cantidad(a.Stock),
                        a.Proveedor ?? "(sin proveedor)", a.Familia ?? "(sin familia)", SiNo(a.Activo),
                        .. conCosto ? [Dinero(a.CostoNominal)] : Array.Empty<string>()
                    ]).ToList(),
                    TopeDeArticulos, resultado.Total, pagina);
            }

            return string.Join(Environment.NewLine, lineas);
        }, log);

    [McpServerTool(
        Name = "detalle_de_articulo", Title = "Detalle de artículo",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "Los datos cargados de un artículo, por secciones: ficha (por defecto), codigos_de_barra, codigos_de_proveedor, " +
        "composicion (la receta), precios (vigentes por lista, o de una sola con idListaPrecio), historial_de_precios " +
        "(exige idListaPrecio) y sugerencia_de_precio. La sugerencia es solo para Supervisor y Admin, y los costos solo se " +
        "muestran a esos roles. Cada tabla muestra hasta 50 filas y avisa si recorta. Todos los roles.")]
    public static Task<CallToolResult> DetalleDeArticuloAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeArticulos articulos,
        ServicioDePrecios precios,
        ServicioDeComposicion composiciones,
        ServicioDeCatalogosFiscales fiscales,
        ServicioDeProductos productos,
        ServicioDeVariantes variantes,
        ServicioDePresentaciones presentaciones,
        ServicioDeUnidadesDeMedida unidades,
        ServicioDeArticulosBase articulosBase,
        LectorDeNombresDelConector nombres,
        ILogger<HerramientasDeArticulos> log,
        [Description("Id del artículo (el de listar_articulos o articulo_info).")] int idArticulo,
        [Description("Secciones a mostrar. Si se omite, solo ficha.")] string[]? secciones = null,
        [Description("Id de la lista de precios, para precios o historial_de_precios.")] int? idListaPrecio = null,
        [Description("Id del punto de venta, para que la composición informe cuántos se pueden armar.")] int? idPuntoVenta = null,
        [Description("Id de la empresa cuyo redondeo usa la sugerencia de precio.")] int? idEmpresa = null,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(autorizacion, http, Politicas.OperacionDePos, SinPermiso("los artículos"));
            var pedidas = await ExigirSeccionesAsync(autorizacion, http, secciones, Ficha, Secciones);
            if (pedidas.Contains(Historial) && idListaPrecio is null)
            {
                throw new ErrorDeHerramienta("historial_de_precios exige idListaPrecio.");
            }

            var articulo = await articulos.ObtenerAsync(idArticulo, ct);
            var lineas = new List<string> { $"Artículo: {articulo.Nombre} (id {articulo.Id}, código {articulo.CodigoInterno})" };

            foreach (var seccion in pedidas)
            {
                switch (seccion)
                {
                    case Ficha:
                        await AgregarFichaAsync(lineas, articulo, nombres, fiscales, ct);

                        // El nombre de la base sale de un endpoint solo de Admin; los demás roles ven su id.
                        var baseVisible = articulo.IdArticuloBase is { } idBase &&
                            await PermisoDelConector.CumpleAsync(autorizacion, http, Politicas.GestionDeCatalogo)
                                ? (await articulosBase.ListarAsync(ct)).FirstOrDefault(b => b.Id == idBase)?.Nombre
                                : null;
                        var presentacion = articulo.IdPresentacion is { } idPresentacion
                            ? (await presentaciones.ListarAsync(true, ct)).FirstOrDefault(x => x.Id == idPresentacion)?.Nombre
                            : null;
                        var unidad = articulo.IdUnidadMedida is { } idUnidad
                            ? (await unidades.ListarAsync(true, ct)).FirstOrDefault(x => x.Id == idUnidad)?.Abreviatura
                            : null;
                        lineas.Add(
                            $"Artículo base: {baseVisible ?? (articulo.IdArticuloBase is { } soloId ? $"id {soloId}" : "(sin base)")} | " +
                            $"producto {(articulo.IdProducto is { } idProducto ? (await productos.ListarAsync(true, ct)).FirstOrDefault(x => x.Id == idProducto)?.Nombre ?? "(sin producto)" : "(sin producto)")} | " +
                            $"variante {(articulo.IdVariante is { } idVariante ? (await variantes.ListarAsync(true, ct)).FirstOrDefault(x => x.Id == idVariante)?.Nombre ?? "(sin variante)" : "(sin variante)")} | " +
                            $"presentación {presentacion ?? "(sin presentación)"} | " +
                            $"tamaño {Cantidad(articulo.Tamano)} {unidad ?? "(sin unidad de medida)"}");
                        lineas.Add(
                            $"Nombre propio: {SiNo(articulo.NombrePersonalizado)} | tecla de atajo: {articulo.TeclaAtajo?.ToString() ?? "-"} | tiene imagen: {SiNo(articulo.TieneImagen)}");

                        if (await PermisoDelConector.CumpleAsync(autorizacion, http, Politicas.LecturaDeCostos))
                        {
                            AgregarCostos(lineas, articulo);
                        }

                        break;

                    case CodigosDeBarra:
                        var barras = await articulos.ListarCodigosBarraAsync(idArticulo, ct);
                        Tabla(
                            lineas, "Códigos de barra", ["código", "activo"],
                            barras.Select(c => new[] { c.Codigo, SiNo(c.Activo) }).ToList(), TopeDeFilasDeDetalle);
                        break;

                    case CodigosDeProveedor:
                        var codigos = await articulos.ListarCodigosProveedorAsync(idArticulo, ct);
                        var filas = new List<string[]>();
                        foreach (var codigo in codigos.Take(TopeDeFilasDeDetalle))
                        {
                            filas.Add([await nombres.ProveedorAsync(codigo.IdProveedor, ct), codigo.Codigo]);
                        }

                        Tabla(lineas, "Códigos de proveedor", ["proveedor", "código"], filas, TopeDeFilasDeDetalle, codigos.Count);
                        break;

                    case Composicion:
                        AgregarComposicion(lineas, await composiciones.ObtenerAsync(idArticulo, idPuntoVenta, ct));
                        break;

                    case Precios:
                        var listas = await nombres.ListasAsync(ct);
                        IReadOnlyList<PrecioVigente> vigentes = idListaPrecio is { } lista
                            ? [await precios.PrecioVigenteAsync(idArticulo, lista, null, ct)]
                            : await precios.PreciosVigentesAsync(idArticulo, null, ct);
                        Tabla(
                            lineas, "Precios vigentes", ["lista", "id de lista", "precio"],
                            vigentes.Select(p => new[]
                            {
                                Nombre(listas, p.IdListaPrecio, "(sin lista)"), $"{p.IdListaPrecio}", Dinero(p.Precio)
                            }).OrderBy(f => f[0], StringComparer.OrdinalIgnoreCase).ToList(),
                            TopeDeFilasDeDetalle);
                        break;

                    case Historial:
                        var historial = await precios.HistorialDePrecioAsync(idArticulo, idListaPrecio!.Value, ct);
                        Tabla(
                            lineas, $"Historial de precios de la lista {Nombre(await nombres.ListasAsync(ct), idListaPrecio, "(sin lista)")} (horas UTC, el más nuevo primero)",
                            ["vigente desde", "vigente hasta", "precio"],
                            historial.Select(h => new[]
                            {
                                Momento(h.VigenteDesde.ToUniversalTime()),
                                h.VigenteHasta is { } hasta ? Momento(hasta.ToUniversalTime()) : "-",
                                Dinero(h.Precio)
                            }).ToList(),
                            TopeDeFilasDeDetalle);
                        break;

                    case Sugerencia:
                        var s = await articulos.SugerirPrecioAsync(idArticulo, idEmpresa, ct);
                        lineas.Add(string.Empty);
                        lineas.Add(
                            s.PrecioSugerido is null
                                ? "Sugerencia de precio: no hay (falta el costo o el margen)."
                                : $"Sugerencia de precio: {Dinero(s.PrecioSugerido)} (exacto {Dinero(s.PrecioExacto)}), margen " +
                                  $"{Cantidad(s.Margen)}% del {s.OrigenMargen}, redondeo a {Dinero(s.MultiploDeRedondeo)}.");
                        break;
                }
            }

            return string.Join(Environment.NewLine, lineas);
        }, log);

    private static async Task AgregarFichaAsync(
        List<string> lineas, ArticuloListado a, LectorDeNombresDelConector nombres, ServicioDeCatalogosFiscales fiscales,
        CancellationToken ct)
    {
        var alicuota = (await fiscales.ListarAlicuotasIvaAsync(ct)).FirstOrDefault(x => x.Id == a.IdAlicuotaIva);

        lineas.Add(string.Empty);
        lineas.Add($"Estado: {(a.Activo ? "activo" : "inactivo")} | {(a.EsProducto ? "producto" : "servicio")} | unidad de venta: {a.UnidadVenta}");
        lineas.Add($"Descripción: {Texto(a.Descripcion)}");
        lineas.Add(
            $"Clasificación: área {Nombre(await nombres.AreasAsync(ct), a.IdArea, "(sin área)")} | " +
            $"grupo {Nombre(await nombres.GruposAsync(ct), a.IdGrupo, "(sin grupo)")} | " +
            $"categoría {Nombre(await nombres.CategoriasAsync(ct), a.IdCategoria, "(sin categoría)")} | " +
            $"marca {Nombre(await nombres.MarcasAsync(ct), a.IdMarca, "(sin marca)")} | " +
            $"familia {Nombre(await nombres.FamiliasAsync(ct), a.IdFamilia, "(sin familia)")} | " +
            $"proveedor habitual {await nombres.ProveedorAsync(a.IdProveedorHabitual, ct)}");
        lineas.Add($"Alícuota de IVA: {alicuota?.Nombre ?? "(no activa)"} | unidades por bulto: {Cantidad(a.UnidadesPorBulto)}");
        lineas.Add(
            $"Controla lote: {SiNo(a.ControlaLote)} | acumula en venta: {SiNo(a.AcumulaEnVenta)} | " +
            $"disponible a la venta: {SiNo(a.DisponibleVenta)} | disponible online: {SiNo(a.DisponibleOnline)} | " +
            $"disponible para todas las empresas: {SiNo(a.DisponibleParaTodas)}" +
            (a.DisponibleParaTodas ? string.Empty : $" (ids de empresa: {string.Join(", ", a.IdsEmpresas)})"));
    }

    private static void AgregarCostos(List<string> lineas, ArticuloListado a) =>
        lineas.Add(
            $"Costo de lista: {Dinero(a.CostoLista)} por {a.CostoListaPor} " +
            $"(IVA incluido: {SiNo(a.CostoListaIncluyeIva ?? false)}) | descuento del proveedor: {Cantidad(a.DescuentoProveedor)}% | " +
            $"costo nominal: {Dinero(a.CostoNominal)} | impuesto interno: {Dinero(a.ImpuestoInterno)}");

    private static void AgregarComposicion(List<string> lineas, ComposicionDeArticulo c)
    {
        if (!c.EsCompuesto)
        {
            lineas.Add(string.Empty);
            lineas.Add("Composición: no es un artículo compuesto.");
            return;
        }

        var conCostos = c.CostoTotal is not null || c.Componentes.Any(x => x.Costo is not null) ||
            c.Conceptos.Any(x => x.Costo is not null);

        Tabla(
            lineas, "Componentes", ["id", "artículo", "cantidad", .. conCostos ? ["costo unitario", "costo"] : Array.Empty<string>()],
            c.Componentes.Select(x => (string[])
            [
                $"{x.IdArticulo}", x.Nombre, Cantidad(x.Cantidad),
                .. conCostos ? [Dinero(x.CostoUnitario), Dinero(x.Costo)] : Array.Empty<string>()
            ]).ToList(),
            TopeDeFilasDeDetalle);

        if (c.Conceptos.Count > 0)
        {
            Tabla(
                lineas, "Conceptos", ["concepto", "cantidad", .. conCostos ? ["costo unitario", "costo"] : Array.Empty<string>()],
                c.Conceptos.Select(x => (string[])
                [
                    x.Nombre, Cantidad(x.Cantidad), .. conCostos ? [Dinero(x.CostoUnitario), Dinero(x.Costo)] : Array.Empty<string>()
                ]).ToList(),
                TopeDeFilasDeDetalle);
        }

        if (conCostos)
        {
            lineas.Add($"Costo total: {Dinero(c.CostoTotal)}");
        }

        if (c.AlcanzaPara is { } alcanza)
        {
            lineas.Add($"Alcanza para: {alcanza}");
        }
    }
}
