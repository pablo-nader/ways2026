using Ways.Domain.Common;

namespace Ways.Application.Articulos;

/// <summary>
/// Lo que el guardado completo del artículo tiene que hacer para que sus códigos vivos queden iguales a la lista deseada:
/// qué agregar, qué cambiar y qué dar de baja. Funciones puras sobre códigos ya normalizados, sin base de datos.
/// </summary>
public static class DiferenciaDeCodigos
{
    public sealed record PlanDeCodigosBarra(IReadOnlyList<string> Agregar, IReadOnlyList<int> IdsADarDeBaja);

    public sealed record CodigoBarraVivo(int Id, string Codigo);

    public sealed record CodigoDeProveedor(int IdProveedor, string Codigo);

    public sealed record CodigoDeProveedorVivo(int Id, int IdProveedor, string Codigo);

    public sealed record CambioDeCodigo(int Id, string Codigo);

    public sealed record PlanDeCodigosProveedor(
        IReadOnlyList<CodigoDeProveedor> Agregar, IReadOnlyList<CambioDeCodigo> Cambiar, IReadOnlyList<int> IdsADarDeBaja);

    /// <summary>Los códigos deseados que no están vivos se agregan, en el orden pedido; los vivos que no están en la lista
    /// se dan de baja; los que están en las dos quedan como están. Un código repetido en la lista es
    /// <c>400 codigo_barra_repetido</c>.</summary>
    public static PlanDeCodigosBarra DeBarra(IReadOnlyList<CodigoBarraVivo> vivos, IReadOnlyList<string> deseados)
    {
        var deseadosSinRepetir = new HashSet<string>(StringComparer.Ordinal);

        foreach (var codigo in deseados)
        {
            if (!deseadosSinRepetir.Add(codigo))
            {
                throw new ErrorDominio("codigo_barra_repetido", $"El código de barras {codigo} está repetido.", 400);
            }
        }

        var codigosVivos = vivos.Select(v => v.Codigo).ToHashSet(StringComparer.Ordinal);

        return new PlanDeCodigosBarra(
            [.. deseados.Where(codigo => !codigosVivos.Contains(codigo))],
            [.. vivos.Where(v => !deseadosSinRepetir.Contains(v.Codigo)).Select(v => v.Id).Order()]);
    }

    /// <summary>Por proveedor: un par (proveedor, código) que ya está vivo queda como está; los deseados que sobran se
    /// emparejan, en el orden pedido, con los vivos que sobran de ese proveedor (ascendentes por id) y les cambian el
    /// código; los deseados que siguen sobrando se agregan y los vivos que siguen sobrando se dan de baja. Un par repetido
    /// en la lista es <c>400 codigo_proveedor_repetido</c>.</summary>
    public static PlanDeCodigosProveedor DeProveedor(
        IReadOnlyList<CodigoDeProveedorVivo> vivos, IReadOnlyList<CodigoDeProveedor> deseados)
    {
        var deseadosSinRepetir = new HashSet<CodigoDeProveedor>();

        foreach (var deseado in deseados)
        {
            if (!deseadosSinRepetir.Add(deseado))
            {
                throw new ErrorDominio(
                    "codigo_proveedor_repetido",
                    $"El código {deseado.Codigo} del proveedor {deseado.IdProveedor} está repetido.",
                    400);
            }
        }

        var paresVivos = vivos.Select(v => new CodigoDeProveedor(v.IdProveedor, v.Codigo)).ToHashSet();
        var vivosQueSobran = vivos
            .Where(v => !deseadosSinRepetir.Contains(new CodigoDeProveedor(v.IdProveedor, v.Codigo)))
            .OrderBy(v => v.Id)
            .ToList();

        var agregar = new List<CodigoDeProveedor>();
        var cambiar = new List<CambioDeCodigo>();

        foreach (var deseado in deseados.Where(d => !paresVivos.Contains(d)))
        {
            var reemplazable = vivosQueSobran.FirstOrDefault(v => v.IdProveedor == deseado.IdProveedor);

            if (reemplazable is null)
            {
                agregar.Add(deseado);
                continue;
            }

            vivosQueSobran.Remove(reemplazable);
            cambiar.Add(new CambioDeCodigo(reemplazable.Id, deseado.Codigo));
        }

        return new PlanDeCodigosProveedor(agregar, cambiar, [.. vivosQueSobran.Select(v => v.Id)]);
    }
}
