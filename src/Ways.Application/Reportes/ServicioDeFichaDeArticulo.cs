using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Composicion;
using Ways.Application.Precios;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Compras;

namespace Ways.Application.Reportes;

/// <param name="VerVentas">Si el usuario puede leer reportes de ventas: sin eso la ficha no consulta ventas.</param>
/// <param name="VerCostos">Si el usuario puede leer costos: sin eso la ficha no consulta costo ni compras.</param>
public sealed record SolicitudDeFichaDeArticulo(string Articulo, string? Empresa, int Compras, bool VerVentas, bool VerCostos);

public sealed record PrecioDeListaDeFicha(string Lista, bool EsDerivada, decimal? Precio);

public sealed record StockDeFicha(string Sucursal, decimal Cantidad, decimal? Minimo);

public sealed record AlcanzaDeSucursalDeFicha(string Sucursal, long AlcanzaPara);

/// <param name="PorSucursal">Cuántos se arman en cada sucursal viva del alcance con el stock de sus componentes; nulo si la
/// receta solo tiene conceptos.</param>
public sealed record CompuestoDeFicha(IReadOnlyList<AlcanzaDeSucursalDeFicha>? PorSucursal);

public sealed record VentasDeFicha(DateOnly Desde, DateOnly Hasta, IReadOnlyList<string> Zonas, decimal Cantidad, decimal Importe);

/// <param name="Comprobante">Número del comprobante del proveedor.</param>
/// <param name="Descuento">Importe de la línea (no un porcentaje).</param>
/// <param name="CostoEfectivo">Costo efectivo por unidad de la línea, con el mismo cálculo que usa la confirmación de la
/// compra para el costo nominal (no indica si esta línea lo actualizó), o nulo si la cantidad es cero.</param>
public sealed record CompraDeFicha(
    DateOnly Fecha, string Proveedor, string Comprobante, decimal Cantidad, decimal CostoUnitario, decimal Descuento,
    decimal? CostoEfectivo);

public sealed record CostosDeFicha(decimal? CostoNominal, int TotalDeCompras, IReadOnlyList<CompraDeFicha> Compras);

public sealed record StockPorSucursal(int IdSucursal, string Sucursal, decimal Cantidad);

public sealed record UltimaCompraDeResumen(DateOnly Fecha, string Proveedor, decimal? Costo);

public sealed record ResumenDeArticulo(IReadOnlyList<StockPorSucursal> Stock, UltimaCompraDeResumen? UltimaCompra, bool CostosOcultos);

public sealed record FichaDeArticulo(
    int Id, string Codigo, string Nombre, bool Activo, bool EsProducto, string UnidadDeVenta, string Area, string Grupo,
    string Categoria, string Marca, string Proveedor, string Alcance, IReadOnlyList<PrecioDeListaDeFicha> Precios,
    IReadOnlyList<StockDeFicha> Stock, VentasDeFicha? Ventas, CostosDeFicha? Costos, CompuestoDeFicha? Compuesto = null);

/// <summary>
/// Ficha de un artículo para el conector MCP: precios vigentes por lista, stock por sucursal, ventas de los
/// últimos 30 días y, solo si el pedido lo permite, costo y últimas compras. Los precios salen de
/// <see cref="ServicioDePrecios.PreciosVigentesEnLoteAsync"/> (la misma regla que el POS y la grilla, derivadas
/// incluidas) y las ventas de <see cref="ServicioDeConsultasDeVentas.VentasDeUnArticuloAsync"/>. Quién puede ver
/// ventas y costos lo decide el llamador con las políticas de la web.
/// </summary>
public class ServicioDeFichaDeArticulo(
    IWaysDbContext db, IRelojDelSistema reloj, ServicioDePrecios precios, ServicioDeConsultasDeVentas consultas)
{
    public const int ComprasPorDefecto = 5;
    public const int ComprasMaximas = 20;
    public const int DiasDeVentas = 30;

    public async Task<FichaDeArticulo> ObtenerAsync(SolicitudDeFichaDeArticulo solicitud, CancellationToken ct = default)
    {
        if (solicitud.Compras is < 1 or > ComprasMaximas)
        {
            throw new ErrorDominio(
                "compras_invalido", $"'compras' tiene que estar entre 1 y {ComprasMaximas}; llegó {solicitud.Compras}.", 400);
        }

        if (string.IsNullOrWhiteSpace(solicitud.Articulo))
        {
            throw new ErrorDominio("articulo_requerido", "Falta 'articulo': id, código interno o nombre.", 400);
        }

        var empresa = await consultas.ResolverEmpresaAsync(solicitud.Empresa, ct);
        var articulo = await consultas.BuscarArticuloAsync(solicitud.Articulo, ct);
        var idEmpresa = empresa?.Id;

        var cabecera = await LeerCabeceraAsync(articulo.Id, ct);
        var listas = await LeerPreciosAsync(articulo.Id, idEmpresa, ct);
        var compuesto = await LeerCompuestoAsync(articulo.Id, idEmpresa, ct);
        var stock = compuesto is null ? await LeerStockAsync(articulo.Id, idEmpresa, solicitud.VerVentas, ct) : [];

        VentasDeFicha? ventas = null;
        if (solicitud.VerVentas)
        {
            var enVentana = await consultas.VentasDeUnArticuloAsync(articulo.Id, idEmpresa?.ToString(), DiasDeVentas, ct);
            ventas = new VentasDeFicha(enVentana.Desde, enVentana.Hasta, enVentana.Zonas, enVentana.Cantidad, enVentana.Importe);
        }

        CostosDeFicha? costos = null;
        if (solicitud.VerCostos)
        {
            costos = new CostosDeFicha(
                cabecera.CostoNominal,
                await ContarComprasAsync(articulo.Id, idEmpresa, ct),
                await LeerComprasAsync(articulo.Id, idEmpresa, solicitud.Compras, ct));
        }

        return new FichaDeArticulo(
            cabecera.Id, cabecera.Codigo, cabecera.Nombre, cabecera.Activo, cabecera.EsProducto,
            cabecera.UnidadDeVenta, cabecera.Area, cabecera.Grupo, cabecera.Categoria, cabecera.Marca, cabecera.Proveedor,
            empresa is null ? "todas las empresas del tenant" : $"empresa {empresa.Nombre}",
            listas, stock, ventas, costos, compuesto);
    }

    private sealed record Cabecera(
        int Id, string Codigo, string Nombre, bool Activo, bool EsProducto, string UnidadDeVenta, string Area, string Grupo,
        string Categoria, string Marca, string Proveedor, decimal? CostoNominal);

    /// <summary>LEFT JOIN a cada catálogo: una clasificación nula o dada de baja se muestra igual, como "(sin …)".</summary>
    private async Task<Cabecera> LeerCabeceraAsync(int idArticulo, CancellationToken ct)
    {
        var fila = await (
            from a in db.Articulos.AsNoTracking()
            where a.Id == idArticulo
            join ar in db.Areas on a.IdArea equals ar.Id into areas
            from ar in areas.DefaultIfEmpty()
            join g in db.Grupos on a.IdGrupo equals (int?)g.Id into grupos
            from g in grupos.DefaultIfEmpty()
            join c in db.Categorias on a.IdCategoria equals (int?)c.Id into categorias
            from c in categorias.DefaultIfEmpty()
            join m in db.Marcas on a.IdMarca equals (int?)m.Id into marcas
            from m in marcas.DefaultIfEmpty()
            join p in db.Proveedores on a.IdProveedorHabitual equals (int?)p.Id into proveedores
            from p in proveedores.DefaultIfEmpty()
            select new
            {
                a.Id,
                a.CodigoInterno,
                a.Nombre,
                a.Activo,
                a.EsProducto,
                a.UnidadVenta,
                a.CostoNominal,
                Area = ar != null ? ar.Nombre : null,
                Grupo = g != null ? g.Nombre : null,
                Categoria = c != null ? c.Nombre : null,
                Marca = m != null ? m.Nombre : null,
                ProveedorNombreFantasia = p != null ? p.NombreFantasia : null,
                ProveedorRazonSocial = p != null ? p.RazonSocial : null
            }).SingleAsync(ct);

        return new Cabecera(
            fila.Id, fila.CodigoInterno, fila.Nombre, fila.Activo, fila.EsProducto,
            fila.UnidadVenta.ToString().ToLowerInvariant(),
            fila.Area ?? "(sin área)", fila.Grupo ?? "(sin grupo)", fila.Categoria ?? "(sin categoría)",
            fila.Marca ?? "(sin marca)",
            EtiquetaDeProveedor(fila.ProveedorNombreFantasia, fila.ProveedorRazonSocial) ?? "(sin proveedor)",
            fila.CostoNominal);
    }

    private static string? EtiquetaDeProveedor(string? nombreFantasia, string? razonSocial) =>
        !string.IsNullOrWhiteSpace(nombreFantasia) ? nombreFantasia : razonSocial;

    /// <summary>Listas activas visibles; con empresa, las compartidas y las propias de esa empresa. El precio de cada
    /// una lo resuelve <see cref="ServicioDePrecios.PreciosVigentesEnLoteAsync"/> a "ahora".</summary>
    private async Task<IReadOnlyList<PrecioDeListaDeFicha>> LeerPreciosAsync(int idArticulo, int? idEmpresa, CancellationToken ct)
    {
        var listas = await db.ListasPrecio.AsNoTracking()
            .Where(l => l.Activo && (idEmpresa == null || l.IdEmpresa == null || l.IdEmpresa == idEmpresa))
            .OrderByDescending(l => l.EsDefault).ThenBy(l => l.Nombre).ThenBy(l => l.Id)
            .ToListAsync(ct);
        if (listas.Count == 0)
        {
            return [];
        }

        var vigentes = await precios.PreciosVigentesEnLoteAsync([idArticulo], [.. listas.Select(l => l.Id)], reloj.Ahora, ct);

        var idsEmpresaDeListas = listas.Where(l => l.IdEmpresa is not null).Select(l => l.IdEmpresa!.Value).Distinct().ToList();
        var nombresDeEmpresa = idsEmpresaDeListas.Count == 0
            ? []
            : await db.Empresas.AsNoTracking().Where(e => idsEmpresaDeListas.Contains(e.Id))
                .Select(e => new { e.Id, Nombre = e.NombreFantasia ?? e.RazonSocial })
                .ToDictionaryAsync(e => e.Id, e => e.Nombre, ct);

        return
        [
            .. listas.Select(l => new PrecioDeListaDeFicha(
                l.IdEmpresa is { } propia && idEmpresa is null
                    ? $"{l.Nombre} (empresa {nombresDeEmpresa.GetValueOrDefault(propia) ?? $"id {propia}"})"
                    : l.Nombre,
                l.Modo == ModoLista.Derivada,
                vigentes.GetValueOrDefault((idArticulo, l.Id))))
        ];
    }

    /// <summary>Una fila por sucursal con saldo registrado: el stock es de la sucursal y lo comparten sus cajas. El
    /// tenant lo aísla el filtro de EF de <c>stock</c> y la FK compuesta <c>(id_articulo, id_tenant)</c>: las filas de
    /// stock de un artículo solo pueden ser de su tenant, y el artículo ya salió de una búsqueda con el filtro de tenant.
    /// Sin empresa, una sucursal dada de baja que conserva stock se muestra como "(sucursal id N)"; con empresa no
    /// aparece, porque no se puede saber de qué empresa era. El mínimo solo se lee con permiso de reportes, igual que en
    /// la web.</summary>
    private async Task<IReadOnlyList<StockDeFicha>> LeerStockAsync(int idArticulo, int? idEmpresa, bool verMinimo, CancellationToken ct) =>
        [.. (await LeerFilasDeStockAsync(idArticulo, idEmpresa, ct)).Select(f => new StockDeFicha(f.Sucursal, f.Cantidad, verMinimo ? f.Minimo : null))];

    /// <summary><c>null</c> si el artículo no es compuesto. Las sucursales son las vivas del alcance, tengan o no stock de
    /// los componentes.</summary>
    private async Task<CompuestoDeFicha?> LeerCompuestoAsync(int idArticulo, int? idEmpresa, CancellationToken ct)
    {
        var sucursales = await db.Sucursales.AsNoTracking()
            .Where(s => idEmpresa == null || s.IdEmpresa == idEmpresa)
            .OrderBy(s => s.Id)
            .Select(s => new { s.Id, s.Nombre, s.IdEmpresa })
            .ToListAsync(ct);
        // La receta se lee una sola vez: con dos lecturas, una baja de la receta en el medio dejaba la segunda sin entrada.
        var recetas = await ConsultasDeComposicion.AlcanzaPorSucursalAsync(
            db, [idArticulo], [.. sucursales.Select(s => s.Id)], ct);
        if (!recetas.TryGetValue(idArticulo, out var alcanza))
        {
            return null;
        }

        if (alcanza is null)
        {
            return new CompuestoDeFicha(null);
        }

        var nombresDeEmpresa = await NombresDeEmpresaSiHayVariasAsync(sucursales.Select(s => (int?)s.IdEmpresa), ct);

        return new CompuestoDeFicha(
            [.. sucursales.Select(s => new AlcanzaDeSucursalDeFicha(
                ConEmpresa(s.Nombre, s.IdEmpresa, nombresDeEmpresa), alcanza[s.Id]))]);
    }

    /// <summary>Los nombres de las empresas solo cuando las sucursales listadas son de más de una; si no, <c>null</c>.</summary>
    private async Task<Dictionary<int, string>?> NombresDeEmpresaSiHayVariasAsync(IEnumerable<int?> idsEmpresa, CancellationToken ct) =>
        idsEmpresa.Where(id => id is not null).Distinct().Count() <= 1
            ? null
            : await db.Empresas.AsNoTracking().Select(e => new { e.Id, Nombre = e.NombreFantasia ?? e.RazonSocial })
                .ToDictionaryAsync(e => e.Id, e => e.Nombre, ct);

    private static string ConEmpresa(string sucursal, int? idEmpresa, Dictionary<int, string>? nombresDeEmpresa) =>
        nombresDeEmpresa is not null && idEmpresa is { } empresa
            ? $"{sucursal} ({nombresDeEmpresa.GetValueOrDefault(empresa) ?? $"empresa id {empresa}"})"
            : sucursal;

    private sealed record FilaDeStock(int IdSucursal, string Sucursal, decimal Cantidad, decimal? Minimo);

    private async Task<IReadOnlyList<FilaDeStock>> LeerFilasDeStockAsync(int idArticulo, int? idEmpresa, CancellationToken ct)
    {
        var filas = await (
            from s in db.Stock.AsNoTracking()
            where s.IdArticulo == idArticulo
            join sucursal in db.Sucursales on s.IdSucursal equals sucursal.Id into sucursales
            from sucursal in sucursales.DefaultIfEmpty()
            where idEmpresa == null || (sucursal != null && sucursal.IdEmpresa == idEmpresa)
            orderby s.IdSucursal
            select new
            {
                s.IdSucursal,
                Nombre = sucursal != null ? sucursal.Nombre : null,
                IdEmpresa = sucursal != null ? (int?)sucursal.IdEmpresa : null,
                s.Cantidad,
                s.Minimo
            }).ToListAsync(ct);

        var nombresDeEmpresa = await NombresDeEmpresaSiHayVariasAsync(filas.Select(f => f.IdEmpresa), ct);

        return
        [
            .. filas.Select(f => new FilaDeStock(
                f.IdSucursal, ConEmpresa(f.Nombre ?? $"(sucursal id {f.IdSucursal})", f.IdEmpresa, nombresDeEmpresa),
                f.Cantidad, f.Minimo))
        ];
    }

    /// <summary>Resumen para la cabecera del editor: el stock por sucursal y, solo con <paramref name="verCostos"/>, la
    /// última compra confirmada, ambas acotadas a la empresa si se indicó una. Sin permiso de costos no consulta compras en absoluto. El artículo tiene que existir:
    /// lo resuelve el llamador.</summary>
    public async Task<ResumenDeArticulo> ResumirAsync(int idArticulo, int? idEmpresa, bool verCostos, CancellationToken ct = default)
    {
        var stock = (await LeerFilasDeStockAsync(idArticulo, idEmpresa, ct))
            .Select(f => new StockPorSucursal(f.IdSucursal, f.Sucursal, f.Cantidad))
            .ToList();
        if (!verCostos)
        {
            return new ResumenDeArticulo(stock, null, true);
        }

        var ultima = (await LeerComprasAsync(idArticulo, idEmpresa, 1, ct)).FirstOrDefault();
        return new ResumenDeArticulo(
            stock, ultima is null ? null : new UltimaCompraDeResumen(ultima.Fecha, ultima.Proveedor, ultima.CostoEfectivo), false);
    }

    /// <summary>Compras confirmadas con una línea de este artículo (borradores y anuladas no cuentan), en los puntos
    /// de venta de la empresa si se indicó una. Las notas de crédito quedan afuera: devuelven mercadería, no la
    /// compran, y no mueven el costo del artículo, así que no son parte de su historia de compras.</summary>
    private IQueryable<LineaDeCompra> ComprasConfirmadas(int idArticulo, int? idEmpresa) =>
        from i in db.ItemsComprobanteCompra
        where i.IdArticulo == idArticulo
        join c in db.ComprobantesCompra on i.IdComprobanteCompra equals c.Id
        where c.Estado == EstadoCompra.Confirmada
            && !db.TiposComprobante.IgnoreQueryFilters(new[] { "BajaLogica" }).Any(t => t.Id == c.IdTipoComprobante && t.Signo < 0)
            && (idEmpresa == null || db.PuntosVenta.Any(pv => pv.Id == c.IdPuntoVenta && pv.IdEmpresa == idEmpresa))
        select new LineaDeCompra
        {
            IdItem = i.Id,
            IdComprobante = c.Id,
            IdProveedor = c.IdProveedor,
            FechaComprobante = c.FechaComprobante,
            FechaRecepcion = c.FechaRecepcion,
            NumeroExterno = c.NumeroExterno,
            DiscriminaIva = c.DiscriminaIva,
            PreciosIncluyenIva = c.PreciosIncluyenIva,
            Cantidad = i.Cantidad,
            CostoUnitario = i.CostoUnitario,
            Descuento = i.Descuento,
            Total = i.Total,
            PorcentajeIva = i.PorcentajeIva,
            ImpuestoInterno = i.ImpuestoInterno
        };

    // Clase con inicializador de miembros y no un record posicional: EF no traduce un OrderBy sobre una proyección por constructor.
    private sealed class LineaDeCompra
    {
        public int IdItem { get; init; }
        public int IdComprobante { get; init; }
        public int IdProveedor { get; init; }
        public DateOnly? FechaComprobante { get; init; }
        public DateTimeOffset? FechaRecepcion { get; init; }
        public string? NumeroExterno { get; init; }
        public bool DiscriminaIva { get; init; }
        public bool PreciosIncluyenIva { get; init; }
        public decimal Cantidad { get; init; }
        public decimal CostoUnitario { get; init; }
        public decimal Descuento { get; init; }
        public decimal Total { get; init; }
        public decimal PorcentajeIva { get; init; }
        public decimal ImpuestoInterno { get; init; }
    }

    private Task<int> ContarComprasAsync(int idArticulo, int? idEmpresa, CancellationToken ct) =>
        ComprasConfirmadas(idArticulo, idEmpresa).CountAsync(ct);

    /// <summary>Las últimas compras por recepción descendente (el momento en que se confirmaron), y a igual recepción
    /// por comprobante y por línea descendentes. El costo efectivo es el mismo cálculo con que la compra escribe el
    /// costo nominal (<see cref="CalculadorDeCompra.CalcularCostoEfectivoDesdeItem"/>).</summary>
    private async Task<IReadOnlyList<CompraDeFicha>> LeerComprasAsync(int idArticulo, int? idEmpresa, int tope, CancellationToken ct)
    {
        var lineas = await ComprasConfirmadas(idArticulo, idEmpresa)
            .OrderByDescending(l => l.FechaRecepcion)
            .ThenByDescending(l => l.IdComprobante)
            .ThenByDescending(l => l.IdItem)
            .Take(tope)
            .ToListAsync(ct);

        var idsProveedor = lineas.Select(l => l.IdProveedor).Distinct().ToList();
        var proveedores = await db.Proveedores.AsNoTracking()
            .Where(p => idsProveedor.Contains(p.Id))
            .Select(p => new { p.Id, p.NombreFantasia, p.RazonSocial })
            .ToDictionaryAsync(p => p.Id, p => EtiquetaDeProveedor(p.NombreFantasia, p.RazonSocial), ct);

        return
        [
            .. lineas.Select(l => new CompraDeFicha(
                l.FechaComprobante ?? default,
                proveedores.GetValueOrDefault(l.IdProveedor) ?? $"(proveedor id {l.IdProveedor})",
                l.NumeroExterno ?? string.Empty,
                l.Cantidad,
                l.CostoUnitario,
                l.Descuento,
                l.Cantidad == 0m
                    ? null
                    : CalculadorDeCompra.CalcularCostoEfectivoDesdeItem(
                        l.Total, l.Cantidad, l.PorcentajeIva, l.DiscriminaIva, l.PreciosIncluyenIva, l.ImpuestoInterno)))
        ];
    }
}
