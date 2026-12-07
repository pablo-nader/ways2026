using Ways.Domain.Common;

namespace Ways.Domain.Faltantes;

/// <summary>
/// Lo que un cliente pidió y no se le pudo vender (doc 10 §6). Operativa-scoped (<c>id_tenant</c> + <c>id_empresa</c>): la
/// empresa y el punto de venta salen del dispositivo que lo carga. Pendiente o repuesto se deriva de
/// <see cref="FechaRepuesto"/>.
/// </summary>
public class Faltante : EntidadTenant
{
    public int Id { get; set; }

    public int IdEmpresa { get; set; }

    public int IdPuntoVenta { get; set; }

    public int IdDispositivo { get; set; }

    /// <summary>Quién lo cargó.</summary>
    public int IdUsuario { get; set; }

    /// <summary><c>NULL</c> cuando se pidió algo que no está en el catálogo.</summary>
    public int? IdArticulo { get; set; }

    /// <summary>El nombre del artículo al cargarlo, o el texto libre: lo pedido se conserva aunque el artículo se dé de
    /// baja.</summary>
    public required string Descripcion { get; set; }

    public string? Observacion { get; set; }

    /// <summary>Cuándo lo anotó el cajero, que sin conexión es antes de <see cref="EntidadBase.CreatedAt"/>.</summary>
    public DateTimeOffset Fecha { get; set; }

    public DateTimeOffset? FechaRepuesto { get; set; }

    public int? IdUsuarioRepuso { get; set; }

    /// <summary>Identificador que generó el dispositivo: reenviar el mismo no crea otro faltante.</summary>
    public Guid IdLocal { get; set; }
}
