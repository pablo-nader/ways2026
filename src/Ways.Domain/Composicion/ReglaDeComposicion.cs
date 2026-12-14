using Ways.Domain.Articulos;
using Ways.Domain.Common;

namespace Ways.Domain.Composicion;

/// <summary>Un artículo componente pedido para una receta, con lo que la regla necesita saber de él.
/// <paramref name="EsCompuesto"/> dice si ese artículo tiene receta propia.</summary>
public readonly record struct ComponenteDeReceta(
    int IdArticulo, UnidadVenta UnidadVenta, bool EsProducto, bool EsCompuesto, decimal Cantidad);

/// <summary>Un costo sin stock pedido para una receta.</summary>
public readonly record struct ConceptoDeReceta(string? Nombre, decimal Cantidad, decimal CostoUnitario);

/// <summary>
/// Las reglas de la composición de artículos (doc 10 §3), sin base de datos. La prohibición de anidar (un compuesto dentro
/// de otro) vive SOLO acá: el esquema la admite para habilitarla más adelante.
/// </summary>
public static class ReglaDeComposicion
{
    public const int LargoMaximoDeConcepto = 150;

    private const decimal CantidadMaxima = 999_999_999.999m;
    private const decimal CostoUnitarioMaximo = 999_999_999_999.99m;

    /// <summary>El tope de <c>articulos.costo_nominal</c>.</summary>
    private const decimal CostoMaximo = 999_999_999_999.99m;

    /// <summary>La receta completa que se quiere guardar para <paramref name="idCompuesto"/>.
    /// <paramref name="compuestoEsComponenteDeOtro"/> dice si ese artículo ya figura en la receta de otro.</summary>
    public static void ValidarReceta(
        int idCompuesto, UnidadVenta unidadDelCompuesto, bool compuestoEsComponenteDeOtro,
        IReadOnlyList<ComponenteDeReceta> componentes, IReadOnlyList<ConceptoDeReceta> conceptos)
    {
        if (componentes.Count == 0)
        {
            throw new ErrorDominio(
                "compuesto_sin_componentes", "Un artículo compuesto necesita al menos un artículo componente.", 400);
        }

        if (compuestoEsComponenteDeOtro)
        {
            throw ErrorDominio.Conflicto(
                "compuesto_ya_es_componente",
                "El artículo es componente de otro compuesto: un compuesto no puede contener compuestos.");
        }

        var vistos = new HashSet<int>();

        foreach (var componente in componentes)
        {
            if (componente.IdArticulo == idCompuesto)
            {
                throw new ErrorDominio("componente_de_si_mismo", "Un artículo no puede ser componente de sí mismo.", 400);
            }

            if (!vistos.Add(componente.IdArticulo))
            {
                throw new ErrorDominio("componente_repetido", "Un artículo figura una sola vez en la receta.", 400);
            }

            if (componente.EsCompuesto)
            {
                throw ErrorDominio.Conflicto("componente_compuesto", "Un compuesto no puede ser componente de otro.");
            }

            if (!componente.EsProducto)
            {
                throw new ErrorDominio("componente_no_es_producto", "Un componente tiene que ser un producto con stock.", 400);
            }

            if (componente.UnidadVenta == UnidadVenta.Importe)
            {
                throw new ErrorDominio("componente_por_importe", "Un artículo por importe no puede ser componente.", 400);
            }

            ExigirComponentePorPeso(unidadDelCompuesto, componente.UnidadVenta);

            if (componente.Cantidad <= 0m || componente.Cantidad > CantidadMaxima
                || !ReglaDeCantidadDeVenta.EsCantidadAdmitida(componente.UnidadVenta, componente.Cantidad))
            {
                throw new ErrorDominio(
                    "componente_cantidad_invalida",
                    "La cantidad de un componente es mayor a cero, entera si se vende por unidad y con hasta 3 decimales si " +
                    "se vende por peso.",
                    400);
            }
        }

        foreach (var concepto in conceptos)
        {
            var nombre = concepto.Nombre?.Trim();

            if (string.IsNullOrEmpty(nombre) || nombre.Length > LargoMaximoDeConcepto)
            {
                throw new ErrorDominio(
                    "concepto_nombre_invalido", $"El concepto necesita un nombre de hasta {LargoMaximoDeConcepto} caracteres.", 400);
            }

            if (concepto.Cantidad <= 0m || concepto.Cantidad > CantidadMaxima
                || decimal.Round(concepto.Cantidad, 3) != concepto.Cantidad)
            {
                throw new ErrorDominio(
                    "concepto_cantidad_invalida", "La cantidad de un concepto es mayor a cero, con hasta 3 decimales.", 400);
            }

            if (concepto.CostoUnitario < 0m || concepto.CostoUnitario > CostoUnitarioMaximo
                || decimal.Round(concepto.CostoUnitario, 2) != concepto.CostoUnitario)
            {
                throw new ErrorDominio(
                    "concepto_costo_invalido", "El costo de un concepto no es negativo y tiene hasta 2 decimales.", 400);
            }
        }
    }

    /// <summary>Vale al cargar la receta y al cambiar la unidad de venta del compuesto. Vendido por peso, el consumo es
    /// cantidad de receta por kilos: un componente por unidad quedaría fraccionado.</summary>
    public static void ExigirComponentePorPeso(UnidadVenta unidadDelCompuesto, UnidadVenta unidadDelComponente)
    {
        if (unidadDelCompuesto == UnidadVenta.Peso && unidadDelComponente != UnidadVenta.Peso)
        {
            throw new ErrorDominio(
                "componente_no_es_por_peso",
                "Un artículo compuesto que se vende por peso solo admite componentes por peso.",
                400);
        }
    }

    /// <summary>Lo que un artículo compuesto no puede ser. Vale tanto al convertirlo como al editarlo.</summary>
    public static void ExigirAtributosDeCompuesto(UnidadVenta unidadVenta, bool controlaLote)
    {
        if (unidadVenta == UnidadVenta.Importe)
        {
            throw ErrorDominio.Conflicto("compuesto_por_importe", "Un artículo compuesto no puede venderse por importe.");
        }

        if (controlaLote)
        {
            throw ErrorDominio.Conflicto("compuesto_con_lote", "Un artículo compuesto no controla lotes.");
        }
    }

    /// <summary>El costo de un compuesto es calculado: no admite costo de lista, descuento ni impuesto interno.</summary>
    public static void ExigirSinCostoCargado(decimal? costoLista, decimal descuentoProveedor, decimal impuestoInterno)
    {
        if (costoLista is not null || descuentoProveedor != 0m || impuestoInterno != 0m)
        {
            throw ErrorDominio.Conflicto(
                "costo_de_compuesto_calculado",
                "El costo de un artículo compuesto se calcula con su receta: no se carga a mano.");
        }
    }

    /// <summary>Suma de cantidad por costo unitario, a 2 decimales. <c>null</c> si algún renglón no tiene costo (nunca una
    /// suma parcial), si no hay renglones o si el resultado no entra en la columna del costo: el recálculo corre dentro
    /// de la transacción de otro escritor y no puede hacerlo fallar.</summary>
    public static decimal? CostoCalculado(IReadOnlyCollection<(decimal Cantidad, decimal? CostoUnitario)> renglones) =>
        SumaDeCostos(renglones) is { } suma && suma <= CostoMaximo ? suma : null;

    /// <summary>La receta tiene todos sus costos y la suma no entra en la columna del costo.</summary>
    public static void ExigirCostoRepresentable(IReadOnlyCollection<(decimal Cantidad, decimal? CostoUnitario)> renglones)
    {
        if (SumaDeCostos(renglones) > CostoMaximo)
        {
            throw new ErrorDominio(
                "costo_de_compuesto_fuera_de_rango", "El costo calculado de la receta es demasiado grande.", 400);
        }
    }

    private static decimal? SumaDeCostos(IReadOnlyCollection<(decimal Cantidad, decimal? CostoUnitario)> renglones)
    {
        if (renglones.Count == 0 || renglones.Any(r => r.CostoUnitario is null))
        {
            return null;
        }

        return Math.Round(renglones.Sum(r => r.Cantidad * r.CostoUnitario!.Value), 2, MidpointRounding.AwayFromZero);
    }

    /// <summary>Cuántas unidades del compuesto alcanza a armar el stock de sus componentes: el mínimo entero entre ellos,
    /// nunca menor a cero. Los conceptos no tienen stock y no cuentan.</summary>
    public static long AlcanzaPara(IReadOnlyCollection<(decimal Cantidad, decimal Stock)> componentes) =>
        componentes.Count == 0
            ? 0
            : (long)Math.Max(0m, componentes.Min(c => Math.Floor(c.Stock / c.Cantidad)));

    /// <summary>Lo que alcanza a armar el conjunto de las sucursales: <see cref="AlcanzaPara"/> en cada una, sumado. Cada
    /// sucursal arma solo con su stock: la que no tiene un componente o lo tiene en negativo aporta cero.</summary>
    public static long AlcanzaSumandoSucursales(
        IReadOnlyCollection<(int IdArticulo, decimal Cantidad)> componentes,
        IEnumerable<IReadOnlyDictionary<int, decimal>> stockPorSucursal) =>
        stockPorSucursal.Sum(stock =>
            AlcanzaPara([.. componentes.Select(c => (c.Cantidad, stock.GetValueOrDefault(c.IdArticulo)))]));
}
