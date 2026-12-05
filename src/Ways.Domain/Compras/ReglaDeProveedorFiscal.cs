using Ways.Domain.Common;
using Ways.Domain.Proveedores;

namespace Ways.Domain.Compras;

/// <summary>
/// Un comprobante fiscal del proveedor (factura o nota de crédito: el tipo que registra libro IVA) solo puede
/// confirmarse si el proveedor tiene razón social y un CUIT válido; un remito no. Es una regla pura: el servicio la
/// aplica con lo leído de la base al confirmar y al editar una compra ya confirmada. Un borrador puede guardarse
/// incompleto, para que quien carga complete el proveedor después.
/// </summary>
public static class ReglaDeProveedorFiscal
{
    public const string Codigo = "proveedor_sin_datos_fiscales";

    /// <summary>El CUIT se valida con <see cref="NormalizacionDeCuit.Digitos"/>, la única regla de CUIT del sistema:
    /// once dígitos, con o sin separadores. No verifica el dígito verificador.</summary>
    public static void Exigir(bool registraLibroIva, string? razonSocial, string? cuit)
    {
        if (!registraLibroIva)
        {
            return;
        }

        var faltantes = new List<string>(2);
        if (string.IsNullOrWhiteSpace(razonSocial))
        {
            faltantes.Add("la razón social");
        }

        if (string.IsNullOrWhiteSpace(cuit))
        {
            faltantes.Add("el CUIT");
        }
        else if (NormalizacionDeCuit.Digitos(cuit) is null)
        {
            faltantes.Add("un CUIT válido (11 dígitos)");
        }

        if (faltantes.Count > 0)
        {
            throw new ErrorDominio(
                Codigo,
                $"Para un comprobante fiscal el proveedor necesita {string.Join(" y ", faltantes)}. Completá los datos del proveedor.",
                409);
        }
    }
}
