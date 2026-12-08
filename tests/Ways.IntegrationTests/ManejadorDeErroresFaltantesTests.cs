using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Ways.Api.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// db-error-backstops de faltantes, mismo patrón unit-style que <see cref="ManejadorDeErroresCombosTests"/>: la
/// <see cref="PostgresException"/> se construye a mano contra el <see cref="ManejadorDeErrores"/> real. Que la base dispara
/// cada restricción lo prueba <see cref="FaltantesEndpointsTests"/>.
/// </summary>
public class ManejadorDeErroresFaltantesTests
{
    private sealed class ServicioDeProblemDetailsFalso : IProblemDetailsService
    {
        public ProblemDetailsContext? Ultimo { get; private set; }

        public ValueTask<bool> TryWriteAsync(ProblemDetailsContext context)
        {
            Ultimo = context;
            return ValueTask.FromResult(true);
        }

        public ValueTask WriteAsync(ProblemDetailsContext context)
        {
            Ultimo = context;
            return ValueTask.CompletedTask;
        }
    }

    private static PostgresException CrearExcepcion(string sqlState, string constraintName) =>
        new(
            messageText: "mensaje de prueba",
            severity: "ERROR",
            invariantSeverity: "ERROR",
            sqlState: sqlState,
            detail: null,
            hint: null,
            position: 0,
            internalPosition: 0,
            internalQuery: null,
            where: null,
            schemaName: null,
            tableName: null,
            columnName: null,
            dataTypeName: null,
            constraintName: constraintName,
            file: null,
            line: null,
            routine: null);

    private static async Task<(int Estado, string? Codigo)> ManejarAsync(Exception excepcion)
    {
        var servicioDeProblemDetails = new ServicioDeProblemDetailsFalso();
        var manejador = new ManejadorDeErrores(servicioDeProblemDetails, NullLogger<ManejadorDeErrores>.Instance);
        var contexto = new DefaultHttpContext();

        var manejado = await manejador.TryHandleAsync(contexto, excepcion, CancellationToken.None);

        Assert.True(manejado);
        var problema = servicioDeProblemDetails.Ultimo!.ProblemDetails;
        return (contexto.Response.StatusCode, problema.Extensions["codigo"] as string);
    }

    [Theory]
    [InlineData("23505", "ux_faltantes_id_local", StatusCodes.Status409Conflict, "clave_de_idempotencia_reutilizada")]
    [InlineData("23514", "ck_faltantes_repuesto_completo", StatusCodes.Status400BadRequest, "repuesto_incompleto")]
    public async Task CadaRestriccionDeFaltantesSeTraduceASuCodigo(
        string sqlState, string restriccion, int estadoEsperado, string codigoEsperado)
    {
        var (estado, codigo) = await ManejarAsync(
            new DbUpdateException("violacion", CrearExcepcion(sqlState, restriccion)));

        Assert.Equal((estadoEsperado, codigoEsperado), (estado, codigo));
    }
}
