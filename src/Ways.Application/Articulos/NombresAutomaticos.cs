using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Domain.Articulos;
using Ways.Domain.Common;

namespace Ways.Application.Articulos;

/// <summary>Las partes de las que se compone un nombre automático.</summary>
public sealed record PartesDeNombre(
    int? IdProducto, int? IdMarca, int? IdVariante, int? IdPresentacion, decimal? Tamano, int? IdUnidadMedida)
{
    public static PartesDeNombre De(Articulo a) =>
        new(a.IdProducto, a.IdMarca, a.IdVariante, a.IdPresentacion, a.Tamano, a.IdUnidadMedida);
}

/// <summary>
/// Compone y recompone los nombres automáticos con lo que la base tiene guardado. Una referencia a una fila dada de baja
/// no aporta nada al nombre. Quien llama tiene que sostener <see cref="LockDeNombresDeArticulos"/>: compartido para
/// componer el nombre del artículo que escribe, exclusivo para recomponer los de otros.
/// </summary>
public static class NombresAutomaticos
{
    public const int LargoMaximo = 150;

    /// <summary>El nombre compuesto de un artículo que se está creando o editando: vacío es
    /// <c>400 nombre_requerido</c> y más de <see cref="LargoMaximo"/>, <c>400 nombre_muy_largo</c>.</summary>
    public static async Task<string> ComponerAsync(IWaysDbContext db, PartesDeNombre partes, CancellationToken ct)
    {
        var catalogos = await LeerAsync(db, [partes], ct);

        return Exigir(catalogos.Componer(partes), "el artículo");
    }

    /// <summary>
    /// Recompone los artículos vivos con nombre automático que cumplen <paramref name="afectados"/>. Bloquea sus filas en
    /// orden ascendente de id (<c>FOR NO KEY UPDATE</c>, el orden de los escritores de familias) antes de leerlas, y solo
    /// toca —y le mueve <c>updated_at</c>— al que cambia de nombre. No guarda: lo hace el llamador, en la transacción del
    /// cambio que motivó la recomposición. Un nombre que quede vacío o demasiado largo rechaza el cambio entero.
    /// </summary>
    public static async Task RecomponerAsync(
        IWaysDbContext db, Expression<Func<Articulo, bool>> afectados, DateTimeOffset ahora, CancellationToken ct)
    {
        var ids = await db.Articulos
            .Where(a => !a.NombrePersonalizado)
            .Where(afectados)
            .Select(a => a.Id)
            .ToListAsync(ct);

        await AplicarAsync(db, await BloquearYLeerAsync(db, ids, ct), ahora, ct);
    }

    /// <summary>Bloquea las filas vivas de <paramref name="ids"/> en orden ascendente y recién entonces las lee.</summary>
    public static async Task<List<Articulo>> BloquearYLeerAsync(
        IWaysDbContext db, IReadOnlyList<int> ids, CancellationToken ct)
    {
        if (ids.Count == 0)
        {
            return [];
        }

        await using (var comando = db.Database.GetDbConnection().CreateCommand())
        {
            comando.Transaction = db.Database.CurrentTransaction!.GetDbTransaction();
            comando.CommandText =
                "SELECT id_articulo FROM articulos WHERE id_articulo = ANY($1) AND deleted_at IS NULL " +
                "ORDER BY id_articulo FOR NO KEY UPDATE";
            ParametrosDeComando.Agregar(comando, ids.ToArray());
            await comando.ExecuteNonQueryAsync(ct);
        }

        return await db.Articulos.Where(a => ids.Contains(a.Id)).OrderBy(a => a.Id).ToListAsync(ct);
    }

    /// <summary>Escribe el nombre compuesto en cada artículo de <paramref name="articulos"/> que cambie de nombre.</summary>
    public static async Task AplicarAsync(
        IWaysDbContext db, IReadOnlyList<Articulo> articulos, DateTimeOffset ahora, CancellationToken ct)
    {
        if (articulos.Count == 0)
        {
            return;
        }

        var catalogos = await LeerAsync(db, [.. articulos.Select(PartesDeNombre.De)], ct);

        foreach (var articulo in articulos)
        {
            var nombre = Exigir(catalogos.Componer(PartesDeNombre.De(articulo)), $"el artículo {articulo.CodigoInterno}");

            if (nombre != articulo.Nombre)
            {
                articulo.Nombre = nombre;
                articulo.UpdatedAt = ahora;
            }
        }
    }

    private static string Exigir(string nombre, string sujeto)
    {
        if (nombre.Length == 0)
        {
            throw new ErrorDominio("nombre_requerido", $"El nombre automático de {sujeto} quedaría vacío.", 400);
        }

        if (nombre.Length > LargoMaximo)
        {
            throw new ErrorDominio(
                "nombre_muy_largo", $"El nombre automático de {sujeto} superaría los {LargoMaximo} caracteres.", 400);
        }

        return nombre;
    }

    private sealed record Catalogos(
        Dictionary<int, string> Productos, Dictionary<int, string> Marcas, Dictionary<int, string> Variantes,
        Dictionary<int, string?> Presentaciones, Dictionary<int, string> Unidades)
    {
        public string Componer(PartesDeNombre p) => NombreDeArticulo.Componer(
            p.IdProducto is { } producto ? Productos.GetValueOrDefault(producto) : null,
            p.IdMarca is { } marca ? Marcas.GetValueOrDefault(marca) : null,
            p.IdVariante is { } variante ? Variantes.GetValueOrDefault(variante) : null,
            p.IdPresentacion is { } presentacion ? Presentaciones.GetValueOrDefault(presentacion) : null,
            p.Tamano,
            p.IdUnidadMedida is { } unidad ? Unidades.GetValueOrDefault(unidad) : null);
    }

    private static async Task<Catalogos> LeerAsync(
        IWaysDbContext db, IReadOnlyList<PartesDeNombre> partes, CancellationToken ct)
    {
        var productos = Ids(partes.Select(p => p.IdProducto));
        var marcas = Ids(partes.Select(p => p.IdMarca));
        var variantes = Ids(partes.Select(p => p.IdVariante));
        var presentaciones = Ids(partes.Select(p => p.IdPresentacion));
        var unidades = Ids(partes.Select(p => p.IdUnidadMedida));

        return new Catalogos(
            await db.Productos.AsNoTracking().Where(x => productos.Contains(x.Id)).ToDictionaryAsync(x => x.Id, x => x.Nombre, ct),
            await db.Marcas.AsNoTracking().Where(x => marcas.Contains(x.Id)).ToDictionaryAsync(x => x.Id, x => x.Nombre, ct),
            await db.Variantes.AsNoTracking().Where(x => variantes.Contains(x.Id)).ToDictionaryAsync(x => x.Id, x => x.Nombre, ct),
            await db.Presentaciones.AsNoTracking().Where(x => presentaciones.Contains(x.Id))
                .ToDictionaryAsync(x => x.Id, x => x.Abreviatura, ct),
            await db.UnidadesMedida.AsNoTracking().Where(x => unidades.Contains(x.Id)).ToDictionaryAsync(x => x.Id, x => x.Abreviatura, ct));
    }

    private static List<int> Ids(IEnumerable<int?> ids) => [.. ids.OfType<int>().Distinct()];
}
