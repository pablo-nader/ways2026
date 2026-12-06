using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Organizacion;
using Ways.Application.Pagos;
using Ways.Application.Usuarios;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Compras;
using Ways.Domain.Organizacion;
using Ways.Domain.Pagos;
using Ways.Domain.Plantel;
using Ways.Domain.Proveedores;
using Ways.Domain.CuentaCorriente;
using Ways.Infrastructure.Multitenancy;
using Ways.Infrastructure.Persistencia;

namespace Ways.IntegrationTests;

/// <summary>
/// <c>GET /api/pagos/administracion</c> contra Postgres: orden de TODA columna en las dos direcciones con desempate por id, páginas que
/// continúan el orden, totales de todo el conjunto filtrado, cada filtro y el resumen de aplicaciones por fila. La traducción a SQL
/// y la colación solo las prueba Postgres. Los textos del orden son ASCII con la misma capitalización a propósito: el test compara
/// con el orden ordinal y no depende de la colación de la base.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class PagosDeAdministracionListadoTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private static readonly JsonSerializerOptions OpcionesJson = new()
    {
        PropertyNameCaseInsensitive = true,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() }
    };

    /// <summary>Un pago sembrado: <c>Posicion</c> es el orden de alta (1 a 6), o sea el de id.</summary>
    private sealed record Sembrado(
        int Posicion, int Id, string? Destinatario, CategoriaPago Categoria, string Concepto, string Medio,
        OrigenFondosPago Origen, string? PuntoVenta, decimal Importe, decimal? SinAplicar);

    private sealed record Contexto(HttpClient Admin, int IdTenant, int IdProveedorMmm, int IdPersonal, int IdMedioEfectivo,
        int IdMedioTransferencia, List<Sembrado> Pagos, int IdEmpresa, int IdPuntoVentaPropio, int IdPuntoVentaZpv,
        int IdProveedorAaa);

    private static readonly DateTimeOffset Marca = new(2026, 6, 3, 23, 0, 0, TimeSpan.Zero);

    private static DateTimeOffset Dia(int dia) => new(2026, 6, dia, 12, 0, 0, TimeSpan.Zero);

    /// <code>
    /// pos destinatario categoria concepto medio  origen   pv       importe aplicado sinAplicar
    ///  1  Mmm          Proveedor Cc       Efect   Tesor.   (propio)  500    200 (A)    300
    ///  2  Aaa          Proveedor Aa       Transf  Tesor.   Zpv       500      0        500
    ///  3  Pers(person) Sueldos   Dd       Efect   Tesor.   -         100      -        -
    ///  4  -            Servicios Bb       Transf  Caja     (propio)   80      -        -
    ///  5  Mmm          Proveedor Ee       Efect   Tesor.   (propio)  250    100 (A)+150 (B)  0
    ///  6  -            Otros     Ff       Efect   Tesor.   -          75      -        -
    /// </code>
    /// Los pagos 1 y 2 empatan en importe, 1 y 5 en destinatario: el desempate por id se ve en las dos direcciones.
    /// Conciliación hasta el día 3: los pagos 1 a 3 están conciliados; el 4, de un turno que cerró el día 4, no.
    private async Task<Contexto> PrepararAsync(string nombre)
    {
        using var root = fixture.CreateClient();
        var loginRoot = await root.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin("test@test.com", "root"));
        Assert.Equal(HttpStatusCode.OK, loginRoot.StatusCode);

        var mailAdmin = $"{nombre.ToLowerInvariant()}@ways.test";
        var respuesta = await root.PostAsJsonAsync(
            "/api/plataforma/tenants",
            new SolicitudDeAprovisionamiento(nombre, $"{nombre} SA", "Local 1", mailAdmin, ModoPuntoVenta.Web));
        Assert.Equal(HttpStatusCode.Created, respuesta.StatusCode);
        var resultado = (await respuesta.Content.ReadFromJsonAsync<ResultadoAprovisionamiento>())!;

        var admin = fixture.CreateClient();
        Assert.Equal(
            HttpStatusCode.OK,
            (await admin.PostAsJsonAsync("/api/auth/login", new SolicitudDeLogin(mailAdmin, resultado.PasswordTemporal))).StatusCode);

        var ahora = DateTimeOffset.UtcNow;
        await using var plataforma = fixture.CrearContextoDeAplicacion(TenantActualFijo.Plataforma);
        var condicion = new CondicionFiscal { Codigo = $"{nombre}-CF", Nombre = nombre, CreatedAt = ahora, UpdatedAt = ahora };
        plataforma.CondicionesFiscales.Add(condicion);
        await plataforma.SaveChangesAsync();
        var idTipoFactura = await plataforma.TiposComprobante.Where(t => t.Codigo == "C-FA").Select(t => t.Id).SingleAsync();

        await using var db = fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, resultado.IdTenant));
        var idAdmin = await db.Usuarios.Select(u => u.Id).FirstAsync();
        var idMedioEfectivo = await db.MediosPago
            .Where(m => m.Comportamiento == ComportamientoMedioPago.Efectivo).Select(m => m.Id).FirstAsync();
        var transferencia = new MedioPago
        {
            Nombre = "Xfer", Orden = 98, Comportamiento = ComportamientoMedioPago.Efectivo, AdmiteVuelto = false,
            RequiereReferencia = false, Activo = true, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.MediosPago.Add(transferencia);

        var pvPropio = await db.PuntosVenta.FirstAsync();
        var pvZpv = new PuntoVenta
        {
            IdTenant = resultado.IdTenant, IdEmpresa = resultado.IdEmpresa, IdSucursal = pvPropio.IdSucursal, Nombre = "Zpv",
            Modo = ModoPuntoVenta.Web, CreatedAt = ahora, UpdatedAt = ahora
        };
        var mmm = new Proveedor
        {
            IdTenant = resultado.IdTenant, RazonSocial = "Mmm", IdCondicionFiscal = condicion.Id, CreatedAt = ahora, UpdatedAt = ahora
        };
        var aaa = new Proveedor
        {
            IdTenant = resultado.IdTenant, RazonSocial = "Aaa", IdCondicionFiscal = condicion.Id, CreatedAt = ahora, UpdatedAt = ahora
        };
        var personal = new Personal
        {
            IdTenant = resultado.IdTenant, Nombre = "Pers", ValorHora = 0m, CreatedAt = ahora, UpdatedAt = ahora
        };
        db.AddRange(pvZpv, mmm, aaa, personal);
        await db.SaveChangesAsync();

        var movimiento = new MovimientoPersonal
        {
            IdTenant = resultado.IdTenant, IdPersonal = personal.Id, IdEmpleado = idAdmin, Fecha = new DateOnly(2026, 6, 3),
            Tipo = TipoMovimientoPersonal.Pago, Importe = -100m, SaldoResultante = -100m, CreatedAt = ahora
        };
        var turno = new TurnoCaja
        {
            IdTenant = resultado.IdTenant, IdPuntoVenta = pvPropio.Id, IdEmpleadoApertura = idAdmin, IdEmpleadoCierre = idAdmin,
            FechaApertura = Dia(4).AddHours(-8), FechaCierre = Dia(4), FondoInicial = 0m, Estado = EstadoTurno.Cerrado,
            IdMedioPagoEfectivo = idMedioEfectivo, CreatedAt = Dia(4), UpdatedAt = Dia(4)
        };
        db.AddRange(movimiento, turno);
        await db.SaveChangesAsync();

        ComprobanteCompra Compra(string numero) => new()
        {
            IdTenant = resultado.IdTenant, IdPuntoVenta = pvPropio.Id, IdEmpleado = idAdmin, IdProveedor = mmm.Id, IdTipoComprobante = idTipoFactura,
            NumeroExterno = numero, Estado = EstadoCompra.Confirmada, FechaRecepcion = ahora, FechaComprobante = new DateOnly(2026, 6, 1),
            Total = 1000m, CreatedAt = ahora, UpdatedAt = ahora
        };
        var compraA = Compra("0001-00000001");
        var compraB = Compra("0001-00000002");
        db.ComprobantesCompra.AddRange(compraA, compraB);
        await db.SaveChangesAsync();

        (int Dia, int? IdProveedor, int? IdMovimiento, CategoriaPago Categoria, string Concepto, int IdMedio, OrigenFondosPago Origen,
            int? IdPv, int? IdTurno, decimal Importe)[] definicion =
        [
            (1, mmm.Id, null, CategoriaPago.Proveedor, "Cc", idMedioEfectivo, OrigenFondosPago.Tesoreria, pvPropio.Id, null, 500m),
            (2, aaa.Id, null, CategoriaPago.Proveedor, "Aa", transferencia.Id, OrigenFondosPago.Tesoreria, pvZpv.Id, null, 500m),
            (3, null, movimiento.Id, CategoriaPago.Sueldos, "Dd", idMedioEfectivo, OrigenFondosPago.Tesoreria, null, null, 100m),
            (4, null, null, CategoriaPago.Servicios, "Bb", transferencia.Id, OrigenFondosPago.CajaTurno, pvPropio.Id, turno.Id, 80m),
            (5, mmm.Id, null, CategoriaPago.Proveedor, "Ee", idMedioEfectivo, OrigenFondosPago.Tesoreria, pvPropio.Id, null, 250m),
            (6, null, null, CategoriaPago.Otros, "Ff", idMedioEfectivo, OrigenFondosPago.Tesoreria, null, null, 75m),
        ];

        var ids = new List<int>();
        foreach (var d in definicion)
        {
            var pago = new Pago
            {
                IdTenant = resultado.IdTenant, Fecha = Dia(d.Dia), IdEmpresa = resultado.IdEmpresa, IdPuntoVenta = d.IdPv,
                IdTurnoCaja = d.IdTurno, IdEmpleado = idAdmin, Categoria = d.Categoria, IdProveedor = d.IdProveedor,
                IdMovimientoPersonal = d.IdMovimiento, OrigenFondos = d.Origen, Concepto = d.Concepto, Importe = d.Importe,
                CreatedAt = Dia(d.Dia), UpdatedAt = Dia(d.Dia)
            };
            db.Pagos.Add(pago);
            await db.SaveChangesAsync();
            db.ItemsPago.Add(new ItemPago
            {
                IdTenant = resultado.IdTenant, IdPago = pago.Id, IdMedioPago = d.IdMedio, Importe = d.Importe,
                CreatedAt = Dia(d.Dia), UpdatedAt = Dia(d.Dia)
            });
            ids.Add(pago.Id);
        }

        AplicacionPago Aplicacion(int posicion, ComprobanteCompra compra, decimal importe) => new()
        {
            IdTenant = resultado.IdTenant, IdPago = ids[posicion - 1], IdComprobanteCompra = compra.Id, Importe = importe,
            Origen = OrigenAplicacionPago.PagoDeCompra, IdEmpleado = idAdmin, Fecha = Dia(posicion), CreatedAt = Dia(posicion),
            UpdatedAt = Dia(posicion)
        };
        db.AplicacionesPago.AddRange(Aplicacion(1, compraA, 200m), Aplicacion(5, compraA, 100m), Aplicacion(5, compraB, 150m));
        db.ConciliacionesTesoreria.Add(new ConciliacionTesoreria
        {
            IdTenant = resultado.IdTenant, IdEmpresa = resultado.IdEmpresa, Hasta = Marca, IdUsuario = idAdmin, CreadoEl = ahora
        });
        await db.SaveChangesAsync();

        var pvPropioNombre = pvPropio.Nombre;
        var nombreEfectivo = await db.MediosPago.Where(m => m.Id == idMedioEfectivo).Select(m => m.Nombre).SingleAsync();
        var sembrados = new List<Sembrado>
        {
            new(1, ids[0], "Mmm", CategoriaPago.Proveedor, "Cc", nombreEfectivo, OrigenFondosPago.Tesoreria, pvPropioNombre, 500m, 300m),
            new(2, ids[1], "Aaa", CategoriaPago.Proveedor, "Aa", "Xfer", OrigenFondosPago.Tesoreria, "Zpv", 500m, 500m),
            new(3, ids[2], "Pers", CategoriaPago.Sueldos, "Dd", nombreEfectivo, OrigenFondosPago.Tesoreria, null, 100m, null),
            new(4, ids[3], null, CategoriaPago.Servicios, "Bb", "Xfer", OrigenFondosPago.CajaTurno, pvPropioNombre, 80m, null),
            new(5, ids[4], "Mmm", CategoriaPago.Proveedor, "Ee", nombreEfectivo, OrigenFondosPago.Tesoreria, pvPropioNombre, 250m, 0m),
            new(6, ids[5], null, CategoriaPago.Otros, "Ff", nombreEfectivo, OrigenFondosPago.Tesoreria, null, 75m, null),
        };

        return new Contexto(admin, resultado.IdTenant, mmm.Id, personal.Id, idMedioEfectivo, transferencia.Id, sembrados,
            resultado.IdEmpresa, pvPropio.Id, pvZpv.Id, aaa.Id);
    }

    private WaysDbContext AbrirBase(Contexto ctx) =>
        fixture.CrearContextoDeAplicacion(new TenantActualFijo(ModoDeAcceso.Tenant, ctx.IdTenant));

    /// <summary>Siembra un pago de Otros desde la tesorería, sin proveedor ni punto de venta, con una línea por cada medio
    /// pedido; el importe es la suma de las líneas.</summary>
    private async Task<int> SembrarPagoAsync(Contexto ctx, string concepto, params (int IdMedio, decimal Importe)[] lineas)
    {
        await using var db = AbrirBase(ctx);
        var idAdmin = await db.Usuarios.Select(u => u.Id).FirstAsync();
        var idEmpresa = ctx.IdEmpresa;
        var pago = new Pago
        {
            IdTenant = ctx.IdTenant, Fecha = Dia(7), IdEmpresa = idEmpresa, IdEmpleado = idAdmin, Categoria = CategoriaPago.Otros,
            OrigenFondos = OrigenFondosPago.Tesoreria, Concepto = concepto, Importe = lineas.Sum(l => l.Importe),
            CreatedAt = Dia(7), UpdatedAt = Dia(7)
        };
        db.Pagos.Add(pago);
        await db.SaveChangesAsync();
        foreach (var (idMedio, importe) in lineas)
        {
            db.ItemsPago.Add(new ItemPago
            {
                IdTenant = ctx.IdTenant, IdPago = pago.Id, IdMedioPago = idMedio, Importe = importe, CreatedAt = Dia(7),
                UpdatedAt = Dia(7)
            });
        }

        await db.SaveChangesAsync();
        return pago.Id;
    }

    private static List<int> Esperado(IEnumerable<Sembrado> pagos, Func<Sembrado, IComparable?> clave, bool descendente)
    {
        var conValor = pagos.Where(p => clave(p) is not null).ToList();
        var sinValor = pagos.Where(p => clave(p) is null).OrderBy(p => p.Posicion);
        var comparador = Comparer<IComparable?>.Create(
            (a, b) => a is string sa && b is string sb ? string.CompareOrdinal(sa, sb) : a!.CompareTo(b));
        var ordenados = descendente
            ? conValor.OrderByDescending(clave, comparador).ThenBy(p => p.Posicion)
            : conValor.OrderBy(clave, comparador).ThenBy(p => p.Posicion);
        return [.. ordenados.Concat(sinValor).Select(p => p.Id)];
    }

    private static async Task<PaginaDePagosDeAdministracion> ListarAsync(Contexto ctx, string consulta)
    {
        var respuesta = await ctx.Admin.GetAsync($"/api/pagos/administracion?{consulta}");
        var cuerpo = await respuesta.Content.ReadAsStringAsync();
        Assert.True(respuesta.StatusCode == HttpStatusCode.OK, cuerpo);
        return JsonSerializer.Deserialize<PaginaDePagosDeAdministracion>(cuerpo, OpcionesJson)!;
    }

    private static async Task<List<int>> RecorrerAsync(Contexto ctx, string orden, string direccion)
    {
        var ids = new List<int>();
        for (var pagina = 1; pagina <= 3; pagina++)
        {
            var p = await ListarAsync(ctx, $"orden={orden}&direccion={direccion}&pagina={pagina}&tamanio=2");
            ids.AddRange(p.Items.Select(i => i.Id));
        }

        return ids;
    }

    [Fact]
    public async Task CadaColumnaOrdenaTodoElConjuntoEnLasDosDireccionesYLasPaginasLoContinuan()
    {
        var ctx = await PrepararAsync(nameof(CadaColumnaOrdenaTodoElConjuntoEnLasDosDireccionesYLasPaginasLoContinuan));
        var pagos = ctx.Pagos;

        var casos = new (string Orden, Func<bool, List<int>> Esperado)[]
        {
            ("fecha", d => Esperado(pagos, p => (IComparable?)p.Posicion, d)),
            ("destinatario", d => Esperado(pagos, p => (IComparable?)p.Destinatario, d)),
            ("categoria", d => Esperado(pagos, p => (IComparable?)(p.Categoria switch
            {
                CategoriaPago.Proveedor => "Proveedor", CategoriaPago.Servicios => "Servicios", CategoriaPago.Sueldos => "Sueldos",
                _ => "Otros"
            }), d)),
            ("concepto", d => Esperado(pagos, p => (IComparable?)p.Concepto, d)),
            ("medio", d => Esperado(pagos, p => (IComparable?)p.Medio, d)),
            ("origen", d => Esperado(pagos, p => (IComparable?)(p.Origen == OrigenFondosPago.CajaTurno ? "Caja del turno" : "Tesorería"), d)),
            ("puntoVenta", d => Esperado(pagos, p => (IComparable?)p.PuntoVenta, d)),
            ("importe", d => Esperado(pagos, p => (IComparable?)p.Importe, d)),
            ("sinAplicar", d => Esperado(pagos, p => (IComparable?)p.SinAplicar, d)),
        };

        foreach (var (orden, esperado) in casos)
        {
            foreach (var descendente in new[] { false, true })
            {
                var direccion = descendente ? "descendente" : "ascendente";
                Assert.True(
                    esperado(descendente).SequenceEqual(await RecorrerAsync(ctx, orden, direccion)),
                    $"orden={orden} direccion={direccion}");
            }
        }
    }

    [Fact]
    public async Task SinOrdenVaPorFechaDescendente()
    {
        var ctx = await PrepararAsync(nameof(SinOrdenVaPorFechaDescendente));

        var pagina = await ListarAsync(ctx, "tamanio=50");

        Assert.Equal(ctx.Pagos.OrderByDescending(p => p.Posicion).Select(p => p.Id), pagina.Items.Select(i => i.Id));
    }

    [Fact]
    public async Task UnOrdenODireccionInvalidosSon400()
    {
        var ctx = await PrepararAsync(nameof(UnOrdenODireccionInvalidosSon400));

        foreach (var consulta in new[] { "orden=nada", "orden=fecha&direccion=arriba", "direccion=ascendente" })
        {
            var respuesta = await ctx.Admin.GetAsync($"/api/pagos/administracion?{consulta}");
            Assert.True(respuesta.StatusCode == HttpStatusCode.BadRequest, consulta);
        }
    }

    [Fact]
    public async Task LosTotalesSumanTodoElConjuntoFiltradoNoLaPagina()
    {
        var ctx = await PrepararAsync(nameof(LosTotalesSumanTodoElConjuntoFiltradoNoLaPagina));

        var todos = await ListarAsync(ctx, "pagina=1&tamanio=2");
        var proveedor = await ListarAsync(ctx, "categoria=Proveedor&pagina=2&tamanio=1");
        var vacio = await ListarAsync(ctx, "concepto=zzz");

        Assert.Equal(6, todos.Total);
        Assert.Equal(2, todos.Items.Count);
        Assert.Equal(1505m, todos.TotalImporte);
        Assert.Equal(800m, todos.TotalSinAplicar);
        Assert.Equal(3, proveedor.Total);
        Assert.Equal(1250m, proveedor.TotalImporte);
        Assert.Equal(800m, proveedor.TotalSinAplicar);
        Assert.Equal(0, vacio.Total);
        Assert.Equal(0m, vacio.TotalImporte);
        Assert.Equal(0m, vacio.TotalSinAplicar);
    }

    [Fact]
    public async Task CadaFiltroAcotaElConjuntoYLosTotales()
    {
        var ctx = await PrepararAsync(nameof(CadaFiltroAcotaElConjuntoYLosTotales));
        var idsPorPosicion = ctx.Pagos.ToDictionary(p => p.Posicion, p => p.Id);

        async Task<PaginaDePagosDeAdministracion> Con(string consulta) => await ListarAsync(ctx, $"{consulta}&tamanio=50");
        static List<int> Posiciones(PaginaDePagosDeAdministracion p, Dictionary<int, int> porPosicion) =>
            [.. p.Items.Select(i => porPosicion.First(kv => kv.Value == i.Id).Key).Order()];

        Assert.Equal([1, 5], Posiciones(await Con($"idProveedor={ctx.IdProveedorMmm}"), idsPorPosicion));
        Assert.Equal([3], Posiciones(await Con($"idPersonal={ctx.IdPersonal}"), idsPorPosicion));
        Assert.Equal([2, 4], Posiciones(await Con($"idMedioPago={ctx.IdMedioTransferencia}"), idsPorPosicion));
        Assert.Equal([1, 3, 5, 6], Posiciones(await Con($"idMedioPago={ctx.IdMedioEfectivo}"), idsPorPosicion));
        Assert.Equal([2], Posiciones(await Con("concepto=aA"), idsPorPosicion));
        Assert.Equal([4], Posiciones(await Con("categoria=Servicios"), idsPorPosicion));
        Assert.Equal([4], Posiciones(await Con("origenFondos=CajaTurno"), idsPorPosicion));
        Assert.Empty((await Con("concepto=%")).Items);

        var delProveedor = await Con($"idProveedor={ctx.IdProveedorMmm}");
        Assert.Equal(750m, delProveedor.TotalImporte);
        Assert.Equal(300m, delProveedor.TotalSinAplicar);
    }

    private static List<int> Posiciones(Contexto ctx, PaginaDePagosDeAdministracion pagina) =>
        [.. pagina.Items.Select(i => ctx.Pagos.First(p => p.Id == i.Id).Posicion).Order()];

    private static List<int> PosicionesEnOrden(Contexto ctx, PaginaDePagosDeAdministracion pagina) =>
        [.. pagina.Items.Select(i => ctx.Pagos.First(p => p.Id == i.Id).Posicion)];

    [Fact]
    public async Task UnCatalogoDadoDeBajaDejaElPagoListadoConNombreNuloYLosFiltrosPorEseIdNoDevuelvenNada()
    {
        var ctx = await PrepararAsync(nameof(UnCatalogoDadoDeBajaDejaElPagoListadoConNombreNuloYLosFiltrosPorEseIdNoDevuelvenNada));
        await using (var db = AbrirBase(ctx))
        {
            var baja = DateTimeOffset.UtcNow;
            await db.Proveedores.Where(p => p.Id == ctx.IdProveedorMmm).ExecuteUpdateAsync(s => s.SetProperty(p => p.DeletedAt, baja));
            await db.Personal.Where(p => p.Id == ctx.IdPersonal).ExecuteUpdateAsync(s => s.SetProperty(p => p.DeletedAt, baja));
            await db.MediosPago.Where(m => m.Id == ctx.IdMedioTransferencia).ExecuteUpdateAsync(s => s.SetProperty(m => m.DeletedAt, baja));
            await db.PuntosVenta.Where(p => p.Id == ctx.IdPuntoVentaZpv).ExecuteUpdateAsync(s => s.SetProperty(p => p.DeletedAt, baja));
        }

        var todos = await ListarAsync(ctx, "tamanio=50");
        Assert.Equal(6, todos.Total);
        Assert.Equal(6, todos.Items.Count);
        var porPosicion = todos.Items.ToDictionary(i => ctx.Pagos.First(p => p.Id == i.Id).Posicion);
        Assert.Null(porPosicion[1].NombreProveedor);
        Assert.Null(porPosicion[5].NombreProveedor);
        Assert.Equal("Aaa", porPosicion[2].NombreProveedor);
        Assert.Null(porPosicion[3].NombrePersonal);
        Assert.Null(porPosicion[2].NombreMedioPago);
        Assert.Null(porPosicion[4].NombreMedioPago);
        Assert.NotNull(porPosicion[1].NombreMedioPago);

        Assert.Equal(0, (await ListarAsync(ctx, $"idProveedor={ctx.IdProveedorMmm}&tamanio=50")).Total);
        Assert.Equal(0, (await ListarAsync(ctx, $"idPersonal={ctx.IdPersonal}&tamanio=50")).Total);
        var medio = await ListarAsync(ctx, $"idMedioPago={ctx.IdMedioTransferencia}&tamanio=50");
        Assert.Equal(0, medio.Total);
        Assert.Empty(medio.Items);
        Assert.Equal([2], Posiciones(ctx, await ListarAsync(ctx, $"idProveedor={ctx.IdProveedorAaa}&tamanio=50")));

        foreach (var direccion in new[] { "ascendente", "descendente" })
        {
            var destinatario = await ListarAsync(ctx, $"orden=destinatario&direccion={direccion}&tamanio=50");
            Assert.Equal([2, 1, 3, 4, 5, 6], PosicionesEnOrden(ctx, destinatario));
            var medios = await ListarAsync(ctx, $"orden=medio&direccion={direccion}&tamanio=50");
            Assert.Equal([1, 3, 5, 6, 2, 4], PosicionesEnOrden(ctx, medios));
        }

        var puntoVentaAsc = await ListarAsync(ctx, "orden=puntoVenta&direccion=ascendente&tamanio=50");
        Assert.Equal([1, 4, 5, 2, 3, 6], PosicionesEnOrden(ctx, puntoVentaAsc));
        var puntoVentaDesc = await ListarAsync(ctx, "orden=puntoVenta&direccion=descendente&tamanio=50");
        Assert.Equal([1, 4, 5, 2, 3, 6], PosicionesEnOrden(ctx, puntoVentaDesc));
    }

    [Fact]
    public async Task ElRedondeoAbsorbidoYUnaAplicacionDadaDeBajaCuadranEnLaFilaElTotalYElOrdenPorSinAplicar()
    {
        var ctx = await PrepararAsync(nameof(ElRedondeoAbsorbidoYUnaAplicacionDadaDeBajaCuadranEnLaFilaElTotalYElOrdenPorSinAplicar));
        var idPago1 = ctx.Pagos[0].Id;
        var idPago2 = ctx.Pagos[1].Id;
        await using (var db = AbrirBase(ctx))
        {
            var idAdmin = await db.Usuarios.Select(u => u.Id).FirstAsync();
            var idCompraB = await db.ComprobantesCompra.Where(c => c.NumeroExterno == "0001-00000002").Select(c => c.Id).SingleAsync();
            var ahora = DateTimeOffset.UtcNow;
            db.MovimientosCuentaCorrienteProveedor.Add(new MovimientoCuentaCorrienteProveedor
            {
                IdTenant = ctx.IdTenant, IdProveedor = ctx.IdProveedorAaa, Fecha = Dia(2), IdPuntoVenta = ctx.IdPuntoVentaPropio,
                IdEmpleado = idAdmin, Tipo = TipoMovimientoCcProveedor.Redondeo, IdPago = idPago2, Importe = 20m, SaldoResultante = 0m
            });
            var vieja = new AplicacionPago
            {
                IdTenant = ctx.IdTenant, IdPago = idPago1, IdComprobanteCompra = idCompraB, Importe = 50m,
                Origen = OrigenAplicacionPago.PagoDeCompra, IdEmpleado = idAdmin, Fecha = Dia(1), CreatedAt = Dia(1), UpdatedAt = Dia(1)
            };
            db.AplicacionesPago.Add(vieja);
            await db.SaveChangesAsync();
            await db.AplicacionesPago.Where(a => a.Id == vieja.Id).ExecuteUpdateAsync(s => s.SetProperty(a => a.DeletedAt, ahora));
        }

        var pagina = await ListarAsync(ctx, "orden=fecha&direccion=ascendente&tamanio=50");

        Assert.Equal([300m, 480m, null, null, 0m, null], pagina.Items.Select(f => f.Disponible));
        Assert.Equal(780m, pagina.TotalSinAplicar);
        Assert.Equal([1, 0, 0, 0, 2, 0], pagina.Items.Select(f => f.CantidadDeCompras));
        var ascendente = await ListarAsync(ctx, "orden=sinAplicar&direccion=ascendente&tamanio=50");
        Assert.Equal([5, 1, 2, 3, 4, 6], PosicionesEnOrden(ctx, ascendente));
        var descendente = await ListarAsync(ctx, "orden=sinAplicar&direccion=descendente&tamanio=50");
        Assert.Equal([2, 1, 5, 3, 4, 6], PosicionesEnOrden(ctx, descendente));
    }

    [Fact]
    public async Task LosFiltrosDeFechaEmpresaYPuntoDeVentaAcotanElConjunto()
    {
        var ctx = await PrepararAsync(nameof(LosFiltrosDeFechaEmpresaYPuntoDeVentaAcotanElConjunto));
        static string Fecha(DateTimeOffset f) => Uri.EscapeDataString(f.ToString("o"));

        Assert.Equal([3, 4, 5, 6], Posiciones(ctx, await ListarAsync(ctx, $"desde={Fecha(Dia(3))}&tamanio=50")));
        Assert.Equal([1, 2], Posiciones(ctx, await ListarAsync(ctx, $"hasta={Fecha(Dia(2))}&tamanio=50")));
        Assert.Equal([2, 3, 4], Posiciones(ctx, await ListarAsync(ctx, $"desde={Fecha(Dia(2))}&hasta={Fecha(Dia(4))}&tamanio=50")));
        Assert.Empty((await ListarAsync(ctx, $"desde={Fecha(Dia(6).AddHours(1))}&tamanio=50")).Items);
        Assert.Equal(6, (await ListarAsync(ctx, $"idEmpresa={ctx.IdEmpresa}&tamanio=50")).Total);
        Assert.Equal(0, (await ListarAsync(ctx, $"idEmpresa={ctx.IdEmpresa + 100000}&tamanio=50")).Total);
        Assert.Equal([2], Posiciones(ctx, await ListarAsync(ctx, $"idPuntoVenta={ctx.IdPuntoVentaZpv}&tamanio=50")));
        Assert.Equal([1, 4, 5], Posiciones(ctx, await ListarAsync(ctx, $"idPuntoVenta={ctx.IdPuntoVentaPropio}&tamanio=50")));
    }

    [Fact]
    public async Task ElFiltroDeConceptoTrataPorcentajeGuionBajoYBarraComoTextoLiteral()
    {
        var ctx = await PrepararAsync(nameof(ElFiltroDeConceptoTrataPorcentajeGuionBajoYBarraComoTextoLiteral));
        var efectivo = ctx.IdMedioEfectivo;
        foreach (var concepto in new[] { "50% off", "a_b", "axb", "x\\y" })
        {
            await SembrarPagoAsync(ctx, concepto, (efectivo, 10m));
        }

        async Task<List<string>> Conceptos(string filtro) =>
            [.. (await ListarAsync(ctx, $"concepto={Uri.EscapeDataString(filtro)}&tamanio=50")).Items.Select(i => i.Concepto).Order()];

        Assert.Equal(["50% off"], await Conceptos("%"));
        Assert.Equal(["50% off"], await Conceptos("0% o"));
        Assert.Equal(["a_b"], await Conceptos("_"));
        Assert.Equal(["a_b"], await Conceptos("a_b"));
        Assert.Equal(["x\\y"], await Conceptos("\\"));
        Assert.Equal(["x\\y"], await Conceptos("x\\y"));
        Assert.Equal(["axb"], await Conceptos("axb"));
    }

    [Fact]
    public async Task UnPagoDeVariosMediosSeFiltraPorCualquieraDeSusMediosPeroLaFilaMuestraElDeLaPrimeraLinea()
    {
        var ctx = await PrepararAsync(nameof(UnPagoDeVariosMediosSeFiltraPorCualquieraDeSusMediosPeroLaFilaMuestraElDeLaPrimeraLinea));
        var idMulti = await SembrarPagoAsync(
            ctx, "Multi", (ctx.IdMedioEfectivo, 60m), (ctx.IdMedioTransferencia, 40m));
        var nombreEfectivo = ctx.Pagos[0].Medio;

        var porSegundoMedio = await ListarAsync(ctx, $"idMedioPago={ctx.IdMedioTransferencia}&tamanio=50");
        var fila = Assert.Single(porSegundoMedio.Items, i => i.Id == idMulti);

        Assert.Equal(3, porSegundoMedio.Total);
        Assert.Equal(nombreEfectivo, fila.NombreMedioPago);
        Assert.Equal(ctx.IdMedioEfectivo, fila.IdMedioPago);
        Assert.Equal(2, fila.Lineas.Count);
        var porPrimerMedio = await ListarAsync(ctx, $"idMedioPago={ctx.IdMedioEfectivo}&tamanio=50");
        Assert.Contains(porPrimerMedio.Items, i => i.Id == idMulti);
    }

    [Fact]
    public async Task CadaFilaTraeElResumenDeAplicacionesElEmpleadoYSiEstaConciliada()
    {
        var ctx = await PrepararAsync(nameof(CadaFilaTraeElResumenDeAplicacionesElEmpleadoYSiEstaConciliada));

        var pagina = await ListarAsync(ctx, "orden=fecha&direccion=ascendente&tamanio=50");
        var filas = pagina.Items.ToList();

        Assert.Equal([1, 0, 0, 0, 2, 0], filas.Select(f => f.CantidadDeCompras));
        Assert.Equal(["0001-00000001", null, null, null, null, null], filas.Select(f => f.NumeroDeCompraAplicada));
        Assert.Equal([300m, 500m, null, null, 0m, null], filas.Select(f => f.Disponible));
        Assert.Equal([ctx.IdPersonal], filas.Where(f => f.IdPersonal != null).Select(f => f.IdPersonal!.Value));
        Assert.Equal("Pers", filas[2].NombrePersonal);
        Assert.Equal([true, true, true, false, false, false], filas.Select(f => f.Conciliado));
    }
}
