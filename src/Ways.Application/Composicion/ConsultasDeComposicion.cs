using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Domain.Articulos;
using Ways.Domain.Common;
using Ways.Domain.Composicion;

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

    /// <summary>Cada compuesto con lo que "Alcanza para" en todas las sucursales, el alcance de la grilla de artículos: la
    /// suma de <see cref="AlcanzaPorSucursalAsync"/>; <c>null</c> si su receta solo tiene conceptos, como en la ficha.
    /// Cuenta las mismas filas de <c>stock</c> que la columna de los demás artículos, sin mirar la baja de la sucursal: la
    /// baja rechaza una sucursal con stock y la fusión traslada sus saldos.</summary>
    public static async Task<IReadOnlyDictionary<int, long?>> AlcanzaEnTodasLasSucursalesAsync(
        IWaysDbContext db, IReadOnlyList<int>? idsArticulo, CancellationToken ct) =>
        (await AlcanzaPorSucursalAsync(db, idsArticulo, null, ct))
            .ToDictionary(receta => receta.Key, receta => receta.Value?.Values.Sum());

    /// <summary>Cada compuesto con lo que "Alcanza para" en cada sucursal con su propio stock; <c>null</c> si su receta solo
    /// tiene conceptos. Con <paramref name="idsArticulo"/> responde solo por los compuestos de esa lista; en <c>null</c>, por
    /// todos. Con <paramref name="idsSucursal"/> cada compuesto trae una entrada por cada sucursal pedida; en <c>null</c>,
    /// por cada sucursal con stock de algún componente. Son a lo sumo dos consultas, sin importar cuántos compuestos o
    /// sucursales haya.</summary>
    public static async Task<IReadOnlyDictionary<int, IReadOnlyDictionary<int, long>?>> AlcanzaPorSucursalAsync(
        IWaysDbContext db, IReadOnlyList<int>? idsArticulo, IReadOnlyList<int>? idsSucursal, CancellationToken ct)
    {
        if (idsArticulo is { Count: 0 })
        {
            return new Dictionary<int, IReadOnlyDictionary<int, long>?>();
        }

        var recetas = db.ArticulosComponentes.AsQueryable();
        if (idsArticulo is not null)
        {
            recetas = recetas.Where(c => idsArticulo.Contains(c.IdArticulo));
        }

        var renglones = await recetas
            .Select(c => new { c.IdArticulo, c.IdComponente, c.Cantidad })
            .ToListAsync(ct);
        if (renglones.Count == 0)
        {
            return new Dictionary<int, IReadOnlyDictionary<int, long>?>();
        }

        var ids = renglones.Where(r => r.IdComponente is not null).Select(r => r.IdComponente!.Value).Distinct().ToList();

        var filas = db.Stock.Where(s => ids.Contains(s.IdArticulo));
        if (idsSucursal is not null)
        {
            filas = filas.Where(s => idsSucursal.Contains(s.IdSucursal));
        }

        var saldos = await filas
            .Select(s => new { s.IdSucursal, s.IdArticulo, s.Cantidad })
            .ToListAsync(ct);
        var stockPorSucursal = saldos
            .GroupBy(s => s.IdSucursal)
            .ToDictionary(g => g.Key, g => g.ToDictionary(s => s.IdArticulo, s => s.Cantidad));
        var sucursales = idsSucursal ?? [.. stockPorSucursal.Keys];
        var sinSaldos = new Dictionary<int, decimal>();

        return renglones.GroupBy(r => r.IdArticulo).ToDictionary(
            receta => receta.Key,
            receta =>
            {
                var componentes = receta
                    .Where(r => r.IdComponente is not null)
                    .Select(r => (r.IdComponente!.Value, r.Cantidad))
                    .ToList();

                return componentes.Count == 0
                    ? null
                    : (IReadOnlyDictionary<int, long>?)sucursales.ToDictionary(
                        id => id,
                        id => ReglaDeComposicion.AlcanzaConStock(
                            componentes, stockPorSucursal.GetValueOrDefault(id) ?? sinSaldos));
            });
    }

    /// <summary>Lo que se puede contar en <paramref name="idSucursal"/>: todo menos los compuestos sin saldo en esa
    /// sucursal. Un compuesto con saldo queda porque contarlo en cero es la única forma de vaciarlo; sin sucursal quedan
    /// todos los compuestos afuera. Mira el saldo de <c>stock</c>, el mismo que exige el conteo.</summary>
    public static IQueryable<Articulo> SinCompuestosSinSaldo(
        this IQueryable<Articulo> articulos, IWaysDbContext db, int? idSucursal) =>
        articulos.Where(a =>
            !db.ArticulosComponentes.Any(c => c.IdArticulo == a.Id) ||
            db.Stock.Any(s => s.IdArticulo == a.Id && s.IdSucursal == idSucursal && s.Cantidad != 0m));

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

    /// <summary>La unidad de venta que se le quiere dar a un compuesto tiene que admitir los componentes que ya tiene. Vale
    /// con la fila del compuesto tomada: su receta no puede cambiar hasta el commit.</summary>
    public static async Task ExigirComponentesAdmitidosAsync(
        IWaysDbContext db, int idCompuesto, UnidadVenta unidadDelCompuesto, CancellationToken ct)
    {
        var unidades = await db.ArticulosComponentes
            .Where(c => c.IdArticulo == idCompuesto)
            .Join(db.Articulos, c => c.IdComponente, a => (int?)a.Id, (c, a) => a.UnidadVenta)
            .ToListAsync(ct);

        foreach (var unidad in unidades)
        {
            ReglaDeComposicion.ExigirComponentePorPeso(unidadDelCompuesto, unidad);
        }
    }

    /// <summary>Un compuesto no tiene stock propio: ningún documento de stock lo admite.</summary>
    public static async Task ExigirSinCompuestosAsync(
        IWaysDbContext db, IReadOnlyList<int> idsArticulo, CancellationToken ct) =>
        Rechazar(await CompuestosEntreAsync(db, idsArticulo, ct));

    public static ErrorDominio SinStockPropio(int idArticulo) =>
        ErrorDominio.Conflicto(CodigoSinStock, $"El artículo {idArticulo} es compuesto: no tiene stock propio.");

    private static void Rechazar(IReadOnlyList<int> compuestos)
    {
        if (compuestos.Count > 0)
        {
            throw SinStockPropio(compuestos[0]);
        }
    }

    /// <summary>Los compuestos entre <paramref name="idsArticulo"/>, leídos después de un <c>FOR KEY SHARE</c> sobre sus
    /// filas: choca con el <c>FOR UPDATE</c> de quien escribe una receta, así que la respuesta vale hasta el commit. Exige
    /// una transacción abierta en <paramref name="db"/>.</summary>
    public static async Task<IReadOnlyList<int>> BloquearYLeerCompuestosAsync(
        IWaysDbContext db, IReadOnlyList<int> idsArticulo, CancellationToken ct)
    {
        if (idsArticulo.Count == 0)
        {
            return [];
        }

        var transaccion = db.Database.CurrentTransaction?.GetDbTransaction()
            ?? throw new InvalidOperationException("El bloqueo de artículos requiere la transacción del llamador.");
        await ConsumoDeCompuestos.BloquearArticulosAsync(db.Database.GetDbConnection(), transaccion, idsArticulo, ct);

        return await CompuestosEntreAsync(db, idsArticulo, ct);
    }

    /// <summary><see cref="ExigirSinCompuestosAsync"/> para quien escribe stock sin que una FK haya bloqueado antes las
    /// filas de los artículos.</summary>
    public static async Task BloquearYExigirSinCompuestosAsync(
        IWaysDbContext db, IReadOnlyList<int> idsArticulo, CancellationToken ct) =>
        Rechazar(await BloquearYLeerCompuestosAsync(db, idsArticulo, ct));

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
