namespace Ways.Domain.Proveedores;

/// <summary>Dígito verificador del CUIT/CUIL (módulo 11 con pesos 5,4,3,2,7,6,5,4,3,2). Solo se aplica al
/// escribir (al crear y al cambiar el CUIT): un CUIT ya guardado nunca se revalida al leerlo, ni al
/// editar otros campos con el CUIT sin cambios.</summary>
public static class ValidadorDeCuit
{
    private static readonly int[] Pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

    /// <summary>Verdadero si, sacando todo lo que no es dígito, quedan exactamente 11 y el último es el
    /// verificador de los diez primeros.</summary>
    public static bool EsValido(string? texto)
    {
        if (texto is null)
        {
            return false;
        }

        var digitos = texto.Where(char.IsAsciiDigit).Select(c => c - '0').ToArray();

        if (digitos.Length != NormalizacionDeCuit.CantidadDeDigitos)
        {
            return false;
        }

        var suma = 0;
        for (var i = 0; i < Pesos.Length; i++)
        {
            suma += digitos[i] * Pesos[i];
        }

        var verificador = 11 - suma % 11;
        verificador = verificador switch { 11 => 0, 10 => 9, _ => verificador };

        return digitos[10] == verificador;
    }
}
