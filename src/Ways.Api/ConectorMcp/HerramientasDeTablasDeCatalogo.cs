using System.ComponentModel;
using Microsoft.AspNetCore.Authorization;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Ways.Api.Seguridad;
using Ways.Application.Articulos;
using Ways.Application.ArticulosBase;
using Ways.Application.Catalogos;
using Ways.Application.Clientes;
using Ways.Application.Combos;
using Ways.Application.Familias;
using Ways.Application.Ofertas;
using Ways.Domain.Common;
using Ways.Domain.Precios;
using static Ways.Api.ConectorMcp.TextosDeConsulta;

namespace Ways.Api.ConectorMcp;

/// <summary>Lecturas de catálogos, ofertas, combos y familias del conector MCP.</summary>
[McpServerToolType]
public sealed class HerramientasDeTablasDeCatalogo
{
    public const int TopeDeElementos = 200;
    public const int TopeDeOfertas = 100;
    public const int TopeDeFamilias = 100;

    private const string ListasAsignables = "listas_de_precio_asignables";
    private const string CondicionesFiscales = "condiciones_fiscales";
    private const string AlicuotasDeIva = "alicuotas_de_iva";
    private const string TiposDeComprobante = "tipos_de_comprobante";
    private const string ArticulosBase = "articulos_base";

    internal static readonly string[] TiposDeCatalogo =
    [
        "areas", "categorias", "marcas", "grupos", "productos", "variantes", "presentaciones", "unidades_de_medida",
        "medios_de_pago", "listas_de_precio", ListasAsignables, CondicionesFiscales, AlicuotasDeIva, TiposDeComprobante,
        ArticulosBase
    ];

    [McpServerTool(
        Name = "catalogos", Title = "Catálogos",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "Las tablas de catálogo, elegidas con tipo: areas, categorias, marcas, grupos, productos, variantes, " +
        "presentaciones, unidades_de_medida, medios_de_pago, listas_de_precio, listas_de_precio_asignables, " +
        "condiciones_fiscales, alicuotas_de_iva, tipos_de_comprobante y articulos_base (solo Admin). Con id muestra un solo " +
        "elemento. El margen de los grupos solo lo ven Supervisor y Admin; la cuenta, la comisión y las retenciones de los " +
        "medios de pago, solo Admin. Muestra hasta 200 elementos y avisa si recorta. Todos los roles.")]
    public static Task<CallToolResult> CatalogosAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeAreas areas,
        ServicioDeCategorias categorias,
        ServicioDeMarcas marcas,
        ServicioDeGrupos grupos,
        ServicioDeProductos productos,
        ServicioDeVariantes variantes,
        ServicioDePresentaciones presentaciones,
        ServicioDeUnidadesDeMedida unidades,
        ServicioDeMediosPago medios,
        ServicioDeListasPrecio listas,
        ServicioDeClientes clientes,
        ServicioDeCatalogosFiscales fiscales,
        ServicioDeArticulosBase articulosBase,
        ILogger<HerramientasDeTablasDeCatalogo> log,
        [Description("Qué catálogo leer.")] string tipo,
        [Description("Id de un solo elemento. No aplica a los catálogos fiscales ni a las listas asignables.")] int? id = null,
        [Description("Incluye los inactivos al listar. No aplica a los fiscales, las listas asignables ni los artículos base.")] bool? incluirInactivos = null,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(autorizacion, http, Politicas.OperacionDePos, SinPermiso("los catálogos"));
            var pedido = Elegir(tipo, "tipo", TiposDeCatalogo);
            if (pedido == ArticulosBase)
            {
                await PermisoDelConector.ExigirAsync(autorizacion, http, Politicas.GestionDeCatalogo, SinPermiso(ArticulosBase));
            }

            var sinInactivos = pedido is ListasAsignables or CondicionesFiscales or AlicuotasDeIva or TiposDeComprobante;
            Rechazar(
                $"tipo={pedido}", ("id", sinInactivos ? id : null),
                ("incluirInactivos", sinInactivos || pedido == ArticulosBase || id is not null ? incluirInactivos : null));

            var lineas = new List<string>();

            async Task<IReadOnlyList<T>> LeerAsync<TEntidad, T, TAlta>(ServicioDeCatalogo<TEntidad, T, TAlta> servicio)
                where TEntidad : Ways.Domain.Catalogos.CatalogoSimple
                where T : ListadoDeCatalogo
                where TAlta : AltaDeCatalogo =>
                id is { } uno ? [await servicio.ObtenerAsync(uno, ct)] : await servicio.ListarAsync(incluirInactivos ?? false, ct);

            void Simple<T>(IReadOnlyList<T> filas, string[] extra, Func<T, string[]> valores)
                where T : ListadoDeCatalogo =>
                Tabla(
                    lineas, pedido, ["id", "nombre", "activo", "alcance", .. extra],
                    filas.Select(f => (string[])
                    [
                        $"{f.Id}", f.Nombre, SiNo(f.Activo), Alcance(f.IdEmpresa),
                        .. valores(f)
                    ]).ToList(),
                    TopeDeElementos);

            switch (pedido)
            {
                case "areas":
                    Simple(await LeerAsync(areas), ["orden"], a => [$"{a.Orden}"]);
                    break;
                case "categorias":
                    var categoriasPorId = (await categorias.ListarAsync(true, ct)).ToDictionary(c => c.Id, c => c.Nombre);
                    Simple(await LeerAsync(categorias), ["orden", "categoría padre"],
                        c => [$"{c.Orden}", Nombre(categoriasPorId, c.IdCategoriaPadre, "-")]);
                    break;
                case "marcas":
                    Simple(await LeerAsync(marcas), [], _ => []);
                    break;
                case "grupos":
                    var verMargen = await PermisoDelConector.CumpleAsync(autorizacion, http, Politicas.LecturaDeCostos);
                    Simple(await LeerAsync(grupos), verMargen ? ["margen %"] : [],
                        g => verMargen ? [Cantidad(g.Margen)] : []);
                    break;
                case "productos":
                    Simple(await LeerAsync(productos), [], _ => []);
                    break;
                case "variantes":
                    Simple(await LeerAsync(variantes), [], _ => []);
                    break;
                case "presentaciones":
                    Simple(await LeerAsync(presentaciones), ["abreviatura"], p => [Texto(p.Abreviatura)]);
                    break;
                case "unidades_de_medida":
                    Simple(await LeerAsync(unidades), ["abreviatura"], u => [u.Abreviatura]);
                    break;
                case "medios_de_pago":
                    var filasDeMedios = await LeerAsync(medios);
                    var conTesoreria = await PermisoDelConector.CumpleAsync(autorizacion, http, Politicas.GestionDeCatalogo);
                    Simple(
                        filasDeMedios,
                        ["orden", "comportamiento", "admite vuelto", "requiere referencia", "recargo %", "facturación %",
                            .. conTesoreria
                                ? ["cuenta de tesorería", "comisión %", "ret. IIBB %", "ret. IVA %", "ret. ganancias %"]
                                : Array.Empty<string>()],
                        m =>
                        [
                            $"{m.Orden}", $"{m.Comportamiento}", SiNo(m.AdmiteVuelto), SiNo(m.RequiereReferencia),
                            Cantidad(m.RecargoPorcentaje), Cantidad(m.PorcentajeFacturacion),
                            .. conTesoreria
                                ? [Texto(m.NombreCuentaTesoreria), Cantidad(m.ComisionPorcentaje),
                                    Cantidad(m.RetencionIibbPorcentaje), Cantidad(m.RetencionIvaPorcentaje),
                                    Cantidad(m.RetencionGananciasPorcentaje)]
                                : Array.Empty<string>()
                        ]);
                    break;
                case "listas_de_precio":
                    var listasPorId = (await listas.ListarAsync(true, ct)).ToDictionary(l => l.Id, l => l.Nombre);
                    Simple(await LeerAsync(listas), ["por defecto", "modo", "lista base", "porcentaje"],
                        l => [SiNo(l.EsDefault), $"{l.Modo}", Nombre(listasPorId, l.IdListaBase, "-"), Cantidad(l.Porcentaje)]);
                    break;
                case ListasAsignables:
                    Tabla(
                        lineas, pedido, ["id", "nombre", "por defecto"],
                        (await clientes.ListasDePrecioAsignablesAsync(ct))
                            .Select(l => new[] { $"{l.Id}", l.Nombre, SiNo(l.EsDefault) }).ToList(),
                        TopeDeElementos);
                    break;
                case CondicionesFiscales:
                    Tabla(
                        lineas, pedido, ["id", "código", "nombre"],
                        (await fiscales.ListarCondicionesFiscalesAsync(ct))
                            .Select(c => new[] { $"{c.Id}", c.Codigo, c.Nombre }).ToList(),
                        TopeDeElementos);
                    break;
                case AlicuotasDeIva:
                    Tabla(
                        lineas, pedido, ["id", "nombre", "porcentaje"],
                        (await fiscales.ListarAlicuotasIvaAsync(ct))
                            .Select(a => new[] { $"{a.Id}", a.Nombre, Cantidad(a.Porcentaje) }).ToList(),
                        TopeDeElementos);
                    break;
                case TiposDeComprobante:
                    Tabla(
                        lineas, pedido, ["id", "código", "nombre", "clase", "letra", "discrimina IVA", "fiscal", "afecta stock"],
                        (await fiscales.ListarTiposComprobanteAsync(ct))
                            .Select(t => new[]
                            {
                                $"{t.Id}", t.Codigo, t.Nombre, $"{t.Clase}", t.Letra?.ToString() ?? "-", SiNo(t.DiscriminaIva),
                                SiNo(t.EsFiscal), SiNo(t.AfectaStock)
                            }).ToList(),
                        TopeDeElementos);
                    break;
                case ArticulosBase when id is { } idBase:
                    var detalle = await articulosBase.ObtenerAsync(idBase, ct);
                    lineas.Add(
                        $"Artículo base: {detalle.Nombre} (id {detalle.Id}) | producto {detalle.Producto ?? "(sin producto)"} | " +
                        $"marca {detalle.Marca ?? "(sin marca)"} | variante {detalle.Variante ?? "(sin variante)"}");
                    Tabla(
                        lineas, "Artículos de la base", ["id", "nombre", "nombre propio"],
                        detalle.Articulos.Select(a => new[] { $"{a.Id}", a.Nombre, SiNo(a.NombrePersonalizado) }).ToList(),
                        TopeDeElementos);
                    break;
                case ArticulosBase:
                    Tabla(
                        lineas, pedido, ["id", "nombre", "producto", "marca", "variante", "artículos"],
                        (await articulosBase.ListarAsync(ct)).Select(b => new[]
                        {
                            $"{b.Id}", b.Nombre, b.Producto ?? "(sin producto)", b.Marca ?? "(sin marca)",
                            b.Variante ?? "(sin variante)", $"{b.CantidadArticulos}"
                        }).ToList(),
                        TopeDeElementos);
                    break;
            }

            return string.Join(Environment.NewLine, lineas).Trim();
        }, log);

    [McpServerTool(
        Name = "ofertas_y_combos", Title = "Ofertas y combos",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "Las ofertas o los combos cargados, según tipo: ofertas o combos, con la empresa a la que se limitan. Con id muestra " +
        "uno (una oferta, con sus listas de precios); con idArticulo, las ofertas de ese artículo y de su familia. Muestra " +
        "hasta 100 ofertas o combos y avisa si recorta. Todos los roles.")]
    public static Task<CallToolResult> OfertasYCombosAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeOfertas ofertas,
        ServicioDeCombos combos,
        ServicioDeArticulos articulos,
        LectorDeNombresDelConector nombres,
        ILogger<HerramientasDeTablasDeCatalogo> log,
        [Description("ofertas o combos.")] string tipo,
        [Description("Id de una oferta o de un combo, según tipo.")] int? id = null,
        [Description("Solo ofertas: las de este artículo y las de su familia.")] int? idArticulo = null,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(autorizacion, http, Politicas.OperacionDePos, SinPermiso("las ofertas y los combos"));
            var pedido = Elegir(tipo, "tipo", ["ofertas", "combos"]);
            if (idArticulo is not null && (pedido != "ofertas" || id is not null))
            {
                throw new ErrorDeHerramienta("idArticulo solo se usa para listar ofertas, sin id.");
            }

            var lineas = new List<string>();
            if (pedido == "combos")
            {
                IReadOnlyList<ComboListado> filas = id is { } uno ? [await combos.ObtenerAsync(uno, ct)] : await combos.ListarAsync(ct);
                Tabla(
                    lineas, "Combos", ["id", "código", "nombre", "precio", "activo", "online", "alcance", "componentes"],
                    filas.Select(c => new[]
                    {
                        $"{c.Id}", $"{c.Codigo}", c.Nombre, Dinero(c.Precio), SiNo(c.Activo), SiNo(c.DisponibleOnline), Alcance(c.IdEmpresa),
                        string.Join("; ", c.Componentes.Select(x =>
                            $"{Cantidad(x.Cantidad)} x {x.Nombre ?? "(sin nombre)"}" +
                            (x.IdFamilia is null ? string.Empty : " (familia)") +
                            (x.Disponible ? string.Empty : " (no disponible)")))
                    }).ToList(),
                    TopeDeOfertas);
            }
            else
            {
                IReadOnlyList<OfertaListado> filas = id is { } una
                    ? [await ofertas.ObtenerAsync(una, ct)]
                    : await ofertas.ListarAsync(false, idArticulo, ct);
                var grupos = await nombres.GruposAsync(ct);
                var categorias = await nombres.CategoriasAsync(ct);
                var familias = await nombres.FamiliasAsync(ct);
                var listas = await nombres.ListasAsync(ct);

                // El listado no trae las listas de precios de cada oferta; solo la lectura de una, que además no trae el
                // nombre del artículo.
                var conListas = id is not null;
                var articuloDeLaOferta = conListas && filas[0].IdArticulo is { } idDeLaOferta
                    ? await NombreDeArticuloAsync(articulos, idDeLaOferta, ct)
                    : null;
                Tabla(
                    lineas, "Ofertas",
                    ["id", "nombre", "sobre", "beneficio", "cantidad mínima", "vigencia", "activa", "acumulable", "prioridad", "online", "alcance",
                        .. conListas ? ["listas"] : Array.Empty<string>()],
                    filas.Select(o => (string[])
                    [
                        $"{o.Id}", o.Nombre,
                        o.IdArticulo is not null ? $"artículo {o.NombreArticulo ?? articuloDeLaOferta ?? "(sin artículo)"}"
                            : o.IdFamilia is not null ? $"familia {Nombre(familias, o.IdFamilia, "(sin familia)")}"
                            : o.IdGrupo is not null ? $"grupo {Nombre(grupos, o.IdGrupo, "(sin grupo)")}"
                            : o.IdCategoria is not null ? $"categoría {Nombre(categorias, o.IdCategoria, "(sin categoría)")}"
                            : "-",
                        o.PrecioUnitario is { } precio ? $"precio {Dinero(precio)}"
                            : o.Porcentaje is { } porcentaje ? $"{Cantidad(porcentaje)}% de descuento"
                            : $"{Dinero(o.ImporteFijo)} de descuento",
                        Cantidad(o.CantidadMinima) + (o.SoloMultiplos ? " (solo múltiplos)" : string.Empty),
                        Vigencia(o),
                        SiNo(o.Activo), SiNo(o.Acumulable), $"{o.Prioridad}", SiNo(o.DisponibleOnline), Alcance(o.IdEmpresa),
                        .. conListas
                            ? [o.IdsListas.Count == 0 ? "todas" : string.Join(", ", o.IdsListas.Select(l => Nombre(listas, l, "(sin lista)")))]
                            : Array.Empty<string>()
                    ]).ToList(),
                    TopeDeOfertas);
                if (!conListas)
                {
                    lineas.Add("Las listas de precios de cada oferta solo se muestran al leer una por id.");
                }
            }

            return string.Join(Environment.NewLine, lineas).Trim();
        }, log);

    private static string Alcance(int? idEmpresa) => idEmpresa is { } empresa ? $"empresa id {empresa}" : "compartido";

    private static async Task<string?> NombreDeArticuloAsync(ServicioDeArticulos articulos, int id, CancellationToken ct)
    {
        try
        {
            return (await articulos.ObtenerAsync(id, ct)).Nombre;
        }
        catch (ErrorDominio error) when (error.EstadoHttp == StatusCodes.Status404NotFound)
        {
            return null;
        }
    }

    /// <summary>Los días son ISO: 1 es lunes y 7 domingo.</summary>
    private static readonly string[] Dias = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

    private static string Vigencia(OfertaListado o)
    {
        var partes = new List<string>();
        if (o.FechaDesde is not null || o.FechaHasta is not null)
        {
            partes.Add($"del {Fecha(o.FechaDesde)} al {Fecha(o.FechaHasta)}");
        }

        if (o.HoraDesde is not null || o.HoraHasta is not null)
        {
            partes.Add($"de {o.HoraDesde?.ToString("HH\\:mm") ?? "-"} a {o.HoraHasta?.ToString("HH\\:mm") ?? "-"}");
        }

        if (o.DiasSemana.Count > 0)
        {
            partes.Add(string.Join(", ", o.DiasSemana.Order().Select(d => Dias[d - 1])));
        }

        return partes.Count == 0 ? "siempre" : string.Join(", ", partes);
    }

    [McpServerTool(
        Name = "familias", Title = "Familias de artículos",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "Las familias de artículos. Sin id las lista; con idFamilia muestra sus artículos, los valores que comparten, costo " +
        "incluido, y sus precios por lista. Muestra hasta 100 familias o artículos y avisa si recorta. Solo para " +
        "administradores.")]
    public static Task<CallToolResult> FamiliasAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeFamilias familias,
        ServicioDeCatalogosFiscales fiscales,
        LectorDeNombresDelConector nombres,
        ILogger<HerramientasDeTablasDeCatalogo> log,
        [Description("Id de la familia a detallar.")] int? idFamilia = null,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(autorizacion, http, Politicas.GestionDeCatalogo, SinPermiso("las familias"));

            var lineas = new List<string>();
            if (idFamilia is not { } id)
            {
                Tabla(
                    lineas, "Familias", ["id", "nombre", "activa", "artículos"],
                    (await familias.ListarAsync(ct))
                        .Select(f => new[] { $"{f.Id}", f.Nombre, SiNo(f.Activo), $"{f.CantidadArticulos}" }).ToList(),
                    TopeDeFamilias);
                return string.Join(Environment.NewLine, lineas).Trim();
            }

            var detalle = await familias.ObtenerAsync(id, ct);
            var marcas = await nombres.MarcasAsync(ct);
            lineas.Add(
                $"Familia: {detalle.Nombre} (id {detalle.Id}) | activa: {SiNo(detalle.Activo)} | " +
                $"permite desglosar costo: {SiNo(detalle.PermiteDesglosarCosto)}");
            Tabla(
                lineas, "Artículos", ["id", "código", "nombre", "marca", "activo"],
                detalle.Articulos.Select(a => new[]
                {
                    $"{a.Id}", a.CodigoInterno, a.Nombre, Nombre(marcas, a.IdMarca, "(sin marca)"), SiNo(a.Activo)
                }).ToList(),
                TopeDeFamilias);

            if (detalle.Valores is { } v)
            {
                var alicuota = (await fiscales.ListarAlicuotasIvaAsync(ct)).FirstOrDefault(a => a.Id == v.IdAlicuotaIva);
                lineas.Add(string.Empty);
                lineas.Add(
                    $"Compartido: área {Nombre(await nombres.AreasAsync(ct), v.IdArea, "(sin área)")} | " +
                    $"categoría {Nombre(await nombres.CategoriasAsync(ct), v.IdCategoria, "(sin categoría)")} | " +
                    $"grupo {Nombre(await nombres.GruposAsync(ct), v.IdGrupo, "(sin grupo)")} | " +
                    $"proveedor {await nombres.ProveedorAsync(v.IdProveedorHabitual, ct)} | " +
                    $"IVA {alicuota?.Nombre ?? "(no activa)"} | unidad {v.UnidadVenta}");
                lineas.Add(
                    $"Costo de lista: {Dinero(v.CostoLista)} por {v.CostoListaPor} | descuento: {Cantidad(v.DescuentoProveedor)}% | " +
                    $"costo nominal: {Dinero(v.CostoNominal)} | impuesto interno: {Dinero(v.ImpuestoInterno)}");
            }

            if (detalle.Precios.Count > 0)
            {
                var listas = await nombres.ListasAsync(ct);
                Tabla(
                    lineas, "Precios por lista", ["lista", "vigente", "programado"],
                    detalle.Precios.Select(p => new[]
                    {
                        Nombre(listas, p.IdListaPrecio, "(sin lista)"), Dinero(p.Estado.Vigente),
                        p.Estado.Pendiente is { } pendiente
                            ? $"{Dinero(pendiente.Monto)} desde {Momento(pendiente.VigenteDesde.ToUniversalTime())} UTC"
                            : "-"
                    }).ToList(),
                    TopeDeFamilias);
            }

            return string.Join(Environment.NewLine, lineas);
        }, log);
}
