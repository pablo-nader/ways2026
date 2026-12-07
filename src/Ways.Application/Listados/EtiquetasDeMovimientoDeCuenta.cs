using Ways.Domain.CuentaCorriente;
using Ways.Domain.Plantel;

namespace Ways.Application.Listados;

/// <summary>Etiquetas en español de la columna Tipo de los libros de cuenta, con las que los listados ordenan (se
/// ordena por lo que la pantalla muestra). Espejo de <c>etiquetaDeTipoDeMovimiento</c> (proveedores) y
/// <c>etiquetaDeTipo</c> (personal) en <c>Ways.Web</c>; <c>EtiquetasDeMovimientoDeCuentaTests</c> (backend) y
/// <c>ordenDeCajaYCuentas.test.ts</c> (web, bloque de etiquetas de la columna Tipo) fijan la misma lista literal.</summary>
public static class EtiquetasDeMovimientoDeCuenta
{
    public const string AjusteManual = "Ajuste manual";
    public const string ContramovimientoDeAnulacion = "Contramov. de anulación";
    public const string NotaDeCredito = "Nota de crédito";

    /// <summary>Un ajuste del libro de proveedores se rotula según tenga o no comprobante (ver
    /// <see cref="ContramovimientoDeAnulacion"/>); su entrada acá es la de un ajuste manual.</summary>
    public static readonly IReadOnlyDictionary<TipoMovimientoCcProveedor, string> Proveedor =
        new Dictionary<TipoMovimientoCcProveedor, string>
        {
            [TipoMovimientoCcProveedor.Apertura] = "Apertura",
            [TipoMovimientoCcProveedor.Compra] = "Compra",
            [TipoMovimientoCcProveedor.Pago] = "Pago",
            [TipoMovimientoCcProveedor.Ajuste] = AjusteManual,
            [TipoMovimientoCcProveedor.Redondeo] = "Redondeo",
        };

    public static readonly IReadOnlyDictionary<TipoMovimientoPersonal, string> Personal =
        new Dictionary<TipoMovimientoPersonal, string>
        {
            [TipoMovimientoPersonal.Horas] = "Horas trabajadas",
            [TipoMovimientoPersonal.Pago] = "Pago",
            [TipoMovimientoPersonal.Ajuste] = "Ajuste",
        };

    /// <summary>Texto de la columna Tipo del libro de proveedores: un asiento de compra de una nota de crédito y un ajuste
    /// con comprobante de compra (el contramovimiento de una anulación) tienen rótulo propio, el resto sale de
    /// <see cref="Proveedor"/>.</summary>
    public static string TextoDeTipoDeProveedor(TipoMovimientoCcProveedor tipo, int? idComprobanteCompra, bool esNotaDeCredito) =>
        tipo switch
        {
            TipoMovimientoCcProveedor.Compra when esNotaDeCredito => NotaDeCredito,
            TipoMovimientoCcProveedor.Ajuste when idComprobanteCompra is not null => ContramovimientoDeAnulacion,
            _ => Proveedor[tipo],
        };
}
