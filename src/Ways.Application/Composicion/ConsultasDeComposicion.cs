using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Domain.Articulos;
using Ways.Domain.Common;

namespace Ways.Application.Composicion;

/// <summary>
/// Las preguntas sobre recetas que hacen los demás escritores (stock, compras, órdenes, artículos, familias). Toda fila de
/// <c>articulos_componentes</c> es de un compuesto vivo: la baja del compuesto borra su receta.
/// </summary>
public static class ConsultasDeComposicion
{
    public const string CodigoSinStock = "articulo_compuesto_sin_stock";
    public const string CodigoCompuestoEnFamilia = "articulo_compuesto_en_familia";

    public static Task<bool> EsCompuestoAsync(IWaysDbContext db, int idArticulo, CancellationToken ct) =>
        db.ArticulosComponentes.AnyAsync(c => c.IdArticulo == idArticulo, ct);

    /// <summary>Los de <paramref name="idsArticulo"/> que son compuestos, ascendentes.</summary>
    public static async Task<IReadOnlyList<int>> CompuestosEntreAsync(
        IWaysDbContext db, IReadOnlyList<int> idsArticulo, CancellationToken ct) =>
        idsArticulo.Count == 0
            ? []
            : await db.ArticulosComponentes
                .Where(c => idsArticulo.Contains(c.IdArticulo))
                .Select(c => c.IdArticulo)
                .Distinct()
                .OrderBy(id => id)
                .ToListAsync(ct);

    /// <summary>Un compuesto no tiene stock propio: ningún documento de stock lo admite.</summary>
    public static async Task ExigirSinCompuestosAsync(
        IWaysDbContext db, IReadOnlyList<int> idsArticulo, CancellationToken ct)
    {
        var compuestos = await CompuestosEntreAsync(db, idsArticulo, ct);

        if (compuestos.Count > 0)
        {
            throw ErrorDominio.Conflicto(
                CodigoSinStock, $"El artículo {compuestos[0]} es compuesto: no tiene stock propio.");
        }
    }

    public static string MensajeDeComponenteEnUso(Articulo articulo) =>
        $"El artículo {articulo.CodigoInterno} es componente de un artículo compuesto: no puede cambiar la unidad de venta " +
        "ni dejar de ser un producto.";

    /// <summary>Los de <paramref name="articulos"/> que son componentes de alguna receta y cambiarían de unidad de venta o
    /// dejarían de ser un producto. Sin ningún cambio no consulta nada.</summary>
    public static async Task<IReadOnlyList<int>> ComponentesQueCambiarianAsync(
        IWaysDbContext db, IReadOnlyList<Articulo> articulos, UnidadVenta unidadNueva, bool esProductoNuevo,
        CancellationToken ct)
    {
        var cambian = articulos
            .Where(a => a.UnidadVenta != unidadNueva || (a.EsProducto && !esProductoNuevo))
            .Select(a => a.Id)
            .ToList();

        return cambian.Count == 0
            ? []
            : await db.ArticulosComponentes
                .Where(c => c.IdComponente != null && cambian.Contains(c.IdComponente.Value))
                .Select(c => c.IdComponente!.Value)
                .Distinct()
                .OrderBy(id => id)
                .ToListAsync(ct);
    }

    public static async Task ExigirComponentesSinCambioDeVentaAsync(
        IWaysDbContext db, IReadOnlyList<Articulo> articulos, UnidadVenta unidadNueva, bool esProductoNuevo,
        CancellationToken ct)
    {
        var enUso = await ComponentesQueCambiarianAsync(db, articulos, unidadNueva, esProductoNuevo, ct);

        if (enUso.Count > 0)
        {
            throw ErrorDominio.Conflicto("articulo_en_uso", MensajeDeComponenteEnUso(articulos.First(a => a.Id == enUso[0])));
        }
    }
}
