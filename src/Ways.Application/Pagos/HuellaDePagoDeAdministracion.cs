using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Ways.Domain.Common;
using Ways.Domain.Pagos;

namespace Ways.Application.Pagos;

/// <summary>
/// Idempotencia de <c>POST /api/pagos/administracion</c>: lee la clave opcional del cliente y calcula la huella de la solicitud
/// normalizada. La misma clave con la misma huella es un reintento; con otra huella, un error del cliente.
/// </summary>
public static class HuellaDePagoDeAdministracion
{
    /// <summary><c>null</c> si el pedido no trae clave. 400 <c>clave_de_idempotencia_invalida</c> si la trae y no es un GUID (también
    /// en blanco o el GUID vacío): una clave que el cliente mandó nunca se descarta.</summary>
    public static Guid? LeerClave(string? clave)
    {
        if (clave is null)
        {
            return null;
        }

        return Guid.TryParse(clave.Trim(), out var guid) && guid != Guid.Empty
            ? guid
            : throw new ErrorDominio(
                "clave_de_idempotencia_invalida", "La clave de idempotencia tiene que ser un GUID.", 400);
    }

    /// <summary>
    /// SHA-256 en minúsculas de todos los campos de la solicitud salvo la propia clave. Se normaliza solo lo que escribe lo mismo:
    /// los decimales sin ceros de relleno, las referencias como las deja <see cref="ReglaDeLineasDePago"/>, y las aplicaciones
    /// ordenadas por compra (cada compra figura una vez y su orden no cambia lo aplicado; ninguna y lista vacía son lo mismo). Las
    /// líneas van EN ORDEN: la primera es el medio de compatibilidad del pago. Concepto, detalle y número de factura se guardan tal
    /// cual llegan, así que se comparan tal cual.
    /// La huella guardada no tiene versión: un campo nuevo se agrega al final del texto y solo cuando difiere de su valor por
    /// defecto. Agregado siempre, cambiaría la huella de toda solicitud anterior y un reintento que cruce el despliegue recibiría 409.
    /// </summary>
    public static string Calcular(
        ComandoDePagoDeAdministracion solicitud, PlanDeLineasDePago plan, IReadOnlyList<AplicacionSolicitada> aplicaciones)
    {
        var texto = new StringBuilder();
        Campo(texto, solicitud.Fecha.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
        Campo(texto, Entero(solicitud.IdEmpresa));
        Campo(texto, Entero(solicitud.IdPuntoVenta));
        Campo(texto, Entero((int)solicitud.Categoria));
        Campo(texto, Entero(solicitud.IdProveedor));
        Campo(texto, Entero(solicitud.IdArea));
        Campo(texto, solicitud.Concepto);
        Campo(texto, solicitud.Detalle);
        Campo(texto, solicitud.NumeroFactura);
        Campo(texto, Entero(solicitud.IdComprobanteCompra));

        Campo(texto, Entero(plan.Lineas.Count));
        foreach (var linea in plan.Lineas)
        {
            Campo(texto, Entero(linea.IdMedioPago));
            Campo(texto, Importe(linea.Importe));
            Campo(texto, linea.Referencia);
        }

        Campo(texto, Entero(aplicaciones.Count));
        foreach (var aplicacion in aplicaciones.OrderBy(a => a.IdComprobanteCompra))
        {
            Campo(texto, Entero(aplicacion.IdComprobanteCompra));
            Campo(texto, Importe(aplicacion.Importe));
        }

        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(texto.ToString())));
    }

    private static string? Entero(int? valor) => valor?.ToString(CultureInfo.InvariantCulture);

    private static string Importe(decimal valor) => valor.ToString("0.############################", CultureInfo.InvariantCulture);

    /// <summary>El largo por delante evita que dos campos se confundan; un campo ausente (<c>~</c>) no es uno vacío (<c>0:</c>).</summary>
    private static void Campo(StringBuilder texto, string? valor) =>
        texto.Append(valor is null ? "~" : $"{valor.Length}:{valor}").Append(';');
}
