namespace Ways.Domain.Composicion;

/// <summary>
/// Una fila de la receta de un artículo compuesto: exactamente uno entre <see cref="IdComponente"/> (un artículo que se
/// descuenta del stock al vender) y <see cref="Concepto"/> (un costo sin stock, con su <see cref="CostoUnitario"/> local a
/// la receta). Un artículo es compuesto cuando tiene filas. Sin auditoría ni baja lógica: el conjunto se reemplaza
/// completo.
///
/// No hereda de <see cref="Common.EntidadTenant"/>, así que <see cref="IdTenant"/> NO se auto-estampa: quien arme la
/// fila lo asigna, y el <c>WITH CHECK</c> de RLS rechaza el INSERT si falta o es ajeno.
/// </summary>
public class ArticuloComponente
{
    public int Id { get; set; }
    public int IdTenant { get; set; }
    public int IdArticulo { get; set; }
    public int? IdComponente { get; set; }
    public string? Concepto { get; set; }
    public decimal? CostoUnitario { get; set; }
    public decimal Cantidad { get; set; }
}
