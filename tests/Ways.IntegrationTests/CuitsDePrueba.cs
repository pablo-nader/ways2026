namespace Ways.IntegrationTests;

/// <summary>CUIT de 11 dígitos únicos para los proveedores que una prueba confirma con un comprobante fiscal: la
/// confirmación exige razón social y CUIT, y el CUIT es único por tenant.</summary>
internal static class CuitsDePrueba
{
    private static long _siguiente = 10_000_000;

    public static string Siguiente() => $"30-{Interlocked.Increment(ref _siguiente):D8}-0";
}
