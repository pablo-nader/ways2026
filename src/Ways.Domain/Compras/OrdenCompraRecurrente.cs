using Ways.Domain.Common;

namespace Ways.Domain.Compras;

/// <summary>
/// El lote de una orden recurrente (doc 10 §5): agrupa las órdenes de compra que se generaron de una sola vez, una por cada
/// día de la semana elegido dentro de <see cref="Desde"/>..<see cref="Hasta"/>. Operativa-scoped como <see cref="OrdenCompra"/>
/// (<c>id_tenant</c> + <c>id_punto_venta</c>). No tiene estado propio: el de cada orden vive en la orden. Baja lógica
/// (<c>deleted_at</c>), nunca física.
/// </summary>
public class OrdenCompraRecurrente : EntidadTenant
{
    public int Id { get; set; }

    public int IdPuntoVenta { get; set; }

    public int IdProveedor { get; set; }

    /// <summary>Quién lo creó — <c>IContextoDeUsuario.UsuarioId</c>, FK simple como <see cref="OrdenCompra.IdEmpleado"/>.</summary>
    public int IdEmpleado { get; set; }

    /// <summary>Primer día del rango pedido, inclusive. Es la fecha de calendario local del punto de venta.</summary>
    public DateOnly Desde { get; set; }

    /// <summary>Último día del rango pedido, inclusive.</summary>
    public DateOnly Hasta { get; set; }

    /// <summary>Días de la semana elegidos, como máscara de bits: el bit <c>n - 1</c> es el día ISO <c>n</c> (1 = lunes ...
    /// 7 = domingo). Ver <see cref="PlanificadorDeOrdenRecurrente"/>.</summary>
    public short DiasDeLaSemana { get; set; }

    public string? Observaciones { get; set; }

    /// <summary>Clave que el cliente generó para esta creación (S19). Única por tenant: reenviar la misma clave con la misma
    /// solicitud devuelve este lote en vez de crear otro. <c>NULL</c> solo en los lotes anteriores a la clave.</summary>
    public Guid? ClaveDeIdempotencia { get; set; }

    /// <summary>SHA-256 en hexadecimal de la solicitud normalizada que creó el lote; con la misma clave y otra huella, el
    /// servidor rechaza la reutilización. <c>NULL</c> exactamente cuando la clave lo es.</summary>
    public string? HuellaDeSolicitud { get; set; }
}
