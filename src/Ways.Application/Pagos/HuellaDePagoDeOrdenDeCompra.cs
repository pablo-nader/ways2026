using System.Text;
using Ways.Domain.Pagos;
using static Ways.Application.Abstracciones.TextoDeHuella;

namespace Ways.Application.Pagos;

/// <summary>
/// Huella del pago de una orden de compra desde el POS: la orden y las líneas por medio, en orden (la primera es el medio de
/// compatibilidad del pago). La misma clave con la misma huella es un reintento; con otra, un error del cliente.
/// </summary>
public static class HuellaDePagoDeOrdenDeCompra
{
    public static string Calcular(int idOrdenCompra, PlanDeLineasDePago plan)
    {
        var texto = new StringBuilder();
        Campo(texto, Entero(idOrdenCompra));
        Campo(texto, Entero(plan.Lineas.Count));
        foreach (var linea in plan.Lineas)
        {
            Campo(texto, Entero(linea.IdMedioPago));
            Campo(texto, Importe(linea.Importe));
            Campo(texto, linea.Referencia);
        }

        return Sha256(texto);
    }
}
