using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Migrations.Operations;
using Npgsql;
using Ways.Domain.Catalogos;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia.Migraciones;

namespace Ways.IntegrationTests;

/// <summary>Los tipos de compra se llaman «Factura A», «Nota de crédito A», «Remito»…, sin " de compra": el seed de una
/// base nueva y la migración de datos de una ya migrada. Se identifican por <c>codigo</c>, nunca por el texto.</summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ComprasEtiquetasDeTiposTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private static readonly (string Codigo, string Viejo, string Nuevo)[] Etiquetas =
    [
        ("C-FA", "Factura A de compra", "Factura A"),
        ("C-FB", "Factura B de compra", "Factura B"),
        ("C-FC", "Factura C de compra", "Factura C"),
        ("C-NCA", "Nota de crédito A de compra", "Nota de crédito A"),
        ("C-NCB", "Nota de crédito B de compra", "Nota de crédito B"),
        ("C-NCC", "Nota de crédito C de compra", "Nota de crédito C"),
        ("C-RM", "Remito / comprobante no fiscal", "Remito")
    ];

    private async Task<Dictionary<string, string>> NombresAsync()
    {
        using var cliente = fixture.CreateClient(); // arranca el host: migra y siembra
        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        return await db.TiposComprobante.AsNoTracking()
            .Where(t => t.Clase == ClaseComprobante.Compra)
            .ToDictionaryAsync(t => t.Codigo, t => t.Nombre);
    }

    [Fact]
    public async Task UnaBaseNuevaTraeLosTiposDeCompraSinDeCompraEnElNombre()
    {
        var nombres = await NombresAsync();

        foreach (var (codigo, _, nuevo) in Etiquetas)
        {
            Assert.Equal(nuevo, nombres[codigo]);
        }

        Assert.DoesNotContain(nombres.Values, n => n.Contains("de compra", StringComparison.Ordinal));
    }

    [Fact]
    public async Task LaMigracionRenombraLasFilasViejasYEsIdempotenteSinTocarLasQueYaSeRenombraron()
    {
        await NombresAsync();
        var sql = new EtiquetasDeTiposDeCompraSinDeCompra().UpOperations.OfType<SqlOperation>().Single().Sql;

        await using var cruda = await fixture.AbrirConexionCrudaAsync("plataforma", null);
        await using (var tx = await cruda.BeginTransactionAsync())
        {
            foreach (var (codigo, viejo, _) in Etiquetas.Take(6))
            {
                await using var comando = cruda.CreateCommand();
                comando.Transaction = tx;
                comando.CommandText = "UPDATE tipos_comprobante SET nombre = $1 WHERE codigo = $2 AND clase = 'compra'";
                comando.Parameters.Add(new NpgsqlParameter { Value = viejo });
                comando.Parameters.Add(new NpgsqlParameter { Value = codigo });
                Assert.Equal(1, await comando.ExecuteNonQueryAsync());
            }

            await using (var comando = cruda.CreateCommand())
            {
                comando.Transaction = tx;
                comando.CommandText = sql;
                Assert.Equal(6, await comando.ExecuteNonQueryAsync());
            }

            // Segunda corrida: no queda ninguna fila con el nombre viejo.
            await using (var comando = cruda.CreateCommand())
            {
                comando.Transaction = tx;
                comando.CommandText = sql;
                Assert.Equal(0, await comando.ExecuteNonQueryAsync());
            }

            var encontrados = new Dictionary<string, string>();
            await using (var lectura = cruda.CreateCommand())
            {
                lectura.Transaction = tx;
                lectura.CommandText = "SELECT codigo, nombre FROM tipos_comprobante WHERE clase = 'compra'";
                await using var lector = await lectura.ExecuteReaderAsync();
                while (await lector.ReadAsync())
                {
                    encontrados[lector.GetString(0)] = lector.GetString(1);
                }
            }

            foreach (var (codigo, _, nuevo) in Etiquetas)
            {
                Assert.Equal(nuevo, encontrados[codigo]);
            }

            await tx.RollbackAsync();
        }
    }
}
