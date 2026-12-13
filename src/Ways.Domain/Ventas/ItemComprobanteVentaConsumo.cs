namespace Ways.Domain.Ventas;

/// <summary>
/// Lo que consumió del stock una línea de venta de un artículo compuesto: un renglón por artículo componente, con el lote
/// si controla lote y la cantidad total de la línea. Anular y devolver reponen desde acá aunque la receta haya cambiado.
///
/// No hereda de <see cref="Common.EntidadTenant"/>: quien arme la fila asigna <see cref="IdTenant"/>.
/// </summary>
public class ItemComprobanteVentaConsumo
{
    public int Id { get; set; }
    public int IdTenant { get; set; }
    public int IdItemComprobanteVenta { get; set; }
    public int IdArticulo { get; set; }
    public int? IdLote { get; set; }
    public decimal Cantidad { get; set; }
}
