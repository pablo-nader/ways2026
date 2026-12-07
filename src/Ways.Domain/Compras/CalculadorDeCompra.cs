using Ways.Domain.Common;
using Ways.Domain.Precios;

namespace Ways.Domain.Compras;

/// <summary>
/// Una línea de compra tal como llega del request (design: Interfaces/Contracts) — <see
/// cref="Unidades"/>/<see cref="Bultos"/>/<see cref="UnidadesPorBulto"/> son los inputs crudos;
/// <see cref="CalculadorDeCompra.Calcular"/> deriva <c>cantidad</c> a partir de ellos (design
/// decisión 3: ningún endpoint acepta <c>cantidad</c> directamente). Con <see cref="IdArticulo"/>
/// nulo la línea es un concepto: un importe libre con descripción, sin stock, costo ni lote.
/// </summary>
public sealed record LineaDeCompra(
    int Orden, int? IdArticulo, string Descripcion,
    decimal Unidades, decimal? Bultos, decimal? UnidadesPorBulto,
    decimal CostoUnitario, decimal Descuento,
    int IdAlicuotaIva, decimal PorcentajeIva, bool ActualizaCosto, decimal ImpuestoInterno = 0m);

/// <summary>Una línea ya calculada (design: Compra Arithmetic) — <see cref="CostoEfectivo"/> es
/// lo que <c>ServicioDeCompras.ConfirmarAsync</c> escribe en <c>articulos.costo_nominal</c>
/// (design decisión 4); <see cref="PrecioSugerido"/> es la sugerencia vía <see
/// cref="SugeridorDePrecio"/>, nunca aplicada por el cálculo en sí. <see cref="ActualizaCosto"/> es lo que
/// efectivamente se guarda en <c>actualiza_costo</c>: una línea de cantidad negativa nunca actualiza el costo del
/// artículo, aunque el pedido lo pidiera (o lo diera por defecto).</summary>
public sealed record ItemCalculado(
    int Orden, int? IdArticulo, decimal Cantidad, decimal Total,
    decimal CostoEfectivo, decimal? PrecioSugerido, bool ActualizaCosto);

/// <summary>El costo nuevo que una compra confirmada le escribe a un artículo suelto o a toda una familia
/// (<see cref="CalculadorDeCompra.ResolverActualizacionesDeCosto"/>): con <see cref="IdFamilia"/> <c>null</c> es
/// solo para <see cref="IdArticulo"/>; con valor, es para TODOS los miembros vivos de esa familia (doc 10 §3) y
/// <see cref="IdArticulo"/> es el artículo de la línea ganadora.</summary>
public sealed record ActualizacionDeCosto(int? IdFamilia, int IdArticulo, decimal Costo);

/// <summary>El desglose de una alícuota: <see cref="Neto"/> es el neto gravado de esa alícuota e
/// <see cref="Iva"/> el importe que se guarda (el calculado, o el impreso por el proveedor cuando se
/// lo informó). Con precios netos el neto es la suma de los totales de línea; con precios finales
/// es esa suma menos el IVA, de modo que neto + IVA siempre iguala lo tipeado. Exento y no gravado
/// salen con IVA cero.</summary>
public sealed record AlicuotaCalculada(int IdAlicuotaIva, decimal Porcentaje, decimal Neto, decimal Iva);

/// <summary>Resultado completo de <see cref="CalculadorDeCompra.Calcular"/>. <see cref="Alicuotas"/>
/// queda vacío cuando el comprobante no discrimina IVA; <see cref="IvaTotal"/> es entonces
/// <c>null</c> y, si no, la suma de <see cref="AlicuotaCalculada.Iva"/>. <see cref="Total"/> incluye
/// las <see cref="Percepciones"/> tal como las informó el proveedor. Con precios finales,
/// <see cref="Subtotal"/> y <see cref="DescuentoTotal"/> ya traen el IVA y <see cref="Total"/> es
/// <c>subtotal − descuento + impuestos internos + percepciones</c>. <see cref="ImpuestosInternos"/> es la suma de los
/// importes impresos por línea: integra el total fuera de la base del IVA. Una línea puede tener cantidad negativa (una
/// devolución o un ajuste dentro de la misma factura), pero el total del comprobante con líneas nunca queda en cero ni
/// negativo: eso es una nota de crédito.</summary>
public sealed record CompraCalculada(
    decimal Subtotal, decimal DescuentoTotal, decimal? IvaTotal, decimal Total,
    IReadOnlyList<ItemCalculado> Items, IReadOnlyList<AlicuotaCalculada> Alicuotas,
    IReadOnlyList<PercepcionDeCompra> Percepciones, decimal ImpuestosInternos = 0m);

/// <summary>
/// Aritmética de una compra (design: Compra Arithmetic) — pura, sin acceso a base de datos, el
/// único lugar donde estas fórmulas existen (mismo listón que <c>CalculadorDeArqueo</c>/
/// <c>CalculadorDeTotales</c>). <see cref="MidpointRounding.AwayFromZero"/> en cada redondeo,
/// nunca el banker's rounding default de .NET — mismo criterio POS que el resto del proyecto.
/// </summary>
public static class CalculadorDeCompra
{
    /// <summary>Diferencia máxima, en pesos, entre el IVA calculado y el impreso por el proveedor
    /// para una alícuota: absorbe el redondeo por línea contra el redondeo por alícuota sin dejar
    /// pasar un importe que ya no es una diferencia de centavos.</summary>
    public const decimal ToleranciaDeIvaImpreso = 1.00m;

    public const string CodigoDeTotalNoPositivo = "total_de_compra_no_positivo";

    /// <summary>
    /// <paramref name="discriminaIva"/> viene del comprobante (<c>comprobantes_compra.
    /// discrimina_iva</c>), no del tipo; <paramref name="margenes"/> alimenta al
    /// <see cref="SugeridorDePrecio"/> existente, que devuelve <c>null</c> cuando no hay margen
    /// configurado para ese artículo. <paramref name="ivaImpreso"/> es el IVA que el proveedor
    /// imprimió por alícuota (id de alícuota → importe): se acepta si difiere del calculado en
    /// hasta <see cref="ToleranciaDeIvaImpreso"/> y se rechaza con 400 si el comprobante no
    /// discrimina IVA, si nombra una alícuota que no está en las líneas o si se pasa de la
    /// tolerancia — nunca se acepta y se descarta.
    ///
    /// Con <paramref name="preciosIncluyenIva"/> el costo tipeado ya trae el IVA: el total de cada
    /// línea es el precio final, el IVA de cada alícuota se extrae del final de esa alícuota
    /// (<c>round(final × p / (100 + p), 2)</c>, una sola vez por alícuota, igual que con precios
    /// netos) y el neto es el resto, así que neto + IVA suma exactamente lo tipeado. Un IVA impreso
    /// mueve el neto en sentido contrario: el total del comprobante es el que se tipeó. Solo existe
    /// en un comprobante que discrimina IVA (uno que no discrimina ya es un precio final).
    /// <paramref name="percepciones"/> ya viene validada por <see cref="ReglaDePercepciones"/> y se
    /// suma al total tal como la imprimió el proveedor. <paramref name="multiploDeRedondeo"/> es el valor de
    /// <c>redondeo_sugerencia_precio</c> de la empresa de la compra, que el llamador resuelve una sola vez; el
    /// <c>0</c> por defecto deja el precio sugerido sin redondear a múltiplos.
    /// </summary>
    public static CompraCalculada Calcular(
        IReadOnlyList<LineaDeCompra> lineas, bool discriminaIva,
        IReadOnlyDictionary<int, (decimal? MargenGrupo, decimal? MargenProveedor)> margenes,
        IReadOnlyDictionary<int, decimal>? ivaImpreso = null,
        bool preciosIncluyenIva = false,
        IReadOnlyList<PercepcionDeCompra>? percepciones = null,
        decimal multiploDeRedondeo = 0m) =>
        CalcularInterno(
            lineas, discriminaIva, margenes, ivaImpreso, preciosIncluyenIva, percepciones, multiploDeRedondeo,
            exigirTotalPositivo: true);

    /// <summary>Las mismas fórmulas de <see cref="Calcular"/> para una orden de compra: precios netos, IVA discriminado, sin
    /// percepciones ni IVA impreso ni sugerencia de precio. Lo único que cambia es que un total en cero no se rechaza: una
    /// orden puede pedir solo mercadería de bonificación o sin cotizar, y su total estimado en cero es un dato, no un error.</summary>
    public static CompraCalculada CalcularEstimado(IReadOnlyList<LineaDeCompra> lineas) =>
        CalcularInterno(
            lineas, discriminaIva: true, new Dictionary<int, (decimal?, decimal?)>(), ivaImpreso: null,
            preciosIncluyenIva: false, percepciones: null, multiploDeRedondeo: 0m, exigirTotalPositivo: false);

    /// <summary>Cantidad de una línea: <c>unidades + bultos × unidadesPorBulto</c>, a tres decimales. Es la única derivación de
    /// la cantidad: compras y órdenes de compra la comparten.</summary>
    public static decimal CantidadDeLinea(decimal unidades, decimal? bultos, decimal? unidadesPorBulto) =>
        Redondear(unidades + (bultos ?? 0m) * (unidadesPorBulto ?? 0m), 3);

    private static CompraCalculada CalcularInterno(
        IReadOnlyList<LineaDeCompra> lineas, bool discriminaIva,
        IReadOnlyDictionary<int, (decimal? MargenGrupo, decimal? MargenProveedor)> margenes,
        IReadOnlyDictionary<int, decimal>? ivaImpreso,
        bool preciosIncluyenIva,
        IReadOnlyList<PercepcionDeCompra>? percepciones,
        decimal multiploDeRedondeo,
        bool exigirTotalPositivo)
    {
        if (!discriminaIva && ivaImpreso is { Count: > 0 })
        {
            throw new ErrorDominio(
                "iva_impreso_sin_discriminar",
                "El IVA impreso solo puede informarse en un comprobante que discrimina IVA.",
                400);
        }

        if (preciosIncluyenIva && !discriminaIva)
        {
            throw new ErrorDominio(
                "precios_incluyen_iva_sin_discriminar",
                "Los precios con IVA incluido solo se informan en un comprobante que discrimina IVA.",
                400);
        }

        var items = new List<ItemCalculado>(lineas.Count);
        var subtotal = 0m;
        var descuentoTotal = 0m;
        var impuestosInternos = 0m;

        // Neto por alícuota con precios netos; precio final por alícuota con IVA incluido. El
        // segundo componente se llama Monto porque su significado depende de la modalidad
        // (ver ArmarAlicuotas).
        var montoPorAlicuota = new SortedDictionary<int, (decimal Porcentaje, decimal Monto)>();

        foreach (var linea in lineas)
        {
            if (linea.IdArticulo is null)
            {
                ValidarLineaDeConcepto(linea);
            }

            var cantidad = CantidadDeLinea(linea.Unidades, linea.Bultos, linea.UnidadesPorBulto);

            if (cantidad == 0m)
            {
                throw new ErrorDominio(
                    "cantidad_de_item_invalida", "La cantidad de un ítem de compra tiene que ser distinta de cero.", 400);
            }

            var esLineaNegativa = cantidad < 0m;

            if (linea.CostoUnitario < 0m)
            {
                throw new ErrorDominio(
                    "costo_de_item_invalido", "El costo unitario de un ítem de compra no puede ser negativo.", 400);
            }

            if (linea.Descuento < 0m)
            {
                throw new ErrorDominio(
                    "importes_de_item_invalidos", "El descuento de un ítem de compra no puede ser negativo.", 400);
            }

            if (linea.ImpuestoInterno < 0m)
            {
                throw new ErrorDominio(
                    "impuesto_interno_invalido", "El impuesto interno de un ítem de compra no puede ser negativo.", 400);
            }

            if (decimal.Round(linea.ImpuestoInterno, 2) != linea.ImpuestoInterno)
            {
                throw new ErrorDominio(
                    "impuesto_interno_invalido",
                    "El impuesto interno de un ítem de compra admite como máximo dos decimales.",
                    400);
            }

            if (esLineaNegativa && linea.ImpuestoInterno != 0m)
            {
                throw new ErrorDominio(
                    "impuesto_interno_invalido",
                    "Una línea con cantidad negativa no admite impuesto interno.",
                    400);
            }

            if (linea.ImpuestoInterno > 0m && !discriminaIva)
            {
                throw new ErrorDominio(
                    "impuesto_interno_sin_discriminar",
                    "Los impuestos internos solo pueden informarse en un comprobante que discrimina IVA.",
                    400);
            }

            var bruto = Redondear(cantidad * linea.CostoUnitario, 2);

            // Un descuento sobre una línea negativa no tiene un sentido que el sistema pueda fijar sin adivinar (¿achica
            // lo devuelto o lo agranda?): se rechaza en vez de interpretarlo.
            if (esLineaNegativa && linea.Descuento != 0m)
            {
                throw new ErrorDominio(
                    "descuento_de_item_invalido", "Una línea con cantidad negativa no admite descuento.", 400);
            }

            if (!esLineaNegativa && linea.Descuento > bruto)
            {
                throw new ErrorDominio(
                    "descuento_de_item_invalido", "El descuento de un ítem no puede superar su importe bruto.", 400);
            }

            var total = bruto - linea.Descuento;

            if (discriminaIva)
            {
                montoPorAlicuota[linea.IdAlicuotaIva] = montoPorAlicuota.TryGetValue(linea.IdAlicuotaIva, out var acumulado)
                    ? (acumulado.Porcentaje, acumulado.Monto + total)
                    : (linea.PorcentajeIva, total);
            }

            var costoEfectivo = CalcularCostoEfectivo(
                total, cantidad, linea.PorcentajeIva, discriminaIva, preciosIncluyenIva, linea.ImpuestoInterno);

            // Una línea negativa saca mercadería: no sugiere precio ni actualiza el costo del artículo.
            var actualizaCosto = linea.ActualizaCosto && !esLineaNegativa;
            decimal? precioSugerido = null;
            if (linea.IdArticulo is { } idArticulo && !esLineaNegativa)
            {
                var (margenGrupo, margenProveedor) = margenes.TryGetValue(idArticulo, out var margen)
                    ? margen
                    : (null, null);
                precioSugerido = SugeridorDePrecio.Sugerir(costoEfectivo, margenGrupo, margenProveedor, multiploDeRedondeo);
            }

            items.Add(new ItemCalculado(
                linea.Orden, linea.IdArticulo, cantidad, total, costoEfectivo, precioSugerido, actualizaCosto));

            subtotal += bruto;
            descuentoTotal += linea.Descuento;
            impuestosInternos += linea.ImpuestoInterno;
        }

        var alicuotas = ArmarAlicuotas(montoPorAlicuota, ivaImpreso, preciosIncluyenIva);
        var ivaTotal = discriminaIva ? alicuotas.Sum(a => a.Iva) : (decimal?)null;
        var percepcionesDelComprobante = percepciones ?? [];

        // Con precios finales el IVA ya está dentro de subtotal − descuento: sumarlo de nuevo lo
        // contaría dos veces.
        var montoSinPercepciones = preciosIncluyenIva
            ? subtotal - descuentoTotal
            : subtotal - descuentoTotal + (ivaTotal ?? 0m);
        var totalComprobante = montoSinPercepciones + impuestosInternos + percepcionesDelComprobante.Sum(p => p.Importe);

        // Sin líneas es un borrador vacío (no se puede confirmar); con líneas, una compra nunca queda en cero ni en
        // negativo: para eso existe la nota de crédito. Rige igual para una nota, que se guarda en positivo.
        if (exigirTotalPositivo && items.Count > 0 && totalComprobante <= 0m)
        {
            throw new ErrorDominio(
                CodigoDeTotalNoPositivo,
                "El total de la compra tiene que ser mayor a cero. Para un total negativo cargá una nota de crédito.",
                400);
        }

        return new CompraCalculada(
            subtotal, descuentoTotal, ivaTotal, totalComprobante, items, alicuotas, percepcionesDelComprobante,
            impuestosInternos);
    }

    /// <summary>IVA por alícuota redondeado una sola vez — la convención de una factura —, y después
    /// el override del impreso con su tolerancia. Con precios netos se calcula sobre el neto; con
    /// precios finales se extrae del final de la alícuota y el neto es el resto.</summary>
    private static List<AlicuotaCalculada> ArmarAlicuotas(
        SortedDictionary<int, (decimal Porcentaje, decimal Monto)> montoPorAlicuota,
        IReadOnlyDictionary<int, decimal>? ivaImpreso,
        bool preciosIncluyenIva)
    {
        foreach (var idImpreso in ivaImpreso?.Keys ?? Enumerable.Empty<int>())
        {
            if (!montoPorAlicuota.ContainsKey(idImpreso))
            {
                throw new ErrorDominio(
                    "iva_impreso_alicuota_desconocida",
                    $"La alícuota {idImpreso} no figura en las líneas del comprobante.",
                    400);
            }
        }

        var alicuotas = new List<AlicuotaCalculada>(montoPorAlicuota.Count);

        foreach (var (idAlicuota, (porcentaje, monto)) in montoPorAlicuota)
        {
            var calculado = preciosIncluyenIva
                ? Redondear(monto * porcentaje / (100m + porcentaje), 2)
                : Redondear(monto * porcentaje / 100m, 2);
            var iva = calculado;

            if (ivaImpreso is not null && ivaImpreso.TryGetValue(idAlicuota, out var impreso))
            {
                if (porcentaje == 0m && impreso != 0m)
                {
                    throw new ErrorDominio(
                        "iva_impreso_en_alicuota_sin_iva",
                        $"La alícuota {idAlicuota} es de 0% (exento, no gravado o 0%): su IVA solo puede ser 0.",
                        400);
                }

                // El IVA impreso tiene el signo del monto de su alícuota: una alícuota con más líneas negativas que
                // positivas tiene un neto y un IVA negativos.
                if ((monto >= 0m ? impreso < 0m : impreso > 0m) || Math.Abs(impreso - calculado) > ToleranciaDeIvaImpreso)
                {
                    throw new ErrorDominio(
                        "iva_impreso_fuera_de_tolerancia",
                        $"El IVA impreso ({impreso:0.00}) difiere del calculado ({calculado:0.00}) en más de " +
                        $"{ToleranciaDeIvaImpreso:0.00}.",
                        400);
                }

                iva = Redondear(impreso, 2);
            }

            var neto = preciosIncluyenIva ? monto - iva : monto;

            if (monto >= 0m ? neto < 0m : neto > 0m)
            {
                throw new ErrorDominio(
                    "iva_impreso_fuera_de_tolerancia",
                    $"El IVA impreso ({iva:0.00}) deja un neto negativo en la alícuota {idAlicuota}.",
                    400);
            }

            alicuotas.Add(new AlicuotaCalculada(idAlicuota, porcentaje, neto, iva));
        }

        return alicuotas;
    }

    /// <summary>Un concepto no mueve stock ni toca <c>articulos.costo_nominal</c>, así que no admite
    /// los inputs que solo tienen sentido para un artículo. Se rechaza en vez de ignorarlo: aceptar
    /// y descartar <c>bultos</c> o <c>actualizaCosto</c> mentiría sobre lo que se guardó.</summary>
    private static void ValidarLineaDeConcepto(LineaDeCompra linea)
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

        if (linea.ImpuestoInterno != 0m)
        {
            throw new ErrorDominio(
                "concepto_con_impuesto_interno", "Una línea por concepto no admite impuestos internos.", 400);
        }

        if (linea.ActualizaCosto)
        {
            throw new ErrorDominio(
                "concepto_actualiza_costo", "Una línea por concepto no puede actualizar el costo de un artículo.", 400);
        }
    }

    /// <summary>Deriva <c>costoEfectivo</c> directo de los valores YA persistidos de un item
    /// (<c>total</c>/<c>cantidad</c>/<c>porcentaje_iva</c>) — usado por
    /// <c>ServicioDeCompras.ConfirmarAsync</c>, que no vuelve a pasar por <see cref="Calcular"/>
    /// (evita re-derivar <c>cantidad</c> desde <c>unidades</c>/<c>bultos</c> una segunda vez).
    /// Misma fórmula que <see cref="Calcular"/> (design: Compra Arithmetic), aplicada al dato ya
    /// congelado en la fila. <paramref name="preciosIncluyenIva"/> es el del comprobante: con
    /// precios finales el <c>total</c> de la fila ya trae el IVA.</summary>
    public static decimal CalcularCostoEfectivoDesdeItem(
        decimal total, decimal cantidad, decimal porcentajeIva, bool discriminaIva, bool preciosIncluyenIva = false,
        decimal impuestoInterno = 0m) =>
        CalcularCostoEfectivo(total, cantidad, porcentajeIva, discriminaIva, preciosIncluyenIva, impuestoInterno);

    /// <summary>Con IVA y el impuesto interno de la línea, que va aparte de la base del IVA y se suma entero.</summary>
    private static decimal CalcularCostoEfectivo(
        decimal total, decimal cantidad, decimal porcentajeIva, bool discriminaIva, bool preciosIncluyenIva,
        decimal impuestoInterno) =>
        discriminaIva && !preciosIncluyenIva
            ? Redondear((total * (1 + porcentajeIva / 100m) + impuestoInterno) / cantidad, 2)
            : Redondear((total + impuestoInterno) / cantidad, 2);

    /// <summary>Si la línea cuenta para escribir <c>articulos.costo_nominal</c> (design decisión 4, el guard
    /// anti-bonificación): tiene artículo, pide actualizar el costo y su costo unitario es positivo, y su costo
    /// EFECTIVO también lo es. Una línea con costo unitario positivo y un descuento que iguala a su importe bruto
    /// deja un costo efectivo de cero —una bonificación total—: escribirlo pondría en cero el costo del artículo
    /// o, con familias, el de todos sus miembros.</summary>
    public static bool ActualizaElCosto(
        (int Orden, int? IdArticulo, bool ActualizaCosto, decimal CostoUnitario, decimal CostoEfectivo) item) =>
        item.IdArticulo is not null && item.ActualizaCosto && item.CostoUnitario > 0m && item.CostoEfectivo > 0m;

    /// <summary>Design: Compra Arithmetic — "dos líneas del mismo artículo... el costo_nominal se
    /// deduplica en memoria con el mayor orden ganando, así que se emite exactamente un UPDATE
    /// por artículo". Filtra con <see cref="ActualizaElCosto"/> antes de dedupear. Un concepto (sin artículo)
    /// nunca entra.
    ///
    /// <para>Con familias (doc 10 §3) el dedupe es por FAMILIA: los artículos de una misma familia son
    /// idénticos en <c>costo_nominal</c>, así que de todas las líneas filtradas de una familia gana la de
    /// mayor orden y su costo es el de TODOS los miembros vivos. Un artículo sin familia conserva el dedupe
    /// por artículo. <paramref name="familiaPorArticulo"/> da la familia de cada artículo que es miembro
    /// (una clave ausente es un artículo suelto) y tiene que salir de una lectura bajo el lock de membresía.
    /// El resultado trae, por cada ganador, la familia (<c>null</c> ⇒ solo ese artículo) y el artículo de
    /// su línea, ascendentes por ese artículo; expandir una familia a sus miembros es del llamador, que es
    /// quien los bloquea.</para></summary>
    public static IReadOnlyList<ActualizacionDeCosto> ResolverActualizacionesDeCosto(
        IReadOnlyList<(int Orden, int? IdArticulo, bool ActualizaCosto, decimal CostoUnitario, decimal CostoEfectivo)> items,
        IReadOnlyDictionary<int, int> familiaPorArticulo)
    {
        var ganador = new Dictionary<(int? IdFamilia, int? IdArticulo), (int Orden, int IdArticulo, decimal Costo)>();

        foreach (var item in items)
        {
            if (!ActualizaElCosto(item) || item.IdArticulo is not { } idArticulo)
            {
                continue;
            }

            var clave = familiaPorArticulo.TryGetValue(idArticulo, out var idFamilia)
                ? (IdFamilia: (int?)idFamilia, IdArticulo: (int?)null)
                : (IdFamilia: null, IdArticulo: idArticulo);

            if (!ganador.TryGetValue(clave, out var actual) || item.Orden > actual.Orden)
            {
                ganador[clave] = (item.Orden, idArticulo, item.CostoEfectivo);
            }
        }

        return
        [
            .. ganador
                .OrderBy(kv => kv.Value.IdArticulo)
                .Select(kv => new ActualizacionDeCosto(kv.Key.IdFamilia, kv.Value.IdArticulo, kv.Value.Costo))
        ];
    }

    /// <summary>Qué líneas con precio sugerido NO se aplican por separado cuando la compra se aplica a una
    /// lista (doc 10 §3): aplicar el precio sugerido de un artículo que es miembro de una familia lo aplica a
    /// toda la familia, así que de las líneas de una misma familia solo se aplica la de MAYOR orden y las demás
    /// quedan superadas por ella. Las líneas de artículos sueltos nunca quedan superadas: cada una se aplica.
    /// <paramref name="familiaPorArticulo"/> da la familia de cada artículo que es miembro (una clave ausente es
    /// un artículo suelto). El resultado mapea el orden de cada línea superada al de la línea que la supera; una
    /// línea que se aplica no figura.</summary>
    public static IReadOnlyDictionary<int, int> ResolverLineasSuperadasDePrecio(
        IReadOnlyList<(int Orden, int IdArticulo)> lineas, IReadOnlyDictionary<int, int> familiaPorArticulo)
    {
        var superadas = new Dictionary<int, int>();

        foreach (var familia in lineas
            .Where(l => familiaPorArticulo.ContainsKey(l.IdArticulo))
            .GroupBy(l => familiaPorArticulo[l.IdArticulo]))
        {
            var ganadora = familia.Max(l => l.Orden);

            foreach (var linea in familia.Where(l => l.Orden != ganadora))
            {
                superadas[linea.Orden] = ganadora;
            }
        }

        return superadas;
    }

    private static decimal Redondear(decimal valor, int decimales) =>
        Math.Round(valor, decimales, MidpointRounding.AwayFromZero);
}
