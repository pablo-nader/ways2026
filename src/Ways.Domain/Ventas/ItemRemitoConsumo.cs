namespace Ways.Domain.Ventas;

/// <summary>
/// Lo que consumió del stock una línea de remito de un artículo compuesto: un renglón por artículo componente, con el lote
/// si controla lote y la cantidad total de la línea. El remito es quien mueve el stock (facturarlo no lo vuelve a mover),
/// así que la anulación repone desde acá aunque la receta haya cambiado.
///
/// No hereda de <see cref="Common.EntidadTenant"/>: quien arme la fila asigna <see cref="IdTenant"/>.
/// </summary>
public class ItemRemitoConsumo
{
    public int Id { get; set; }
    public int IdTenant { get; set; }
    public int IdItemRemito { get; set; }
    public int IdArticulo { get; set; }
    public int? IdLote { get; set; }
    public decimal Cantidad { get; set; }
}
