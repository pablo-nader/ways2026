using Ways.Domain.Common;

namespace Ways.Domain.Proveedores;

/// <summary>
/// Proveedor del tenant (doc 10 §2, catálogo-scoped: <c>id_tenant</c> + <c>id_empresa</c>
/// opcional, doc 09). Entidad dedicada (design decision 1): no reusa
/// <c>ConfiguracionDeCatalogo&lt;T&gt;</c>/<c>ServicioDeCatalogo&lt;T&gt;</c> porque dedupe
/// por <see cref="Cuit"/> tenant-wide (spec: cuit Uniqueness Is Scoped Per Tenant), no por
/// nombre/empresa-par como esa base asume.
/// </summary>
public class Proveedor : EntidadTenant
{
    public int Id { get; set; }

    /// <summary><c>NULL</c> ⇒ compartido por todas las empresas del tenant (ADR-10).</summary>
    public int? IdEmpresa { get; set; }

    public required string RazonSocial { get; set; }
    public string? NombreFantasia { get; set; }

    /// <summary>Único por tenant (partial index, <c>NULL</c> permitido y no comparado) —
    /// no por <c>(id_tenant, id_empresa)</c>: el mismo proveedor puede repetirse entre
    /// empresas del mismo tenant sin que sea un duplicado de carga de datos.</summary>
    public string? Cuit { get; set; }

    public int IdCondicionFiscal { get; set; }

    public string? Domicilio { get; set; }
    public string? Telefono { get; set; }
    public string? Email { get; set; }

    public string? Vendedor { get; set; }
    public string? CelularVendedor { get; set; }
    public string? Supervisor { get; set; }
    public string? CelularSupervisor { get; set; }

    public decimal? Margen { get; set; }
    public string? Observaciones { get; set; }

    public bool Activo { get; set; } = true;

    /// <summary>El proveedor es agente de percepción de IIBB: sus facturas a la empresa suelen
    /// traerla. Solo pre-carga la percepción en la compra; el importe lo manda la factura.</summary>
    public bool PercibeIibb { get; set; }

    /// <summary>El proveedor es agente de percepción de IVA.</summary>
    public bool PercibeIva { get; set; }

    /// <summary>Los precios que el proveedor entrega ya traen el IVA incluido: pre-carga el modo
    /// "precio final" de la compra (<see cref="Compras.ComprobanteCompra.PreciosIncluyenIva"/>).</summary>
    public bool PreciosIncluyenIva { get; set; }

    /// <summary>stage-15-cc-proveedores-ledger (gate §C): cache mantenida por
    /// <c>EscriturasDeCuentaCorrienteProveedor.ActualizarSaldoProveedorAsync</c> — el libro es
    /// <c>movimientos_cuenta_corriente_proveedor</c>. Nunca escrito por un
    /// <c>proveedor.Saldo +=</c> trackeado (design decisión 2). Puede ser negativo — "saldo a
    /// favor" legítimo, nunca clamped a cero.</summary>
    public decimal Saldo { get; set; }

    /// <summary><c>true</c> ⇒ se le puede pedir cualquier día y entrega a <see cref="DemoraEntregaDias"/> días; sin
    /// filas en <see cref="DiasDePedido"/>. <c>false</c> ⇒ solo los días listados en <see cref="DiasDePedido"/>.</summary>
    public bool SePideCualquierDia { get; set; } = true;

    /// <summary>Demora de entrega en días (0, 1, 2, 3, 5 o 7, <c>ck_proveedores_demora_entrega</c>); solo la usa el
    /// proveedor al que se le pide cualquier día.</summary>
    public int DemoraEntregaDias { get; set; } = 1;

    /// <summary><c>true</c> ⇒ el proveedor no entrega: se va a comprar y la mercadería llega el mismo día (día de entrega =
    /// día de pedido y demora 0). Los días de compra se cargan igual, o cualquier día.</summary>
    public bool SeCompraPersonalmente { get; set; }

    /// <summary>Días de pedido vivos. Navegación para que el alta inserte el proveedor y sus días en un solo guardado;
    /// las lecturas van por <c>db.ProveedoresDiasPedido</c>.</summary>
    public ICollection<ProveedorDiaPedido> DiasDePedido { get; } = [];
}
