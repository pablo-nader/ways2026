namespace Ways.Application.ArticulosBase;

/// <summary><c>POST /api/articulos-base</c>. Al menos uno de los tres (<c>400 articulo_base_sin_datos</c>). La base nace
/// sin artículos: cada artículo la elige desde su propia alta o edición.</summary>
public sealed record AltaArticuloBase(int? IdProducto = null, int? IdMarca = null, int? IdVariante = null);

/// <summary><c>PUT /api/articulos-base/{id}</c>: los tres datos reemplazan a los guardados.
/// <see cref="IdsArticulosAQuitar"/> saca de la base a esos artículos, que conservan su producto, marca, variante y nombre
/// (<c>400 referencia_invalida</c> si alguno no es de esta base).</summary>
public sealed record EdicionArticuloBase(
    int? IdProducto = null, int? IdMarca = null, int? IdVariante = null, IReadOnlyList<int>? IdsArticulosAQuitar = null);

/// <summary><see cref="Nombre"/> se calcula con producto, marca y variante. Una referencia a una fila dada de baja viaja
/// como <c>null</c>, id y nombre.</summary>
public record ArticuloBaseListado(
    int Id, string Nombre, int? IdProducto, string? Producto, int? IdMarca, string? Marca, int? IdVariante, string? Variante,
    int CantidadArticulos);

public sealed record ArticuloDeBase(int Id, string Nombre, bool NombrePersonalizado);

/// <summary>El listado más los artículos de la base, ordenados por nombre.</summary>
public sealed record ArticuloBaseDetalle(
    int Id, string Nombre, int? IdProducto, string? Producto, int? IdMarca, string? Marca, int? IdVariante, string? Variante,
    int CantidadArticulos, IReadOnlyList<ArticuloDeBase> Articulos)
    : ArticuloBaseListado(Id, Nombre, IdProducto, Producto, IdMarca, Marca, IdVariante, Variante, CantidadArticulos);
