using Ways.Domain.Articulos;

namespace Ways.Application.Composicion;

/// <summary>El reemplazo completo de una receta. Sin componentes (ni conceptos) el artículo deja de ser compuesto.</summary>
public sealed record GuardadoDeComposicion(
    IReadOnlyList<ComponenteSolicitado>? Componentes, IReadOnlyList<ConceptoSolicitado>? Conceptos);

public sealed record ComponenteSolicitado(int IdArticulo, decimal Cantidad);

public sealed record ConceptoSolicitado(string? Nombre, decimal Cantidad, decimal CostoUnitario);

/// <summary>Los importes son <c>null</c> para quien no ve costos, o si falta alguno. <c>Stock</c> y <c>AlcanzaPara</c> son de
/// la sucursal del punto de venta pedido; sin punto de venta son <c>null</c>.</summary>
public sealed record ComposicionDeArticulo(
    int IdArticulo, bool EsCompuesto, IReadOnlyList<ComponenteDeComposicion> Componentes,
    IReadOnlyList<ConceptoDeComposicion> Conceptos, decimal? CostoTotal, long? AlcanzaPara);

public sealed record ComponenteDeComposicion(
    int IdArticulo, string CodigoInterno, string Nombre, UnidadVenta UnidadVenta, bool Activo, decimal Cantidad,
    decimal? CostoUnitario, decimal? Costo, decimal? Stock, long? AlcanzaPara);

public sealed record ConceptoDeComposicion(string Nombre, decimal Cantidad, decimal? CostoUnitario, decimal? Costo);

public sealed record CandidatoAComponente(
    int IdArticulo, string CodigoInterno, string Nombre, UnidadVenta UnidadVenta, bool Activo, decimal? CostoUnitario,
    decimal? Stock);
