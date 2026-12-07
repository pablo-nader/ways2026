using Ways.Domain.Common;

namespace Ways.Domain.Catalogos;

/// <summary>
/// Registro tipado de las claves de <see cref="Parametro"/> que el sistema conoce (ADR-13):
/// clave, tipo CLR y default declarado. Una fila ausente en <c>parametros</c> devuelve este
/// default documentado en vez de tirar error, y el ABM (etapa 4) va a poder renderizar el
/// editor correcto a partir del tipo declarado.
///
/// Claves de doc 10 §9: tolerancia de pago, adicional de recarga, slots de tickets en
/// espera. La lista es abierta — agregar una clave nueva es agregar una entrada acá, no una
/// migración.
///
/// <c>vuelto_maximo</c> se eliminó del registro (decisión del dueño, 2026-09-16): dejó de ser
/// consumido por cualquier validador desde las PR #205/#211 (reemplazado por la regla de
/// billetes formables, eliminada luego el 2026-11-02), y la migración
/// <c>QuitarVueltoMaximo</c> borró cualquier fila remanente en <c>parametros</c>.
/// </summary>
public sealed record ParametroConocido(
    string Clave, Type TipoClr, string ValorPorDefecto, AlcanceDeParametro Alcance = AlcanceDeParametro.Caja)
{
    public static readonly ParametroConocido ToleranciaPago =
        new("tolerancia_pago", typeof(decimal), "10");

    public static readonly ParametroConocido ImporteAdicionalRecarga =
        new("importe_adicional_recarga", typeof(decimal), "5");

    /// <summary>Importe de la línea "Envío" de una venta con envío.</summary>
    public static readonly ParametroConocido ImporteEnvio =
        new("importe_envio", typeof(decimal), "0");

    public static readonly ParametroConocido SlotsTicketsEspera =
        new("slots_tickets_espera", typeof(int), "10");

    /// <summary>Zona horaria IANA usada para el bucketing de los reportes de gestión
    /// (stage-10): resuelve punto de venta → empresa → default como cualquier otro parámetro.
    /// Es el primer parámetro string-tipado del registro — el default va entre comillas porque
    /// <c>ResolucionDeParametros.Resolver</c> lo devuelve verbatim y los lectores lo
    /// deserializan con <c>JsonSerializer.Deserialize&lt;string&gt;</c>.</summary>
    public static readonly ParametroConocido ZonaHoraria =
        new("zona_horaria", typeof(string), "\"America/Argentina/Buenos_Aires\"", AlcanceDeParametro.Sucursal);

    /// <summary>Porcentaje de comisión del reporte provisional de comisiones (stage-10):
    /// default <c>0</c>, es decir comisiones calculadas pero siempre en cero hasta que un
    /// Admin configure una tasa.</summary>
    public static readonly ParametroConocido ComisionPorcentaje =
        new("comision_porcentaje", typeof(decimal), "0");

    /// <summary>Interruptor del módulo de lotes a nivel empresa (stage-12, design: Interfaces /
    /// Contracts): control efectivo de un artículo es este parámetro AND
    /// <c>articulos.controla_lote</c> (<see cref="Stock.ReglaDeLotes.ControlEfectivo"/>). Sin
    /// migración — mismo patrón que <see cref="ZonaHoraria"/>/<see cref="ComisionPorcentaje"/>
    /// en stage-10.</summary>
    public static readonly ParametroConocido LotesHabilitado =
        new("lotes_habilitado", typeof(bool), "false", AlcanceDeParametro.Sucursal);

    /// <summary>Horizonte de alerta de "próximo a vencer" consumido por el reporte de
    /// vencimientos (stage-12, design decisión 15). Default <c>30</c> días.</summary>
    public static readonly ParametroConocido DiasAlertaVencimiento =
        new("dias_alerta_vencimiento", typeof(int), "30", AlcanceDeParametro.Sucursal);

    /// <summary>Ventana de días que el cálculo de rotación agrega para producir el consumo
    /// diario promedio (stage-13, design decisión 7). Sin migración — mismo patrón que <see
    /// cref="ZonaHoraria"/>/<see cref="ComisionPorcentaje"/> (stage-10) y <see
    /// cref="LotesHabilitado"/>/<see cref="DiasAlertaVencimiento"/> (stage-12). Default
    /// <c>30</c> días.</summary>
    public static readonly ParametroConocido DiasRotacion =
        new("dias_rotacion", typeof(int), "30", AlcanceDeParametro.Sucursal);

    /// <summary>Días de cobertura objetivo que <c>minimoSugerido</c> multiplica sobre el
    /// consumo diario promedio (stage-13, design decisión 1). Nunca se escribe a
    /// <c>stock.minimo</c> automáticamente — solo alimenta la sugerencia. Default <c>7</c>
    /// días.</summary>
    public static readonly ParametroConocido DiasCoberturaObjetivo =
        new("dias_cobertura_objetivo", typeof(int), "7", AlcanceDeParametro.Sucursal);

    /// <summary>Múltiplo al que se redondea el precio sugerido de un artículo
    /// (<see cref="Ways.Domain.Precios.SugeridorDePrecio"/>): con <c>100</c> una sugerencia de 2896 se
    /// propone como 2900. Un valor menor o igual que cero deja la sugerencia sin redondear a múltiplos.
    /// Sin migración — mismo patrón que <see cref="DiasCoberturaObjetivo"/>. Default <c>100</c>.</summary>
    public static readonly ParametroConocido RedondeoSugerenciaPrecio =
        new("redondeo_sugerencia_precio", typeof(decimal), "100");

    /// <summary>Diferencia máxima, en pesos, que el redondeo perdona o absorbe al cerrar en cero una compra con saldo o un
    /// pago con disponible (E4 de pagos y aplicaciones): con <c>500</c>, pagar 1500 una compra de 1503,50 o de 1430,25
    /// no deja saldo. Es del lado de proveedores: no tiene nada que ver con <see cref="ToleranciaPago"/> de las ventas.
    /// Resuelve punto de venta → empresa → default; el punto de venta es el de la compra al cerrarla en cero, y el del
    /// pago (o la empresa, si no tiene) en el ajuste explícito de un pago. Sin migración.</summary>
    public static readonly ParametroConocido ToleranciaRedondeoPagoProveedor =
        new("tolerancia_redondeo_pago_proveedor", typeof(decimal), "500");

    /// <summary>Margen mínimo sobre el costo nominal: ninguna línea de venta se cobra por debajo de
    /// <c>costo × (1 + margen / 100)</c>, sea cual sea la lista, oferta, combo o ajuste manual
    /// (<see cref="Ventas.ReglaDePisoDeCosto"/>). Resuelve punto de venta → empresa → default; no puede ser negativo. Default
    /// <c>10</c>. Sin migración.</summary>
    public static readonly ParametroConocido MargenMinimoCostoPorcentaje =
        new("margen_minimo_costo_porcentaje", typeof(decimal), "10");

    private static readonly IReadOnlyDictionary<string, ParametroConocido> PorClave =
        new[]
        {
            ToleranciaPago, ImporteAdicionalRecarga, ImporteEnvio, SlotsTicketsEspera,
            ZonaHoraria, ComisionPorcentaje, LotesHabilitado, DiasAlertaVencimiento,
            DiasRotacion, DiasCoberturaObjetivo, RedondeoSugerenciaPrecio, ToleranciaRedondeoPagoProveedor,
            MargenMinimoCostoPorcentaje
        }.ToDictionary(p => p.Clave, p => p, StringComparer.OrdinalIgnoreCase);

    /// <summary>Devuelve el registro de <paramref name="clave"/>, o rechaza con un error de
    /// dominio si no es una clave conocida (evita que un typo en el llamador se resuelva
    /// silenciosamente en "ningún valor").</summary>
    public static ParametroConocido Buscar(string clave)
    {
        if (!PorClave.TryGetValue(clave, out var conocido))
        {
            throw new ErrorDominio(
                "parametro_desconocido", $"'{clave}' no es un parámetro conocido.", 400);
        }

        return conocido;
    }
}
