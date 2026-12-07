using System.Globalization;
using System.Text;
using Ways.Domain.Plantel;
using static Ways.Application.Abstracciones.TextoDeHuella;

namespace Ways.Application.Plantel;

/// <summary>
/// Huella de un pago de personal con clave de idempotencia: SHA-256 en minúsculas de la ruta (back office o POS), el empleado
/// y todos los campos de la solicitud salvo la propia clave. Se normaliza solo lo que escribe lo mismo (los decimales sin ceros
/// de relleno; las referencias y el detalle como los deja <see cref="ReglaDePagoDePersonal"/>). Las líneas van EN ORDEN: la
/// primera es el medio de compatibilidad del pago. La fecha va como se pidió: en el POS puede faltar, y un reintento que cruza
/// la medianoche sigue siendo el mismo pedido.
/// La huella guardada no tiene versión: un campo nuevo se agrega al final del texto, con su nombre como etiqueta y solo cuando
/// difiere de su valor por defecto.
/// </summary>
public static class HuellaDePagoDePersonal
{
    public static string Calcular(int idPersonal, bool delPos, SolicitudDePagoDePersonal solicitud, PlanDePagoDePersonal plan)
    {
        var texto = new StringBuilder();
        Campo(texto, delPos ? "pos" : "administracion");
        Campo(texto, Entero(idPersonal));
        Campo(texto, solicitud.Fecha?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
        Campo(texto, Entero(solicitud.IdEmpresa));
        Campo(texto, Entero(solicitud.IdPuntoVenta));
        Campo(texto, Entero((int?)plan.OrigenFondos));
        Campo(texto, plan.DescuentoDeCuentaCorriente is { } descuento ? Importe(descuento) : null);

        Campo(texto, Entero(plan.Lineas.Count));
        foreach (var linea in plan.Lineas)
        {
            Campo(texto, Entero(linea.IdMedioPago));
            Campo(texto, Importe(linea.Importe));
            Campo(texto, linea.Referencia);
        }

        Campo(texto, plan.Detalle);

        return Sha256(texto);
    }
}
