namespace Ways.Domain.Compras;

/// <summary>
/// La alícuota con que el editor de compras pre-carga una percepción: la que la empresa tiene configurada, pero
/// solo si el proveedor es agente de percepción de ese impuesto. Sin el tilde del proveedor la alícuota por defecto
/// queda vacía (<c>null</c>), aunque la empresa tenga una. Es lo que se propone, no lo que se guarda: el importe de
/// una percepción lo manda la factura, y al guardar una compra el servidor persiste las percepciones que recibe
/// como reemplazo completo de las anteriores, sin conservar ninguna.
/// </summary>
public static class ReglaDeAlicuotasDePercepcionPorDefecto
{
    public static decimal? Iva(bool proveedorPercibeIva, decimal? alicuotaDeLaEmpresa) =>
        proveedorPercibeIva ? alicuotaDeLaEmpresa : null;

    public static decimal? Iibb(bool proveedorPercibeIibb, decimal? alicuotaDeLaEmpresa) =>
        proveedorPercibeIibb ? alicuotaDeLaEmpresa : null;
}
