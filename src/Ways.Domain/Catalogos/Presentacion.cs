namespace Ways.Domain.Catalogos;

/// <summary>El envase o formato de un artículo (lata, doypack).</summary>
public class Presentacion : CatalogoSimple
{
    /// <summary>Lo que entra en el nombre automático; sin abreviatura la presentación no aparece en él.</summary>
    public string? Abreviatura { get; set; }
}
