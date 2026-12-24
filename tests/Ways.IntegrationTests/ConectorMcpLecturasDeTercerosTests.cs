using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Domain.Clientes;
using Ways.Domain.Compras;
using Ways.Domain.Pagos;
using Ways.Domain.Catalogos;
using Ways.Domain.CuentaCorriente;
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

    [Fact]
    public async Task CadaLecturaDeTercerosRespondeSegunElRol()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-matriz-terceros");
        var idProveedor = await apoyo.SembrarProveedorAsync(tenant, "Proveedor de la matriz");
        var idCliente = await SembrarClienteAsync(tenant, 500, "Cliente de la matriz");
        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);

        foreach (var rol in SesionDeLecturas.Roles)
        {
            var proveedor = await sesion.LlamarAsync(rol, "proveedor_info", new { idProveedor, secciones = new[] { "saldo" } });
            Assert.Equal(rol == RolConocido.Vendedor, proveedor.EsError);
            Assert.Equal(rol != RolConocido.Vendedor, proveedor.Texto.Contains("Saldo:", StringComparison.Ordinal));

            var clientes = await sesion.LeerAsync(rol, "buscar_clientes", new { nombre = "Cliente de la matriz" });
            Assert.Contains("Clientes: 1 en total", clientes, StringComparison.Ordinal);
            Assert.Contains("| 500 | Cliente de la matriz |", clientes, StringComparison.Ordinal);

            var ficha = await sesion.LeerAsync(rol, "cliente_info", new { idCliente });
            Assert.Contains("Documento:", ficha, StringComparison.Ordinal);

            var puntos = await sesion.LeerAsync(rol, "organizacion", new { seccion = "puntos_de_venta" });
            Assert.Contains($"\n{tenant.IdPuntoVenta} | ", puntos, StringComparison.Ordinal);
            var usuarios = await sesion.LlamarAsync(rol, "organizacion", new { seccion = "usuarios" });
            Assert.Equal(rol != RolConocido.Admin, usuarios.EsError);
            Assert.Equal(rol == RolConocido.Admin, usuarios.Texto.Contains("@ways.test", StringComparison.Ordinal));
        }
    }

    [Fact]
    public async Task BuscarClientesNoMuestraLosDeOtroTenantNiLosIdsAjenosDeOrganizacionSeDistinguen()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-ids-organizacion");
        var ajeno = await apoyo.SembrarTenantAsync("lecturas-ids-organizacion-ajeno");
        await SembrarClienteAsync(tenant, 600, "Cliente propio");
        await SembrarClienteAsync(ajeno, 601, "Cliente del otro tenant");
        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);
        var idUsuarioAjeno = (await apoyo.SembrarUsuarioAsync(ajeno, RolConocido.Admin)).IdUsuario;
        int idSucursalAjena;
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ajeno.IdTenant)))
        {
            idSucursalAjena = await SucursalDePrueba.DeAsync(db, ajeno.IdPuntoVenta);
        }

        var clientes = await sesion.LeerAsync(RolConocido.Admin, "buscar_clientes", new { nombre = "Cliente" });
        Assert.Contains("Cliente propio", clientes, StringComparison.Ordinal);
        Assert.DoesNotContain("Cliente del otro tenant", clientes, StringComparison.Ordinal);

        var idEmpresa = tenant.IdEmpresa;
        var casos = new (int Ajeno, Func<int, object> Argumentos)[]
        {
            (ajeno.IdPuntoVenta, id => new { seccion = "puntos_de_venta", id }),
            (ajeno.IdEmpresa, id => new { seccion = "empresas", id }),
            (idUsuarioAjeno, id => new { seccion = "usuarios", id }),
            (ajeno.IdEmpresa, id => new { seccion = "sucursales", idEmpresa = id }),
            (ajeno.IdEmpresa, id => new { seccion = "vitrina", idEmpresa = id }),
            (ajeno.IdEmpresa, id => new { seccion = "parametros", idEmpresa = id }),
            (ajeno.IdEmpresa, id => new { seccion = "parametros", idEmpresa = id, clave = "zona_horaria" }),
            (ajeno.IdPuntoVenta, id => new { seccion = "parametros", idEmpresa, clave = "zona_horaria", idPuntoVenta = id }),
            (idSucursalAjena, id => new { seccion = "parametros", idEmpresa, clave = "zona_horaria", idSucursal = id })
        };

        foreach (var (idAjeno, argumentos) in casos)
        {
            await ComparacionDeIds.RespondeComoInexistenteAsync(sesion, "organizacion", idAjeno, argumentos);
        }
    }

    [Fact]
    public async Task ReliquidacionListaPrimeroElConsumoMasNuevoYLaPaginaCeroEsLaPrimera()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-orden");
        var area = await apoyo.SembrarAreaAsync(tenant, "Área de consumos");
        var idArticulo = await apoyo.SembrarArticuloAsync(tenant, "Artículo fiado", "FIADO1", area);
        var idProveedor = await apoyo.SembrarProveedorAsync(tenant, "Proveedor paginado");
        var idCliente = await SembrarClienteAsync(tenant, 700, "Cliente fiado");
        await apoyo.SembrarPrecioAsync(
            tenant, idArticulo, await apoyo.IdDeLaListaGeneralAsync(tenant), 150m, DateTimeOffset.UtcNow.AddDays(-1));
        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);
        var idEmpleado = sesion.IdUsuario(RolConocido.Admin);

        var ventas = new List<int>();
        foreach (var diasAtras in new[] { 20, 2 })
        {
            var fecha = DateTimeOffset.UtcNow.AddDays(-diasAtras);
            await apoyo.SembrarComprobanteConLineasAsync(
                tenant, fecha, idEmpleado, [new ApoyoDeConsultasMcp.LineaSembrada(idArticulo, "Línea fiada", area, 1m, 100m)]);
            await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, tenant.IdTenant));
            var idVenta = await db.ComprobantesVenta.MaxAsync(v => v.Id);
            await db.ComprobantesVenta.Where(v => v.Id == idVenta).ExecuteUpdateAsync(v => v.SetProperty(x => x.IdCliente, idCliente));
            db.MovimientosCuentaCorriente.Add(new MovimientoCuentaCorriente
            {
                IdTenant = tenant.IdTenant, IdCliente = idCliente, Fecha = fecha, IdPuntoVenta = tenant.IdPuntoVenta,
                IdEmpleado = idEmpleado, Tipo = TipoMovimientoCc.Consumo, IdComprobanteVenta = idVenta, Importe = 100m,
                SaldoResultante = 0m
            });
            await db.SaveChangesAsync();
            ventas.Add(idVenta);
        }

        var vista = await sesion.LeerAsync(
            RolConocido.Supervisor, "cliente_info", new { idCliente, secciones = new[] { "reliquidacion" } });
        var masNuevo = vista.IndexOf($"\n{ventas[1]} | ", StringComparison.Ordinal);
        var masViejo = vista.IndexOf($"\n{ventas[0]} | ", StringComparison.Ordinal);
        Assert.True(masNuevo >= 0 && masViejo > masNuevo, vista);

        var cuenta = new[] { "cuenta_corriente" };
        var primera = await sesion.LeerAsync(RolConocido.Admin, "proveedor_info", new { idProveedor, secciones = cuenta, pagina = 1 });
        foreach (var pagina in new[] { 0, -3 })
        {
            Assert.Equal(
                primera,
                await sesion.LeerAsync(RolConocido.Admin, "proveedor_info", new { idProveedor, secciones = cuenta, pagina }));
        }
    }

    [Fact]
    public async Task ElSupervisorEligeElProveedorPorNombreYElVendedorNo()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-proveedor-nombre");
        var unico = await apoyo.SembrarProveedorAsync(tenant, "Almacén Único del Sur");
        for (var i = 0; i < 11; i++)
        {
            await apoyo.SembrarProveedorAsync(tenant, $"Mayorista repetido {i:00}");
        }

        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);
        var saldo = new[] { "saldo" };

        var porNombre = await sesion.LeerAsync(RolConocido.Supervisor, "proveedor_info", new { nombre = "unico del", secciones = saldo });
        Assert.Contains($"Proveedor Almacén Único del Sur (id {unico})", porNombre, StringComparison.Ordinal);

        var varios = await sesion.LlamarAsync(
            RolConocido.Supervisor, "proveedor_info", new { nombre = "Mayorista", secciones = saldo });
        Assert.True(varios.EsError);
        Assert.Contains("coincide con 11 proveedores", varios.Texto, StringComparison.Ordinal);
        Assert.Contains("Mayorista repetido 09; y más.", varios.Texto, StringComparison.Ordinal);
        Assert.DoesNotContain("Mayorista repetido 10", varios.Texto, StringComparison.Ordinal);

        var ninguno = await sesion.LlamarAsync(
            RolConocido.Supervisor, "proveedor_info", new { nombre = "inexistente", secciones = saldo });
        Assert.Contains("Ningún proveedor activo coincide con 'inexistente'.", ninguno.Texto, StringComparison.Ordinal);

        foreach (var argumentos in new object[]
        {
            new { secciones = saldo }, new { idProveedor = unico, nombre = "Único", secciones = saldo }
        })
        {
            var rechazo = await sesion.LlamarAsync(RolConocido.Supervisor, "proveedor_info", argumentos);
            Assert.True(rechazo.EsError);
            Assert.Contains("uno solo de los dos", rechazo.Texto, StringComparison.Ordinal);
        }

        var vendedor = await sesion.LlamarAsync(
            RolConocido.Vendedor, "proveedor_info", new { nombre = "Mayorista", secciones = saldo });
        Assert.True(vendedor.EsError);
        Assert.Contains("Tu rol no puede ver", vendedor.Texto, StringComparison.Ordinal);
        Assert.DoesNotContain("Mayorista repetido", vendedor.Texto, StringComparison.Ordinal);
    }

    [Fact]
    public async Task LosParametrosDeMargenYComisionNoSeLeMuestranAlVendedor()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-parametros");
        var idEmpresa = tenant.IdEmpresa;
        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, tenant.IdTenant)))
        {
            var claves = new[] { "margen_minimo_costo_porcentaje", "comision_porcentaje" };
            db.Parametros.RemoveRange(await db.Parametros.Where(p => claves.Contains(p.Clave)).ToListAsync());
            db.Parametros.AddRange(claves.Select((clave, i) => new Parametro
            {
                IdTenant = tenant.IdTenant, IdEmpresa = idEmpresa, Clave = clave, Valor = i == 0 ? "41.5" : "43.5",
                CreatedAt = DateTimeOffset.UtcNow, UpdatedAt = DateTimeOffset.UtcNow
            }));
            await db.SaveChangesAsync();
        }

        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);

        foreach (var (clave, valor) in new[] { ("margen_minimo_costo_porcentaje", "41.5"), ("comision_porcentaje", "43.5") })
        {
            var argumentos = new { seccion = "parametros", idEmpresa, clave };
            var negado = await sesion.LlamarAsync(RolConocido.Vendedor, "organizacion", argumentos);
            Assert.True(negado.EsError, negado.Texto);
            Assert.DoesNotContain(valor, negado.Texto, StringComparison.Ordinal);
            Assert.Contains(valor, await sesion.LeerAsync(RolConocido.Supervisor, "organizacion", argumentos), StringComparison.Ordinal);
        }

        var listado = new { seccion = "parametros", idEmpresa };
        var vendedor = await sesion.LeerAsync(RolConocido.Vendedor, "organizacion", listado);
        Assert.DoesNotContain("margen_minimo", vendedor, StringComparison.Ordinal);
        Assert.DoesNotContain("comision_porcentaje", vendedor, StringComparison.Ordinal);
        Assert.Contains("Tu rol no ve algunos parámetros", vendedor, StringComparison.Ordinal);
        var admin = await sesion.LeerAsync(RolConocido.Admin, "organizacion", listado);
        Assert.Contains("comision_porcentaje | 43.5", admin, StringComparison.Ordinal);
        Assert.DoesNotContain("Tu rol no ve", admin, StringComparison.Ordinal);
    }

    [Fact]
    public async Task OrganizacionRechazaLosArgumentosQueLaSeccionNoUsa()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-organizacion-argumentos");
        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);
        var idEmpresa = tenant.IdEmpresa;

        foreach (var (argumentos, rechazado) in new (object, string)[]
        {
            (new { seccion = "puntos_de_venta", idEmpresa }, "idEmpresa"),
            (new { seccion = "sucursales", id = 1 }, "id"),
            (new { seccion = "parametros", idEmpresa, idPuntoVenta = tenant.IdPuntoVenta }, "idPuntoVenta"),
            (new { seccion = "empresas", clave = "zona_horaria" }, "clave"),
            (new { seccion = "vitrina", idEmpresa, idSucursal = 1 }, "idSucursal"),
            (new { seccion = "usuarios", id = 1, busqueda = "a" }, "busqueda"),
            (new { seccion = "roles", pagina = 2 }, "pagina")
        })
        {
            var resultado = await sesion.LlamarAsync(RolConocido.Admin, "organizacion", argumentos);
            Assert.True(resultado.EsError, resultado.Texto);
            Assert.Contains($"no admite: {rechazado}.", resultado.Texto, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task LaActualizacionDePreciosSeResumeYLosHorariosNombranSuZona()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-actualizacion");
        var idProveedor = await apoyo.SembrarProveedorAsync(tenant, "Proveedor con horarios");
        var idCliente = await SembrarClienteAsync(tenant, 800, "Cliente actualizado");
        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);
        var idEmpleado = sesion.IdUsuario(RolConocido.Admin);

        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, tenant.IdTenant)))
        {
            MovimientoCuentaCorriente Fila(string detalle) => new()
            {
                IdTenant = tenant.IdTenant, IdCliente = idCliente, Fecha = DateTimeOffset.UtcNow.AddMinutes(-5),
                IdPuntoVenta = tenant.IdPuntoVenta, IdEmpleado = idEmpleado, Tipo = TipoMovimientoCc.ActualizacionPrecios,
                Importe = 1m, SaldoResultante = 1m, Detalle = detalle
            };
            db.MovimientosCuentaCorriente.AddRange(
                Fila("""[{"IdMovimiento":1},{"IdMovimiento":2},{"IdMovimiento":3}]"""), Fila("texto ilegible {"));
            await db.SaveChangesAsync();
        }

        var cliente = await sesion.LeerAsync(
            RolConocido.Vendedor, "cliente_info", new { idCliente, secciones = new[] { "cuenta_corriente" } });
        Assert.Contains("actualización de precios de 3 consumos", cliente, StringComparison.Ordinal);
        Assert.Contains("| actualización de precios |", cliente, StringComparison.Ordinal);
        Assert.DoesNotContain("IdMovimiento", cliente, StringComparison.Ordinal);
        Assert.DoesNotContain("ilegible", cliente, StringComparison.Ordinal);
        Assert.Contains("Fechas y horas en America/Argentina/Buenos_Aires.", cliente, StringComparison.Ordinal);

        var proveedor = await sesion.LeerAsync(
            RolConocido.Supervisor, "proveedor_info", new { idProveedor, secciones = new[] { "cuenta_corriente" } });
        Assert.Contains("Fechas y horas en America/Argentina/Buenos_Aires.", proveedor, StringComparison.Ordinal);
    }

    [Fact]
    public async Task EnElTopeDelServicioLosDisponiblesDicenAlMenosYSuOrden()
    {
        var apoyo = Apoyo;
        var tenant = await apoyo.SembrarTenantAsync("lecturas-disponibles");
        var idProveedor = await apoyo.SembrarProveedorAsync(tenant, "Proveedor con cola");
        await using var sesion = await SesionDeLecturas.AbrirAsync(apoyo, _conector, tenant);
        var idEmpleado = sesion.IdUsuario(RolConocido.Admin);

        int idTipoNota;
        await using (var plataforma = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma))
        {
            idTipoNota = await plataforma.TiposComprobante
                .Where(t => t.Clase == ClaseComprobante.Compra && t.Signo < 0).Select(t => t.Id).FirstAsync();
        }

        await using (var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, tenant.IdTenant)))
        {
            var ahora = DateTimeOffset.UtcNow;
            for (var i = 0; i < 201; i++)
            {
                db.Pagos.Add(new Pago
                {
                    IdTenant = tenant.IdTenant, IdProveedor = idProveedor, Categoria = CategoriaPago.Proveedor,
                    IdEmpresa = tenant.IdEmpresa, IdPuntoVenta = tenant.IdPuntoVenta, IdEmpleado = idEmpleado,
                    OrigenFondos = OrigenFondosPago.Tesoreria, Importe = 10m, Concepto = $"Pago {i:000}", Fecha = ahora.AddMinutes(-500 + i), CreatedAt = ahora,
                    UpdatedAt = ahora
                });
                db.ComprobantesCompra.Add(new ComprobanteCompra
                {
                    IdTenant = tenant.IdTenant, IdProveedor = idProveedor, IdTipoComprobante = idTipoNota,
                    NumeroExterno = $"NC-{i:000}", FechaComprobante = new DateOnly(2026, 1, 1), FechaRecepcion = ahora,
                    IdPuntoVenta = tenant.IdPuntoVenta, IdEmpleado = idEmpleado, Subtotal = 10m, DescuentoTotal = 0m,
                    Total = 10m, Estado = EstadoCompra.Confirmada, CreatedAt = ahora, UpdatedAt = ahora
                });
            }

            await db.SaveChangesAsync();
        }

        var texto = await sesion.LeerAsync(
            RolConocido.Admin, "proveedor_info",
            new { idProveedor, secciones = new[] { "pagos_disponibles", "notas_de_credito" } });

        Assert.Contains("Pagos con disponible (los más antiguos primero)", texto, StringComparison.Ordinal);
        Assert.Contains("Notas de crédito disponibles (las más antiguas primero)", texto, StringComparison.Ordinal);
        Assert.Equal(2, texto.Split("Recortado: se muestran 50 de al menos 200.").Length - 1);
    }

    private async Task<int> SembrarClienteAsync(ApoyoDeConsultasMcp.TenantDeVentas tenant, int numero, string nombre)
    {
        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, tenant.IdTenant));
        var plantilla = await db.Clientes.AsNoTracking().SingleAsync(c => c.Id == tenant.IdCliente);
        var cliente = new Cliente
        {
            IdTenant = tenant.IdTenant, Numero = numero, Nombre = nombre, IdCondicionFiscal = plantilla.IdCondicionFiscal,
            IdListaPrecio = plantilla.IdListaPrecio, CreatedAt = DateTimeOffset.UtcNow, UpdatedAt = DateTimeOffset.UtcNow
        };
        db.Clientes.Add(cliente);
        await db.SaveChangesAsync();
        return cliente.Id;
    }
}
