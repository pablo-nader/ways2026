using Ways.Domain.Common;

namespace Ways.Domain.Compras;

/// <summary>Una línea de orden de compra tal como la pide el cliente. <see cref="IdArticulo"/> nulo es una línea por
/// concepto: descripción libre, sin stock ni costo del artículo y sin cobertura. <see cref="Unidades"/>,
/// <see cref="Bultos"/> y <see cref="UnidadesPorBulto"/> son los inputs de la cantidad, igual que en una compra.
/// <see cref="CostoUnitarioEstimado"/> va SIN IVA y <c>null</c> es "no cotizado".</summary>
public sealed record LineaDeOrden(
    int Orden, int? IdArticulo, string Descripcion, decimal Unidades, decimal? Bultos, decimal? UnidadesPorBulto,
    decimal? CostoUnitarioEstimado, decimal DescuentoPorcentaje, int IdAlicuotaIva, decimal PorcentajeIva);

/// <summary>Una línea ya calculada. <see cref="Cantidad"/> está en unidades (un bulto ya se multiplicó). Con la línea
/// cotizada: <see cref="Total"/> es el neto sin IVA después del descuento, <see cref="CostoNeto"/> el costo unitario
/// efectivo sin IVA (<c>Total / Cantidad</c>) y <see cref="TotalConIva"/> el total con el IVA de su alícuota. Sin cotizar
/// los tres son <c>null</c>.</summary>
public sealed record LineaDeOrdenCalculada(
    int Orden, int? IdArticulo, decimal Cantidad, decimal PorcentajeIva,
    decimal? CostoNeto, decimal? Total, decimal? TotalConIva);

/// <summary>Resultado de <see cref="CalculadorDeOrdenDeCompra.Calcular"/>. <see cref="Neto"/> es la suma de los totales de
/// línea (sin IVA, con descuento), <see cref="Iva"/> el IVA por alícuota (redondeado una vez por alícuota, como una
/// factura) y <see cref="Total"/> la suma de ambos. Los tres son <c>null</c> cuando ninguna línea está cotizada.</summary>
public sealed record OrdenCalculada(
    IReadOnlyList<LineaDeOrdenCalculada> Lineas, decimal? Neto, decimal? Iva, decimal? Total);

/// <summary>Lo recibido de un artículo contra la orden: unidades netas (nunca negativas) y su costo real unitario SIN IVA,
/// <c>null</c> cuando no se recibió nada.</summary>
public sealed record RecepcionDeArticulo(decimal Cantidad, decimal? CostoRealSinIva);

/// <summary>Una línea de compra confirmada ligada a la orden, tal como quedó guardada.</summary>
public sealed record LineaRecibida(
    decimal Total, decimal Cantidad, decimal PorcentajeIva, bool DiscriminaIva, bool PreciosIncluyenIva);

/// <summary>La cobertura de una línea de la orden. Todo es <c>null</c> en una línea por concepto: no se recibe contra
/// stock. <see cref="Faltante"/> nunca es negativo. Los importes van CON IVA (el de la alícuota de la línea de la orden),
/// la misma base del total estimado.</summary>
public sealed record LineaCubierta(
    int Orden, decimal? Recibida, decimal? Faltante, decimal? CostoReal, decimal? Desvio,
    decimal? ImporteRecibido, decimal? ImporteRecibidoEstimado, decimal? ImporteFaltante);

/// <summary>Totales de la recepción sobre la misma base (con IVA) que el total estimado: <see cref="Faltante"/> cierra al
/// centavo contra él (ver <see cref="CalculadorDeOrdenDeCompra.Totalizar"/>). <see cref="Desvio"/> compara lo
/// recibido a costo real contra esas mismas unidades al costo estimado: <c>null</c> cuando no hay nada comparable.</summary>
public sealed record TotalesDeRecepcion(
    decimal? Recibido, decimal? Faltante, decimal FaltanteUnidades, decimal? Desvio);

/// <summary>
/// Aritmética de la orden de compra, pura y sin base de datos. No tiene fórmulas propias de importes: arma líneas de
/// compra y las calcula con <see cref="CalculadorDeCompra"/>. Lo propio de la orden es el descuento en porcentaje, el
/// reparto de lo recibido entre las líneas de un artículo y el desvío contra el costo estimado.
/// </summary>
public static class CalculadorDeOrdenDeCompra
{
    /// <summary>Valida y calcula las líneas de una orden. Las líneas sin cotizar tienen cantidad pero ningún importe; las
    /// cotizadas pasan por <see cref="CalculadorDeCompra.CalcularEstimado"/>, que es la misma aritmética de una compra con
    /// IVA discriminado y precios netos. El descuento llega en porcentaje y se convierte al importe que esa aritmética
    /// espera: <c>round(round(cantidad × costo, 2) × porcentaje / 100, 2)</c>.</summary>
    public static OrdenCalculada Calcular(IReadOnlyList<LineaDeOrden> lineas)
    {
        var cantidades = new Dictionary<int, decimal>(lineas.Count);
        var paraCalcular = new List<LineaDeCompra>(lineas.Count);

        foreach (var linea in lineas)
        {
            var cantidad = ValidarLinea(linea);
            cantidades[linea.Orden] = cantidad;

            if (linea.CostoUnitarioEstimado is { } costo)
            {
                var bruto = Redondear(cantidad * costo, 2);
                var descuento = Redondear(bruto * linea.DescuentoPorcentaje / 100m, 2);

                paraCalcular.Add(new LineaDeCompra(
                    linea.Orden, linea.IdArticulo, linea.Descripcion, linea.Unidades, linea.Bultos, linea.UnidadesPorBulto,
                    costo, descuento, linea.IdAlicuotaIva, linea.PorcentajeIva, ActualizaCosto: false));
            }
        }

        var calculada = CalculadorDeCompra.CalcularEstimado(paraCalcular);
        var totalPorOrden = calculada.Items.ToDictionary(i => i.Orden, i => i.Total);

        var resultado = lineas
            .Select(l =>
            {
                var cantidad = cantidades[l.Orden];
                if (!totalPorOrden.TryGetValue(l.Orden, out var total))
                {
                    return new LineaDeOrdenCalculada(l.Orden, l.IdArticulo, cantidad, l.PorcentajeIva, null, null, null);
                }

                return new LineaDeOrdenCalculada(
                    l.Orden, l.IdArticulo, cantidad, l.PorcentajeIva,
                    Redondear(total / cantidad, 4), total, Redondear(total * (1m + l.PorcentajeIva / 100m), 2));
            })
            .ToList();

        return paraCalcular.Count == 0
            ? new OrdenCalculada(resultado, null, null, null)
            : new OrdenCalculada(
                resultado, calculada.Subtotal - calculada.DescuentoTotal, calculada.IvaTotal, calculada.Total);
    }

    private static decimal ValidarLinea(LineaDeOrden linea)
    {
        if (linea.IdArticulo is null)
        {
            if (string.IsNullOrWhiteSpace(linea.Descripcion))
            {
                throw new ErrorDominio(
                    "concepto_sin_descripcion", "Una línea por concepto necesita una descripción.", 400);
            }

            if (linea.Bultos is not null || linea.UnidadesPorBulto is not null)
            {
                throw new ErrorDominio(
                    "concepto_con_bultos", "Una línea por concepto no admite bultos ni unidades por bulto.", 400);
            }
        }

        if (linea.Unidades < 0m || linea.Bultos < 0m || linea.UnidadesPorBulto < 0m)
        {
            throw new ErrorDominio(
                "cantidad_de_item_invalida", "Las unidades, los bultos y las unidades por bulto no pueden ser negativos.", 400);
        }

        // Lo que se calcula tiene que ser exactamente lo que se guarda: un valor con más decimales que su columna se
        // redondearía al persistir y la respuesta de escritura difería de las lecturas; uno fuera de rango es un 22003.
        if (!EntraEnLaColumna(linea.Unidades, DecimalesDeCantidad, LimiteDeCantidad)
            || !EntraEnLaColumna(linea.Bultos, DecimalesDeBultos, LimiteDeBultos)
            || !EntraEnLaColumna(linea.UnidadesPorBulto, DecimalesDeBultos, LimiteDeBultos))
        {
            throw new ErrorDominio(
                "cantidad_de_item_invalida",
                "Las unidades admiten hasta 3 decimales y menos de mil millones; los bultos y las unidades por bulto, hasta 2 decimales y menos de cien millones.",
                400);
        }

        var cantidadExacta = linea.Unidades + (linea.Bultos ?? 0m) * (linea.UnidadesPorBulto ?? 0m);
        if (!EntraEnLaColumna(cantidadExacta, DecimalesDeCantidad, LimiteDeCantidad))
        {
            throw new ErrorDominio(
                "cantidad_de_item_invalida",
                "La cantidad total de un ítem (unidades más bultos por unidades por bulto) admite hasta 3 decimales y menos de mil millones.",
                400);
        }

        var cantidad = CalculadorDeCompra.CantidadDeLinea(linea.Unidades, linea.Bultos, linea.UnidadesPorBulto);
        if (cantidad <= 0m)
        {
            throw new ErrorDominio(
                "cantidad_de_item_invalida", "La cantidad pedida de un ítem tiene que ser mayor a cero.", 400);
        }

        if (linea.DescuentoPorcentaje is < 0m or > 100m || !EntraEnLaColumna(linea.DescuentoPorcentaje, 2, 1_000m))
        {
            throw new ErrorDominio(
                "descuento_de_item_invalido",
                "El descuento de un ítem tiene que estar entre 0 y 100 por ciento, con hasta 2 decimales.", 400);
        }

        if (linea.CostoUnitarioEstimado < 0m || !EntraEnLaColumna(linea.CostoUnitarioEstimado, 4, 10_000_000_000m))
        {
            throw new ErrorDominio(
                "costo_de_item_invalido",
                "El costo estimado de un ítem no puede ser negativo ni tener más de 4 decimales.", 400);
        }

        return cantidad;
    }

    private const int DecimalesDeCantidad = 3;
    private const decimal LimiteDeCantidad = 1_000_000_000m;
    private const int DecimalesDeBultos = 2;
    private const decimal LimiteDeBultos = 100_000_000m;

    private static bool EntraEnLaColumna(decimal? valor, int decimales, decimal limiteExclusivo) =>
        valor is not { } v || (Math.Round(v, decimales) == v && Math.Abs(v) < limiteExclusivo);

    /// <summary>Agrupa las líneas de compra confirmadas de UN artículo. El costo real es sin IVA: un total que ya lo trae
    /// (comprobante que no discrimina IVA, o con precios finales) se divide por <c>1 + alícuota</c>; uno con IVA discriminado
    /// y precios netos ya es neto. Los impuestos internos no entran: una orden no los estima. Un neto recibido en cero o
    /// negativo (devoluciones dentro de la misma factura) no cuenta como recibido y no tiene costo.</summary>
    public static RecepcionDeArticulo AgruparRecepcion(IEnumerable<LineaRecibida> lineas)
    {
        var cantidad = 0m;
        var totalSinIva = 0m;

        foreach (var linea in lineas)
        {
            cantidad += linea.Cantidad;
            totalSinIva += linea.DiscriminaIva && !linea.PreciosIncluyenIva
                ? linea.Total
                : Redondear(linea.Total / (1m + linea.PorcentajeIva / 100m), 2);
        }

        return cantidad > 0m
            ? new RecepcionDeArticulo(cantidad, Redondear(totalSinIva / cantidad, 4))
            : new RecepcionDeArticulo(0m, null);
    }

    /// <summary>Reparte lo recibido de cada artículo entre sus líneas, en el orden de la orden: la primera se cubre antes que
    /// la segunda. Lo recibido de más no agranda a ninguna línea ni genera faltante negativo. La cobertura se mide por
    /// artículo (la misma regla que la proyección del estado), así que este reparto es la forma de mostrarla por línea.</summary>
    public static IReadOnlyList<LineaCubierta> Cubrir(
        IReadOnlyList<LineaDeOrdenCalculada> lineas, IReadOnlyDictionary<int, RecepcionDeArticulo> recepcionPorArticulo)
    {
        var restante = recepcionPorArticulo.ToDictionary(r => r.Key, r => r.Value.Cantidad);
        var cubiertas = new Dictionary<int, LineaCubierta>(lineas.Count);

        foreach (var linea in lineas.OrderBy(l => l.Orden))
        {
            if (linea.IdArticulo is not { } idArticulo)
            {
                cubiertas[linea.Orden] = new LineaCubierta(linea.Orden, null, null, null, null, null, null, null);
                continue;
            }

            var disponible = restante.GetValueOrDefault(idArticulo);
            var recibida = Math.Min(linea.Cantidad, disponible);
            restante[idArticulo] = disponible - recibida;
            var faltante = linea.Cantidad - recibida;

            var costoReal = recibida > 0m && recepcionPorArticulo.TryGetValue(idArticulo, out var recepcion)
                ? recepcion.CostoRealSinIva
                : null;

            cubiertas[linea.Orden] = new LineaCubierta(
                linea.Orden, recibida, faltante, costoReal, DesvioPorcentual(linea.CostoNeto, costoReal),
                costoReal is { } c ? Redondear(recibida * c * (1m + linea.PorcentajeIva / 100m), 2) : null,
                recibida > 0m ? Proporcion(linea.TotalConIva, recibida, linea.Cantidad) : null,
                Proporcion(linea.TotalConIva, faltante, linea.Cantidad));
        }

        return lineas.Select(l => cubiertas[l.Orden]).ToList();
    }

    private static decimal? Proporcion(decimal? totalConIva, decimal parte, decimal cantidad) =>
        totalConIva is not { } total ? null
        : parte == cantidad ? total
        : Redondear(total * parte / cantidad, 2);

    /// <summary>Totales de la recepción. El faltante en importe se arma sobre el MISMO total estimado del encabezado
    /// (<paramref name="totalEstimado"/>, con el IVA redondeado una vez por alícuota) y no sumando los faltantes de cada línea,
    /// que redondean su IVA por separado y no cierran al centavo contra ese total. Pendiente: la orden entera, líneas por
    /// concepto incluidas, igual al total estimado. Parcial: el total estimado menos el valor, a costo estimado, de lo recibido de
    /// las líneas de artículo (las líneas por concepto siguen faltando hasta que la orden queda recibida), sin bajar de cero.
    /// Recibida y anulada: 0, nada se espera. Sin total estimado (ninguna línea cotizada) el importe faltante es <c>null</c>.</summary>
    public static TotalesDeRecepcion Totalizar(
        IReadOnlyList<LineaCubierta> lineas, EstadoOrdenCompra estado, decimal? totalEstimado)
    {
        var conRecibido = lineas.Where(l => l.ImporteRecibido is not null).ToList();
        var comparables = conRecibido.Where(l => l.ImporteRecibidoEstimado is not null).ToList();

        var estimadoDeLoRecibido = comparables.Sum(l => l.ImporteRecibidoEstimado!.Value);
        decimal? desvio = comparables.Count > 0 && estimadoDeLoRecibido != 0m
            ? Redondear((comparables.Sum(l => l.ImporteRecibido!.Value) - estimadoDeLoRecibido) / estimadoDeLoRecibido * 100m, 2)
            : null;

        return new TotalesDeRecepcion(
            conRecibido.Count > 0 ? conRecibido.Sum(l => l.ImporteRecibido!.Value) : null,
            FaltanteEnImporte(lineas, estado, totalEstimado),
            lineas.Sum(l => l.Faltante ?? 0m),
            desvio);
    }

    private static decimal? FaltanteEnImporte(
        IReadOnlyList<LineaCubierta> lineas, EstadoOrdenCompra estado, decimal? totalEstimado)
    {
        if (totalEstimado is not { } total)
        {
            return null;
        }

        return estado switch
        {
            EstadoOrdenCompra.Pendiente => total,
            EstadoOrdenCompra.Parcial => Math.Max(total - lineas.Sum(l => l.ImporteRecibidoEstimado ?? 0m), 0m),
            _ => 0m
        };
    }

    /// <summary>Una orden está atrasada cuando sigue pendiente y su fecha esperada ya pasó: vence al terminar el día de esa
    /// fecha. <paramref name="hoy"/> es la fecha de calendario en la zona del punto de venta, no la fecha UTC.</summary>
    public static bool EstaAtrasada(EstadoOrdenCompra estado, DateOnly? fechaEsperada, DateOnly hoy) =>
        estado is EstadoOrdenCompra.Pendiente && fechaEsperada is { } esperada && esperada < hoy;

    /// <summary>Porcentaje del costo real sobre el estimado, a dos decimales. <c>null</c> cuando falta un lado o el estimado
    /// es cero: nunca cero, porque "no comparable" no es "sin desvío".</summary>
    public static decimal? DesvioPorcentual(decimal? costoEstimado, decimal? costoReal) =>
        costoEstimado is { } estimado && estimado != 0m && costoReal is { } real
            ? Redondear((real - estimado) / estimado * 100m, 2)
            : null;

    private static decimal Redondear(decimal valor, int decimales) =>
        Math.Round(valor, decimales, MidpointRounding.AwayFromZero);
}
