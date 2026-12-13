using Ways.Domain.Common;

namespace Ways.Domain.Articulos;

/// <summary>
/// La combinación de producto, marca y variante que comparten varios artículos (doc 10 §3). Es la fuente de verdad de esos
/// tres datos: cada artículo de la base guarda una copia que solo mantiene el servidor. Tenant-wide, sin
/// <c>id_empresa</c>, con al menos uno de los tres y una sola base viva por combinación.
/// </summary>
public class ArticuloBase : EntidadTenant
{
    public int Id { get; set; }

    public int? IdProducto { get; set; }
    public int? IdMarca { get; set; }
    public int? IdVariante { get; set; }
}
