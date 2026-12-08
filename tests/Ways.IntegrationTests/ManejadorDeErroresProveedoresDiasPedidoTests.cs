using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Ways.Api.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// db-error-backstops de los días de pedido de un proveedor, mismo patrón unit-style que
/// <see cref="ManejadorDeErroresCombosTests"/>: la <see cref="PostgresException"/> se construye a mano contra el
/// <see cref="ManejadorDeErrores"/> real. Que el índice dispara 23505 y la FK 23503 de verdad lo prueba
/// <see cref="ProveedoresPedidosEndpointsTests"/>; el servicio edita el conjunto bajo el <c>FOR UPDATE</c> del proveedor,
/// así que ninguna request HTTP llega a ese 23505 y la traducción se prueba acá.
/// </summary>
public class ManejadorDeErroresProveedoresDiasPedidoTests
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

    /// <summary>Cláusula: el brazo de nombre exacto de <c>ux_proveedores_dias_pedido_proveedor_dia_entrega</c> en
    /// <c>ClasificarUnicidad</c>. Sin él, ningún brazo genérico lo reconoce (no contiene <c>_cuit</c>, <c>_numero</c>,
    /// <c>_nombre</c> ni <c>_codigo</c>) y la violación terminaría en un 500.</summary>
    [Fact]
    public async Task UxProveedoresDiasPedidoSeTraduceA409DiaPedidoRepetido()
    {
        var (estado, codigo) = await ManejarAsync(
            new DbUpdateException("dup", CrearExcepcion("23505", "ux_proveedores_dias_pedido_proveedor_dia_entrega")));

        Assert.Equal(StatusCodes.Status409Conflict, estado);
        Assert.Equal("dia_pedido_repetido", codigo);
    }

    /// <summary>Cláusula: el brazo de nombre exacto de <c>ux_proveedores_dias_sin_pedido_proveedor_punto_venta_fecha</c>. Sin él
    /// ningún brazo genérico lo reconoce y la violación terminaría en un 500.</summary>
    [Fact]
    public async Task UxProveedoresDiasSinPedidoSeTraduceA409SinPedidoRepetido()
    {
        var (estado, codigo) = await ManejarAsync(
            new DbUpdateException("dup", CrearExcepcion("23505", "ux_proveedores_dias_sin_pedido_proveedor_punto_venta_fecha")));

        Assert.Equal(StatusCodes.Status409Conflict, estado);
        Assert.Equal("sin_pedido_repetido", codigo);
    }

    [Fact]
    public async Task LaForeignKeyDelProveedorSeTraduceAlGenericoReferenciaInvalida()
    {
        var (estado, codigo) = await ManejarAsync(
            new DbUpdateException("fk", CrearExcepcion("23503", "fk_proveedores_dias_pedido_proveedor")));

        Assert.Equal(StatusCodes.Status400BadRequest, estado);
        Assert.Equal("referencia_invalida", codigo);
    }
}
