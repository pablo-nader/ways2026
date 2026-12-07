using System.Text.Json;
using System.Text.Json.Serialization;
using Ways.Domain.Compras;

namespace Ways.Application.Compras;

// COMPATIBILIDAD_WEB_OC: capa transitoria para que las pantallas actuales de órdenes de compra sigan funcionando con el ciclo
// nuevo; se retira en los slices web S13-S15.

/// <summary>COMPATIBILIDAD_WEB_OC: traduce el estado nuevo al texto que entiende la web anterior (Pendiente → Enviada, Parcial →
/// RecibidaParcial, Recibida → Cerrada) y el texto legado, o el nuevo, que esa web manda en el filtro del listado. Se retira en
/// los slices web S13-S15.</summary>
public static class CompatibilidadWebOrdenDeCompra
{
    public static string EstadoLegado(EstadoOrdenCompra estado) => estado switch
    {
        EstadoOrdenCompra.Pendiente => "Enviada",
        EstadoOrdenCompra.Parcial => "RecibidaParcial",
        EstadoOrdenCompra.Recibida => "Cerrada",
        EstadoOrdenCompra.Anulada => "Anulada",
        _ => throw new ArgumentOutOfRangeException(nameof(estado), estado, "Estado de orden de compra desconocido.")
    };

    /// <summary>Acepta los nombres nuevos y los legados. <c>Borrador</c> ya no existe: es un filtro válido que no encuentra
    /// nada (<paramref name="esBorrador"/>). Cualquier otro texto no se reconoce.</summary>
    public static bool TryInterpretarEstado(string? texto, out EstadoOrdenCompra estado, out bool esBorrador)
    {
        esBorrador = false;
        estado = default;
        var limpio = texto?.Trim();

        switch (limpio?.ToLowerInvariant())
        {
            case "borrador":
                esBorrador = true;
                return true;
            case "enviada":
                estado = EstadoOrdenCompra.Pendiente;
                return true;
            case "recibidaparcial":
                estado = EstadoOrdenCompra.Parcial;
                return true;
            case "cerrada":
                estado = EstadoOrdenCompra.Recibida;
                return true;
            default:
                return Enum.TryParse(limpio, ignoreCase: true, out estado)
                    && Enum.IsDefined(estado);
        }
    }
}

/// <summary>COMPATIBILIDAD_WEB_OC: serializa el estado con el texto legado y lee el legado o el nuevo (los clientes de prueba
/// deserializan estas mismas respuestas). El valor nuevo viaja aparte en <c>estadoOc</c>. Se retira en los slices web
/// S13-S15.</summary>
public sealed class ConversorDeEstadoLegadoDeOrdenDeCompra : JsonConverter<EstadoOrdenCompra>
{
    public override EstadoOrdenCompra Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        var texto = reader.GetString();
        if (CompatibilidadWebOrdenDeCompra.TryInterpretarEstado(texto, out var estado, out var esBorrador) && !esBorrador)
        {
            return estado;
        }

        throw new JsonException($"Estado de orden de compra desconocido: '{texto}'.");
    }

    public override void Write(Utf8JsonWriter writer, EstadoOrdenCompra value, JsonSerializerOptions options) =>
        writer.WriteStringValue(CompatibilidadWebOrdenDeCompra.EstadoLegado(value));
}
