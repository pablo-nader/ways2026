using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Domain.Clientes;
using Ways.Domain.Compras;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Multitenancy;

namespace Ways.IntegrationTests;

/// <summary>Las lecturas de proveedores, clientes y organización del conector MCP, por rol.</summary>
[Collection("Ways.IntegrationTests secuencial")]
public class ConectorMcpLecturasDeTercerosTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private const string ImporteDeCompra = "7.531,97";

    private readonly ApoyoDeConectorMcp _conector = new(fixture);

    private ApoyoDeConsultasMcp Apoyo => new(fixture, _conector);

    [Fact]
    public async Task ProveedorInfoNiegaTodoAlVendedorYReservaLaFichaAlAdmin()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-proveedor");
        var idProveedor = await apoyo.SembrarProveedorAsync(tenant, "Distribuidora sembrada");
        var area = await apoyo.SembrarAreaAsync(tenant, "Área de compras");
        var idArticulo = await apoyo.SembrarArticuloAsync(tenant, "Artículo comprado", "COMP1", area);
        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);
        await apoyo.SembrarCompraAsync(
            tenant, idProveedor, sesion.IdUsuario(RolConocido.Admin), EstadoCompra.Confirmada, DateTimeOffset.UtcNow.AddDays(-1),
            DateOnly.FromDateTime(DateTime.UtcNow), "0001-00000001",
            [new ApoyoDeConsultasMcp.LineaDeCompraSembrada(idArticulo, 1m, 7531.97m)]);

        foreach (var seccion in new[] { "ficha", "notas_de_credito", "pagos_disponibles", "saldo", "cuenta_corriente" })
        {
            var negado = await sesion.LlamarAsync(
                RolConocido.Vendedor, "proveedor_info", new { idProveedor, secciones = new[] { seccion } });
            Assert.True(negado.EsError);
            Assert.DoesNotContain(ImporteDeCompra, negado.Texto, StringComparison.Ordinal);
            Assert.DoesNotContain("Distribuidora sembrada", negado.Texto, StringComparison.Ordinal);
        }

        var saldo = await sesion.LeerAsync(
            RolConocido.Supervisor, "proveedor_info", new { idProveedor, secciones = new[] { "saldo", "cuenta_corriente" } });
        Assert.Contains("Distribuidora sembrada", saldo, StringComparison.Ordinal);
        Assert.Contains(ImporteDeCompra, saldo, StringComparison.Ordinal);

        var fichaDelSupervisor = await sesion.LlamarAsync(
            RolConocido.Supervisor, "proveedor_info", new { idProveedor, secciones = new[] { "saldo", "ficha" } });
        Assert.True(fichaDelSupervisor.EsError);
        Assert.Contains("ficha", fichaDelSupervisor.Texto, StringComparison.Ordinal);
        Assert.DoesNotContain(ImporteDeCompra, fichaDelSupervisor.Texto, StringComparison.Ordinal);

        var admin = await sesion.LeerAsync(
            RolConocido.Admin, "proveedor_info",
            new { idProveedor, secciones = new[] { "ficha", "notas_de_credito", "pagos_disponibles" } });
        Assert.Contains("Razón social: Distribuidora sembrada", admin, StringComparison.Ordinal);

        var ajeno = await apoyo.SembrarTenantAsync("lecturas-proveedor-ajeno");
        var idAjeno = await apoyo.SembrarProveedorAsync(ajeno, "Proveedor ajeno");
        var deOtro = await sesion.LlamarAsync(
            RolConocido.Admin, "proveedor_info", new { idProveedor = idAjeno, secciones = new[] { "saldo" } });
        var falta = await sesion.LlamarAsync(
            RolConocido.Admin, "proveedor_info", new { idProveedor = 999_999_999, secciones = new[] { "saldo" } });
        Assert.True(deOtro.EsError);
        Assert.Equal(
            falta.Texto.Replace("999999999", "N", StringComparison.Ordinal),
            deOtro.Texto.Replace($"{idAjeno}", "N", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ClientesSeBuscanConTopeYLaReliquidacionEsDeSupervision()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-clientes");
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, tenant.IdTenant)))
        {
            var plantilla = await db.Clientes.AsNoTracking().SingleAsync(c => c.Id == tenant.IdCliente);
            for (var i = 0; i < 31; i++)
            {
                db.Clientes.Add(new Cliente
                {
                    IdTenant = tenant.IdTenant, Numero = 100 + i, Nombre = $"Comprador {i:00}",
                    IdCondicionFiscal = plantilla.IdCondicionFiscal, IdListaPrecio = plantilla.IdListaPrecio, CreatedAt = DateTimeOffset.UtcNow,
                    UpdatedAt = DateTimeOffset.UtcNow
                });
            }

            await db.SaveChangesAsync();
        }

        int idCliente;
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, tenant.IdTenant)))
        {
            idCliente = await db.Clientes.Where(c => c.Numero == 100).Select(c => c.Id).SingleAsync();
        }

        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);

        var lista = await sesion.LeerAsync(RolConocido.Vendedor, "buscar_clientes", new { nombre = "Comprador" });
        Assert.Contains("Recortado: se muestran 30 de 31.", lista, StringComparison.Ordinal);

        var secciones = new[] { "ficha", "cuenta_corriente", "ventas_pendientes", "recibos" };
        var info = await sesion.LeerAsync(RolConocido.Vendedor, "cliente_info", new { idCliente, secciones });
        Assert.Contains("Cuenta corriente", info, StringComparison.Ordinal);
        Assert.Contains("Ventas pendientes de cobro", info, StringComparison.Ordinal);

        var reliquidar = new { idCliente, secciones = new[] { "ficha", "reliquidacion" } };
        var negado = await sesion.LlamarAsync(RolConocido.Vendedor, "cliente_info", reliquidar);
        Assert.True(negado.EsError);
        Assert.Contains("reliquidacion", negado.Texto, StringComparison.Ordinal);
        Assert.DoesNotContain("Documento:", negado.Texto, StringComparison.Ordinal);
        var vista = await sesion.LeerAsync(RolConocido.Supervisor, "cliente_info", reliquidar);
        Assert.Contains("Reliquidación", vista, StringComparison.Ordinal);

        var ajeno = await apoyo.SembrarTenantAsync("lecturas-clientes-ajeno");
        var deOtro = await sesion.LlamarAsync(RolConocido.Admin, "cliente_info", new { idCliente = ajeno.IdCliente });
        var falta = await sesion.LlamarAsync(RolConocido.Admin, "cliente_info", new { idCliente = 999_999_999 });
        Assert.True(deOtro.EsError);
        Assert.Equal(
            falta.Texto.Replace("999999999", "N", StringComparison.Ordinal),
            deOtro.Texto.Replace($"{ajeno.IdCliente}", "N", StringComparison.Ordinal));
    }

    [Fact]
    public async Task OrganizacionAplicaLaPoliticaDeCadaSeccion()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-organizacion");
        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);
        var idEmpresa = tenant.IdEmpresa;

        foreach (var argumentos in new object[]
        {
            new { seccion = "puntos_de_venta" }, new { seccion = "sucursales" }, new { seccion = "parametros", idEmpresa },
            new { seccion = "parametros", idEmpresa, clave = "zona_horaria" }
        })
        {
            await sesion.LeerAsync(RolConocido.Vendedor, "organizacion", argumentos);
        }

        foreach (var argumentos in new object[]
        {
            new { seccion = "empresas" }, new { seccion = "vitrina", idEmpresa }, new { seccion = "usuarios" },
            new { seccion = "roles" }, new { seccion = "puntos_de_venta", id = tenant.IdPuntoVenta }
        })
        {
            var negado = await sesion.LlamarAsync(RolConocido.Supervisor, "organizacion", argumentos);
            Assert.True(negado.EsError, negado.Texto);
            Assert.Contains("Tu rol no puede ver", negado.Texto, StringComparison.Ordinal);
            await sesion.LeerAsync(RolConocido.Admin, "organizacion", argumentos);
        }

        var usuarios = await sesion.LeerAsync(RolConocido.Admin, "organizacion", new { seccion = "usuarios" });
        Assert.Contains("@ways.test", usuarios, StringComparison.Ordinal);

        var desconocida = await sesion.LlamarAsync(RolConocido.Admin, "organizacion", new { seccion = "impresoras" });
        Assert.Contains("puntos_de_venta", desconocida.Texto, StringComparison.Ordinal);
    }
}
