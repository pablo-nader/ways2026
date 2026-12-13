namespace Ways.Domain.Catalogos;

/// <summary>La unidad del tamaño de un artículo (ml, L, g, un).</summary>
public class UnidadMedida : CatalogoSimple
{
    /// <summary>Lo que acompaña al tamaño en el nombre automático.</summary>
    public string Abreviatura { get; set; } = string.Empty;
}
