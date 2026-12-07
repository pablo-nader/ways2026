using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Ways.Domain.Common;

namespace Ways.Application.Compras;

/// <summary>
/// Idempotencia de <c>POST /api/ordenes-compra/recurrentes</c> (S19): valida la clave que manda el cliente y calcula la huella de
/// la solicitud normalizada. La misma clave con la misma huella es un reintento; con otra huella, un error del cliente.
/// </summary>
public static class HuellaDeLoteRecurrente
{
    /// <summary>La clave como GUID. 400 <c>clave_de_idempotencia_requerida</c> si falta o está en blanco; 400
    /// <c>clave_de_idempotencia_invalida</c> si no es un GUID (también el vacío).</summary>
    public static Guid ExigirClave(string? clave)
    {
        if (string.IsNullOrWhiteSpace(clave))
        {
            throw new ErrorDominio(
                "clave_de_idempotencia_requerida", "Falta la clave de idempotencia de la solicitud.", 400);
        }

        return Guid.TryParse(clave.Trim(), out var guid) && guid != Guid.Empty
            ? guid
            : throw new ErrorDominio(
                "clave_de_idempotencia_invalida", "La clave de idempotencia tiene que ser un GUID.", 400);
    }

    /// <summary>SHA-256 en minúsculas de los campos que definen el lote: proveedor, punto de venta, rango, días (como máscara,
    /// así que el orden y los repetidos no cuentan), observaciones ya normalizadas y las líneas EN ORDEN. Los textos van con su
    /// largo por delante y los decimales sin ceros de relleno, así que <c>1</c> y <c>1.00</c> dan la misma huella.</summary>
    public static string Calcular(SolicitudDeLoteRecurrente solicitud, short mascaraDeDias, string? observacionesNormalizadas)
    {
        var texto = new StringBuilder();
        Campo(texto, solicitud.IdProveedor.ToString(CultureInfo.InvariantCulture));
        Campo(texto, solicitud.IdPuntoVenta.ToString(CultureInfo.InvariantCulture));
        Campo(texto, solicitud.Desde.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
        Campo(texto, solicitud.Hasta.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
        Campo(texto, mascaraDeDias.ToString(CultureInfo.InvariantCulture));
        Campo(texto, observacionesNormalizadas);

        foreach (var linea in solicitud.Items)
        {
            Campo(texto, linea.IdArticulo?.ToString(CultureInfo.InvariantCulture));
            Campo(texto, linea.Descripcion?.Trim());
            Campo(texto, Decimal(linea.CantidadPedida));
            Campo(texto, Decimal(linea.CostoUnitarioEstimado));
            Campo(texto, Decimal(linea.Bultos));
            Campo(texto, Decimal(linea.UnidadesPorBulto));
            Campo(texto, Decimal(linea.DescuentoPorcentaje));
            Campo(texto, linea.IdAlicuotaIva?.ToString(CultureInfo.InvariantCulture));
            Campo(texto, Decimal(linea.CostoEstimadoCargado));
        }

        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(texto.ToString())));
    }

    private static string? Decimal(decimal? valor) =>
        valor?.ToString("0.############################", CultureInfo.InvariantCulture);

    /// <summary>Un campo ausente (<c>~</c>) no se confunde con uno vacío (<c>0:</c>).</summary>
    private static void Campo(StringBuilder texto, string? valor) =>
        texto.Append(valor is null ? "~" : $"{valor.Length}:{valor}").Append(';');
}
