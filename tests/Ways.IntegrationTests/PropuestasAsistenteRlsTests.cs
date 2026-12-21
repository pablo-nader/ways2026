using Microsoft.EntityFrameworkCore;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Domain.Asistente;
using Ways.Domain.Organizacion;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>propuestas_asistente</c> es tenant-scoped con RLS forzada: una sesión de otro tenant no la ve por SQL crudo ni por EF,
/// no la modifica (el UPDATE alcanza 0 filas, no lanza) y un INSERT con un <c>id_tenant</c> ajeno se rechaza con <c>42501</c>.
/// Más los dos CHECK de la tabla, afirmados por su SQLSTATE y su nombre.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class PropuestasAsistenteRlsTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private sealed record Escenario(int IdTenantA, int IdTenantB, int IdUsuarioA, int IdPropuestaA);

    private async Task<Escenario> SembrarAsync(string nombre)
    {
        using var _ = fixture.CreateClient(); // arranca el host (siembra roles y catálogos)

        await using var db = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var ahora = DateTimeOffset.UtcNow;

        var tenantA = new Tenant { Nombre = $"{nombre}-A", Estado = EstadoTenant.Activo, CreatedAt = ahora, UpdatedAt = ahora };
        var tenantB = new Tenant { Nombre = $"{nombre}-B", Estado = EstadoTenant.Activo, CreatedAt = ahora, UpdatedAt = ahora };
        db.Tenants.AddRange(tenantA, tenantB);
        await db.SaveChangesAsync();

        var usuario = new Usuario
        {
            IdTenant = tenantA.Id,
            NombreUsuario = $"{nombre}-u",
            Mail = $"{nombre}-u@ways.test".ToLowerInvariant(),
            RolId = (int)RolConocido.Admin,
            PasswordHash = "x",
            PasswordAlgoritmo = "pbkdf2",
            PasswordActualizadoEl = ahora,
            CreatedAt = ahora,
            UpdatedAt = ahora
        };
        db.Usuarios.Add(usuario);
        await db.SaveChangesAsync();

        var propuesta = PropuestaAsistente.Crear(tenantA.Id, "ajuste_de_stock", "{}", "Ajuste de prueba", usuario.Id, ahora);
        db.PropuestasAsistente.Add(propuesta);
        await db.SaveChangesAsync();

        return new Escenario(tenantA.Id, tenantB.Id, usuario.Id, propuesta.Id);
    }

    [Fact]
    public async Task UnaSesionDeOtroTenantNoVeLaPropuestaPorSqlCrudoNiPorEf()
    {
        var e = await SembrarAsync(nameof(UnaSesionDeOtroTenantNoVeLaPropuestaPorSqlCrudoNiPorEf));

        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenantB);
        await using var comando = cruda.CreateCommand();
        comando.CommandText = "SELECT count(*) FROM propuestas_asistente WHERE id_propuesta_asistente = $1";
        comando.Parameters.Add(new NpgsqlParameter { Value = e.IdPropuestaA });
        Assert.Equal(0L, (long)(await comando.ExecuteScalarAsync())!);

        await using var sesionB = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, e.IdTenantB));
        Assert.False(await sesionB.PropuestasAsistente.AnyAsync(p => p.Id == e.IdPropuestaA));

        await using var sesionA = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, e.IdTenantA));
        Assert.True(await sesionA.PropuestasAsistente.AnyAsync(p => p.Id == e.IdPropuestaA));
    }

    [Fact]
    public async Task UnaSesionDeOtroTenantNoPuedeActualizarLaPropuesta()
    {
        var e = await SembrarAsync(nameof(UnaSesionDeOtroTenantNoPuedeActualizarLaPropuesta));

        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenantB);
        await using var comando = cruda.CreateCommand();
        comando.CommandText = "UPDATE propuestas_asistente SET resumen = 'tocada por intruso' WHERE id_propuesta_asistente = $1";
        comando.Parameters.Add(new NpgsqlParameter { Value = e.IdPropuestaA });

        Assert.Equal(0, await comando.ExecuteNonQueryAsync());
    }

    [Fact]
    public async Task UnInsertConIdTenantAjenoSeRechazaPorLaPoliticaDeRls()
    {
        var e = await SembrarAsync(nameof(UnInsertConIdTenantAjenoSeRechazaPorLaPoliticaDeRls));

        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenantA);
        await using var comando = cruda.CreateCommand();
        comando.CommandText =
            "INSERT INTO propuestas_asistente (id_tenant, tipo, payload, resumen, estado, id_usuario_autor, vence_el, created_at, updated_at) " +
            "VALUES ($1, 'ajuste_de_stock', '{}', 'ajena', 'pendiente', $2, now(), now(), now())";
        comando.Parameters.Add(new NpgsqlParameter { Value = e.IdTenantB });
        comando.Parameters.Add(new NpgsqlParameter { Value = e.IdUsuarioA });

        var error = await Assert.ThrowsAsync<PostgresException>(() => comando.ExecuteNonQueryAsync());
        Assert.Equal("42501", error.SqlState);
    }

    [Theory]
    [InlineData("'pendiente'", "$2", "NULL", "ck_propuestas_asistente_resolucion")]
    [InlineData("'confirmada'", "NULL", "NULL", "ck_propuestas_asistente_resolucion")]
    [InlineData("'descartada'", "$2", "NULL", "ck_propuestas_asistente_resolucion")]
    [InlineData("'vencida'", "NULL", "NULL", "ck_propuestas_asistente_resolucion")]
    [InlineData("'archivada'", "NULL", "NULL", "ck_propuestas_asistente_estado")]
    public async Task LosCheckDeLaTablaRechazanUnaResolucionIncompletaYUnEstadoDesconocido(
        string estado, string resolutor, string resuelta, string restriccion)
    {
        var e = await SembrarAsync(nameof(LosCheckDeLaTablaRechazanUnaResolucionIncompletaYUnEstadoDesconocido) + Guid.NewGuid().ToString("N")[..8]);

        await using var cruda = await fixture.AbrirConexionCrudaAsync("tenant", e.IdTenantA);
        await using var comando = cruda.CreateCommand();
        comando.CommandText =
            "INSERT INTO propuestas_asistente (id_tenant, tipo, payload, resumen, estado, id_usuario_autor, vence_el, " +
            $"id_usuario_resolvio, resuelta_el, created_at, updated_at) VALUES ($1, 'ajuste_de_stock', '{{}}', 'x', {estado}, $2, " +
            $"now(), {resolutor}, {resuelta}, now(), now())";
        comando.Parameters.Add(new NpgsqlParameter { Value = e.IdTenantA });
        comando.Parameters.Add(new NpgsqlParameter { Value = e.IdUsuarioA });

        var error = await Assert.ThrowsAsync<PostgresException>(() => comando.ExecuteNonQueryAsync());
        Assert.Equal("23514", error.SqlState);
        Assert.Equal(restriccion, error.ConstraintName);
    }
}
