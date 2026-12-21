using System.Linq.Expressions;
using Microsoft.AspNetCore.DataProtection.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Query.SqlExpressions;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using Ways.Application.Abstracciones;
using Ways.Application.Articulos;
using Ways.Application.Busqueda;
using Ways.Application.Clientes;
using Ways.Application.Ventas;
using Ways.Domain.Articulos;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Clientes;
using Ways.Domain.Common;
using Ways.Domain.Compras;
using Ways.Domain.Dispositivos;
using Ways.Domain.Asistente;
using Ways.Domain.Faltantes;
using Ways.Domain.Fiscal;
using Ways.Domain.MercadoPago;
using Ways.Domain.Pagos;
using Ways.Domain.Combos;
using Ways.Domain.Composicion;
using Ways.Domain.Ofertas;
using Ways.Domain.Organizacion;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Precios;
using Ways.Domain.Plantel;
using Ways.Domain.Proveedores;
using Ways.Domain.Stock;
using Ways.Domain.Usuarios;
using Ways.Domain.Ventas;

namespace Ways.Infrastructure.Persistencia;

public class WaysDbContext(DbContextOptions<WaysDbContext> options, ITenantActual tenantActual)
    : DbContext(options), IWaysDbContext, IDataProtectionKeyContext
{
    public DbSet<Usuario> Usuarios => Set<Usuario>();
    public DbSet<Rol> Roles => Set<Rol>();
    public DbSet<Tenant> Tenants => Set<Tenant>();
    public DbSet<Empresa> Empresas => Set<Empresa>();
    public DbSet<PuntoVenta> PuntosVenta => Set<PuntoVenta>();
    public DbSet<Sucursal> Sucursales => Set<Sucursal>();

    // Dominios propios de cada tenant (rebanada 0 de la tienda online): ServicioDeDominios los
    // administra y ResolvedorDeDominios los lee para resolver el tenant desde el host.
    public DbSet<Dominio> Dominios => Set<Dominio>();

    // Identidad pública de una empresa (landing del comercio): la escribe ServicioDeVitrinas y la
    // lee LectorDeVitrinaPublica en modo de acceso publico.
    public DbSet<Vitrina> Vitrinas => Set<Vitrina>();

    // stage-desktop-pos: dispositivo de escritorio vinculado a un punto de venta.
    // ServicioDeDispositivos es el primer (y único) consumidor de Application.
    public DbSet<Dispositivo> Dispositivos => Set<Dispositivo>();

    // Catálogos de tenant (ADR-11) y globales (ADR-11, gate #4) — sin DbSet en
    // IWaysDbContext todavía: Application los consume recién en la capa de servicios
    // (ServicioDeCatalogo<T>/ServicioDeParametros, tareas 3.15-3.18), que no es parte de
    // este lote (domain + persistence machine, hasta el gate #3).
    public DbSet<Area> Areas => Set<Area>();
    public DbSet<Categoria> Categorias => Set<Categoria>();
    public DbSet<Marca> Marcas => Set<Marca>();
    public DbSet<Producto> Productos => Set<Producto>();
    public DbSet<Variante> Variantes => Set<Variante>();
    public DbSet<Presentacion> Presentaciones => Set<Presentacion>();
    public DbSet<UnidadMedida> UnidadesMedida => Set<UnidadMedida>();
    public DbSet<ArticuloBase> ArticulosBase => Set<ArticuloBase>();
    public DbSet<Grupo> Grupos => Set<Grupo>();
    public DbSet<MedioPago> MediosPago => Set<MedioPago>();
    public DbSet<CondicionFiscal> CondicionesFiscales => Set<CondicionFiscal>();
    public DbSet<AlicuotaIva> AlicuotasIva => Set<AlicuotaIva>();
    public DbSet<TipoComprobante> TiposComprobante => Set<TipoComprobante>();
    public DbSet<Parametro> Parametros => Set<Parametro>();

    // Stage 2 (clientes-proveedores, DB CHANGE GATE pendiente): modelo adelantado a la
    // migración, mismo trámite que las 5 catálogos de tenant en stage 1 (ver el comentario
    // de WaysApiFixture.ConfigureWebHost). Los 4 sí están en IWaysDbContext desde este lote:
    // AsignadorDeNumeroCliente/ServicioDeAprovisionamiento/InicializadorDeBaseDeDatos ya los
    // consumen acá (a diferencia de los catálogos de tenant, que no tenían consumidor de
    // Application en su propio lote).
    public DbSet<Cliente> Clientes => Set<Cliente>();
    public DbSet<Proveedor> Proveedores => Set<Proveedor>();
    public DbSet<ProveedorDiaPedido> ProveedoresDiasPedido => Set<ProveedorDiaPedido>();
    public DbSet<ProveedorDiaSinPedido> ProveedoresDiasSinPedido => Set<ProveedorDiaSinPedido>();
    public DbSet<Personal> Personal => Set<Personal>();
    public DbSet<MovimientoPersonal> MovimientosPersonal => Set<MovimientoPersonal>();
    public DbSet<JornadaPersonal> JornadasPersonal => Set<JornadaPersonal>();
    public DbSet<ListaPrecio> ListasPrecio => Set<ListaPrecio>();
    public DbSet<NumeracionCliente> NumeracionesClientes => Set<NumeracionCliente>();

    // stage-3-articulos-y-precios, Slice 1 (schema/domain foundation, DB CHANGE GATE
    // pendiente): modelo adelantado a la migración, mismo trámite que las catálogos de tenant
    // en stage 1 — sin DbSet en IWaysDbContext todavía, ningún caso de uso de Application los
    // consume en este lote (AsignadorDeCodigoInternoArticulo solo necesita Database/SQL crudo
    // sobre numeraciones_articulos, no un DbSet).
    public DbSet<Articulo> Articulos => Set<Articulo>();
    public DbSet<CodigoBarra> CodigosBarra => Set<CodigoBarra>();
    public DbSet<CodigoProveedor> CodigosProveedor => Set<CodigoProveedor>();
    public DbSet<ArticuloEmpresa> ArticulosEmpresas => Set<ArticuloEmpresa>();

    // Imagen del artículo en el catálogo público: la escribe ServicioDeCatalogoWeb y la lee el catálogo
    // público en modo de acceso publico.
    public DbSet<ImagenDeArticulo> ImagenesArticulo => Set<ImagenDeArticulo>();
    public DbSet<NumeracionArticulo> NumeracionesArticulos => Set<NumeracionArticulo>();
    public DbSet<Precio> Precios => Set<Precio>();

    public DbSet<Familia> Familias => Set<Familia>();

    // stage-4-ofertas, Slice 2: ServicioDeOfertas es el primer consumidor de Application —
    // los dos DbSet ya están expuestos en IWaysDbContext (Slice 1 solo adelantaba el modelo a
    // la migración, sin consumidor todavía).
    public DbSet<Oferta> Ofertas => Set<Oferta>();
    public DbSet<OfertaLista> OfertasListas => Set<OfertaLista>();
    public DbSet<Combo> Combos => Set<Combo>();
    public DbSet<ComboComponente> CombosComponentes => Set<ComboComponente>();
    public DbSet<ArticuloComponente> ArticulosComponentes => Set<ArticuloComponente>();
    public DbSet<ItemComprobanteVentaConsumo> ItemsComprobanteVentaConsumos => Set<ItemComprobanteVentaConsumo>();
    public DbSet<ItemRemitoConsumo> ItemsRemitoConsumos => Set<ItemRemitoConsumo>();

    // stage-5-pos-ventas, Slice 2: NumeracionesComprobante NO se expone en IWaysDbContext —
    // mismo criterio que NumeracionesArticulos (no NumeracionesClientes): su único escritor
    // legítimo (AsignadorDeNumeroComprobante) recibe el WaysDbContext concreto por parámetro,
    // y no hay backfill de InicializadorDeBaseDeDatos que necesite la interfaz acá (design
    // decisión 9: creación perezosa dentro de la transacción de venta, sin seed al crear el
    // punto de venta).
    public DbSet<NumeracionComprobante> NumeracionesComprobante => Set<NumeracionComprobante>();

    // stage-5-pos-ventas, Slice 3 (schema/domain foundation, DB CHANGE GATE aprobado
    // 2026-08-04): modelo adelantado a la migración, mismo trámite que Articulo/CodigoBarra/
    // Precio en stage-3 Slice 1. Slice 4 expone los 6 en IWaysDbContext: ServicioDeVentas es
    // el primer consumidor de Application.
    public DbSet<ComprobanteVenta> ComprobantesVenta => Set<ComprobanteVenta>();
    public DbSet<ItemComprobanteVenta> ItemsComprobanteVenta => Set<ItemComprobanteVenta>();
    public DbSet<Cobro> Cobros => Set<Cobro>();
    public DbSet<AplicacionCobro> AplicacionesCobro => Set<AplicacionCobro>();
    public DbSet<Stock> Stock => Set<Stock>();
    public DbSet<MovimientoStock> MovimientosStock => Set<MovimientoStock>();
    public DbSet<MovimientoCuentaCorriente> MovimientosCuentaCorriente => Set<MovimientoCuentaCorriente>();

    // stage-6-turnos-caja, Slice 1 (schema/domain foundation, DB CHANGE GATE aprobado
    // 2026-08-04): modelo adelantado a la migración, mismo trámite que ComprobanteVenta/Stock/
    // MovimientoStock en stage-5 Slice 3 — sin exponer en IWaysDbContext todavía, ningún
    // consumidor de Application en este lote (Slice 2/3/4 son los primeros escritores reales).
    public DbSet<TurnoCaja> TurnosCaja => Set<TurnoCaja>();
    public DbSet<MovimientoCaja> MovimientosCaja => Set<MovimientoCaja>();
    public DbSet<ArqueoTurno> ArqueosTurno => Set<ArqueoTurno>();
    public DbSet<MovimientoTesoreria> MovimientosTesoreria => Set<MovimientoTesoreria>();
    public DbSet<CuentaTesoreria> CuentasTesoreria => Set<CuentaTesoreria>();
    public DbSet<MovimientoCuenta> MovimientosCuenta => Set<MovimientoCuenta>();
    public DbSet<ConciliacionTesoreria> ConciliacionesTesoreria => Set<ConciliacionTesoreria>();
    public DbSet<Pago> Pagos => Set<Pago>();
    public DbSet<ItemPago> ItemsPago => Set<ItemPago>();
    public DbSet<AplicacionPago> AplicacionesPago => Set<AplicacionPago>();
    public DbSet<AplicacionNotaCreditoCompra> AplicacionesNotaCreditoCompra => Set<AplicacionNotaCreditoCompra>();

    // stage-8-compras-transferencias-inventario, Slice 1 (schema + seed gate, DB CHANGE GATE
    // exercised in autonomous mode): modelo adelantado a la migración, mismo trámite que
    // TurnoCaja/Pago en stage-6 Slice 1 — sin exponer en IWaysDbContext todavía, Slice 2
    // (ServicioDeCompras) es el primer consumidor de Application.
    public DbSet<ComprobanteCompra> ComprobantesCompra => Set<ComprobanteCompra>();
    public DbSet<ItemComprobanteCompra> ItemsComprobanteCompra => Set<ItemComprobanteCompra>();
    public DbSet<AlicuotaComprobanteCompra> AlicuotasComprobanteCompra => Set<AlicuotaComprobanteCompra>();
    public DbSet<PercepcionComprobanteCompra> PercepcionesComprobanteCompra => Set<PercepcionComprobanteCompra>();

    // stage-12-lotes-vencimientos, Slice 1 (schema + seed gate, DB CHANGE GATE aprobado con
    // enmiendas): modelo adelantado a la migración, mismo trámite que ComprobanteCompra/
    // ItemComprobanteCompra en stage-8 Slice 1 — sin exponer en IWaysDbContext todavía, slice 3
    // (ServicioDeLotes) es el primer consumidor de Application.
    public DbSet<Lote> Lotes => Set<Lote>();
    public DbSet<StockLote> StockLotes => Set<StockLote>();

    // stage-14-auditoria-trazabilidad, Slice 1 (schema + writer, DB CHANGE GATE EJERCIDO Y
    // APROBADO): ServicioDeAuditoria.Registrar es el único escritor en esta slice, expuesto
    // desde el arranque (a diferencia de otras slices "modelo adelantado a la migración") porque
    // el writer se entrega completo, aunque sin call sites todavía (slices 2-4).
    public DbSet<Ways.Domain.Auditoria.Auditoria> Auditoria => Set<Ways.Domain.Auditoria.Auditoria>();

    // stage-15-cc-proveedores-ledger, Slice 1 (schema foundation, DB CHANGE GATE aprobado): la
    // migración también entrega EscriturasDeCuentaCorrienteProveedor (slice 2), pero el DbSet ya
    // se expone acá — no hay call site de negocio todavía (compra/pago/ajuste), sin embargo la
    // fixture de fidelidad del backfill sí lo consume por EF para verificar el resultado.
    public DbSet<MovimientoCuentaCorrienteProveedor> MovimientosCuentaCorrienteProveedor
        => Set<MovimientoCuentaCorrienteProveedor>();

    // stage-16-ordenes-de-compra, Slice 1 (schema + backstops, DB CHANGE GATE aprobado
    // 2026-08-18): modelo adelantado a la migración, mismo trámite que ComprobanteCompra/
    // ItemComprobanteCompra en stage-8 Slice 1 — EscriturasDeOrdenDeCompra/
    // ServicioDeOrdenesDeCompra (slices 2-5) son los primeros consumidores de Application.
    public DbSet<OrdenCompra> OrdenesCompra => Set<OrdenCompra>();
    public DbSet<ItemOrdenCompra> ItemsOrdenCompra => Set<ItemOrdenCompra>();
    public DbSet<OrdenCompraRecurrente> OrdenesCompraRecurrentes => Set<OrdenCompraRecurrente>();
    public DbSet<Faltante> Faltantes => Set<Faltante>();
    public DbSet<PropuestaAsistente> PropuestasAsistente => Set<PropuestaAsistente>();

    // stage-17-presupuestos-y-remitos, Slice 1 (schema + backstops, DB CHANGE GATE aprobado):
    // modelo adelantado a la migración, mismo trámite que OrdenCompra/ItemOrdenCompra en
    // stage-16 Slice 1 — ServicioDePresupuestos (slice 2) es el primer consumidor de
    // Application.
    public DbSet<Presupuesto> Presupuestos => Set<Presupuesto>();
    public DbSet<ItemPresupuesto> ItemsPresupuesto => Set<ItemPresupuesto>();

    // stage-17-presupuestos-y-remitos, Slice 4 (schema + backstops, DB CHANGE GATE aprobado):
    // mismo trámite que Presupuesto/ItemPresupuesto en slice 1 — ServicioDeRemitos (slice 5) es
    // el primer consumidor de Application.
    public DbSet<Remito> Remitos => Set<Remito>();
    public DbSet<ItemRemito> ItemsRemito => Set<ItemRemito>();

    // stage-19a-slice1 (schema fiscal, DB CHANGE GATE ratificado): CertificadoFiscal se expone
    // en IWaysDbContext desde esta slice — ServicioDeCertificados (slice 4) es el primer
    // consumidor de Application. NumeracionFiscal NO se expone acá (mismo criterio que
    // NumeracionComprobante/NumeracionArticulo): su único escritor legítimo
    // (AsignadorDeNumeroFiscal, slice 4) recibe el WaysDbContext concreto por parámetro y opera
    // con ADO.NET crudo, no un DbSet de la interfaz.
    public DbSet<CertificadoFiscal> CertificadosFiscales => Set<CertificadoFiscal>();
    public DbSet<ConexionMercadoPago> ConexionesMercadoPago => Set<ConexionMercadoPago>();

    public DbSet<LocalMercadoPago> LocalesMercadoPago => Set<LocalMercadoPago>();

    public DbSet<CajaMercadoPago> CajasMercadoPago => Set<CajaMercadoPago>();

    public DbSet<CobroMercadoPago> CobrosMercadoPago => Set<CobroMercadoPago>();

    public DbSet<ConciliacionMercadoPago> ConciliacionesMercadoPago => Set<ConciliacionMercadoPago>();

    public DbSet<FilaConciliacionMercadoPago> FilasConciliacionMercadoPago => Set<FilaConciliacionMercadoPago>();

    public DbSet<PropuestaDeTesoreriaMercadoPago> PropuestasTesoreriaMercadoPago => Set<PropuestaDeTesoreriaMercadoPago>();

    public DbSet<NumeracionFiscal> NumeracionesFiscales => Set<NumeracionFiscal>();

    // Facturación por medio de pago: la decisión por venta (operativa, expuesta en IWaysDbContext) y el
    // acumulado por medio y mes. AcumuladoDeFacturacion NO se expone en la interfaz (mismo criterio que
    // NumeracionFiscal): su único escritor es un upsert crudo que suma de forma atómica.
    public DbSet<FacturacionDeVenta> FacturacionesDeVenta => Set<FacturacionDeVenta>();
    public DbSet<AcumuladoDeFacturacion> AcumuladosDeFacturacion => Set<AcumuladoDeFacturacion>();

    // stage-pos-reserva-de-numeracion (DB CHANGE GATE aprobado): expuesto desde esta slice —
    // ServicioDeVentas.ExigirNumeroPreasignadoPropioAsync es el único consumidor de lectura de
    // Application hoy (vía LINQ). El único escritor legítimo
    // (AsignadorDeNumeroComprobante.ReservarBloqueAsync) opera con ADO.NET crudo, no vía este
    // DbSet — mismo criterio que NumeracionesComprobante.
    public DbSet<ReservaNumeracion> ReservasNumeracion => Set<ReservaNumeracion>();

    /// <summary>Referenciado por los query filters de tenant (ver <see cref="AplicarFiltroDeTenant"/>):
    /// EF reconoce el acceso a un miembro de instancia del propio DbContext dentro de un
    /// filtro y lo reata a la instancia que ejecuta cada query, no a la que armó el modelo.</summary>
    internal ITenantActual TenantActual { get; } = tenantActual;

    /// <summary>
    /// Claves de Data Protection, que son las que firman la cookie de sesión.
    /// Viven en la base y no en el sistema de archivos del contenedor: si no,
    /// cada redeploy genera claves nuevas y echa a todos los usuarios logueados.
    /// </summary>
    public DbSet<DataProtectionKey> DataProtectionKeys => Set<DataProtectionKey>();

    /// <summary>
    /// Npgsql RECHAZA escribir un <see cref="DateTimeOffset"/> con offset distinto de cero contra
    /// una columna <c>timestamptz</c> ("only offset 0 (UTC) is supported"), y esa restricción
    /// alcanza también a los PARÁMETROS de una consulta. El cliente web manda cada límite de fecha
    /// con su offset local (<c>fechaIsoConOffset</c> en <c>compras.ts</c>/<c>cuentaCorriente.ts</c>/
    /// <c>reportes.ts</c>/<c>auditoria.ts</c>), así que sin esta normalización todo filtro por fecha
    /// desde la web tira 500 en cada endpoint que compara contra una de esas columnas.
    ///
    /// Se resuelve por CONVENCIÓN y no endpoint por endpoint a propósito: el instante no cambia
    /// (<see cref="DateTimeOffset.ToUniversalTime"/> es una reexpresión, no una conversión de
    /// zona), no hay migración (el tipo de columna es el mismo), y ningún endpoint EF nuevo puede
    /// volver a olvidarse. Los caminos raw-ADO (que arman su <c>DbParameter</c> a mano y no pasan
    /// por esta convención) quedan cubiertos por la MISMA normalización, pero aplicada en el
    /// helper único <c>Ways.Application.Abstracciones.ParametrosDeComando</c>
    /// (judgment-day, juez A: <c>ServicioDePrecios.AbrirNuevoPrecioAsync</c> escribía
    /// <c>vigente_hasta</c> con el offset tal cual del cliente y tiraba 500 — bug real, no
    /// hipotético). La lectura es identidad — Npgsql ya devuelve offset cero.
    ///
    /// La fecha que se MUESTRA nunca sale de acá: la deriva
    /// <c>Ways.Application.Exportacion.FechaDelRango</c> del valor original, antes de que la query
    /// lo vea.
    /// </summary>
    protected override void ConfigureConventions(ModelConfigurationBuilder builder)
    {
        base.ConfigureConventions(builder);

        // Alcanza también a las propiedades DateTimeOffset? — EF aplica la conversión del tipo no
        // nullable a su contraparte nullable, un registro aparte para Properties<DateTimeOffset?>
        // es config muerta (verificado con una columna nullable real).
        builder.Properties<DateTimeOffset>()
            .HaveConversion<NormalizacionAUtc>();
    }

    private sealed class NormalizacionAUtc()
        : ValueConverter<DateTimeOffset, DateTimeOffset>(v => v.ToUniversalTime(), v => v);

    private static void MapearBusquedaSinAcentos(ModelBuilder modelBuilder)
    {
        var coincide = typeof(BusquedaSinAcentos).GetMethod(
            nameof(BusquedaSinAcentos.Coincide), [typeof(string), typeof(string)])!;

        // lower(public.sin_acentos(x)) LIKE lower(public.sin_acentos(patrón)) ESCAPE '\'.
        // sin_acentos es IMMUTABLE (migración SinAcentosBusqueda). lower() usa el LC_CTYPE de la
        // base; como unaccent deja ASCII las letras latinas, alcanza para el texto que se busca.
        static SqlExpression Normalizar(SqlExpression texto) =>
            new SqlFunctionExpression(
                "lower",
                [new SqlFunctionExpression(
                    "public",
                    "sin_acentos",
                    [texto],
                    nullable: true,
                    argumentsPropagateNullability: [true],
                    typeof(string),
                    texto.TypeMapping)],
                nullable: true,
                argumentsPropagateNullability: [true],
                typeof(string),
                texto.TypeMapping);

        modelBuilder.HasDbFunction(coincide).HasTranslation(argumentos =>
            new LikeExpression(
                Normalizar(argumentos[0]),
                Normalizar(argumentos[1]),
                new SqlConstantExpression("\\", argumentos[0].TypeMapping),
                new BoolTypeMapping("boolean")));
    }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        // citext: comparación de texto case-insensitive a nivel motor.
        // Evita índices sobre lower(columna) para el unique de usuario y mail.
        modelBuilder.HasPostgresExtension("citext");

        // unaccent: base de la función sin_acentos() de la búsqueda sin acentos.
        modelBuilder.HasPostgresExtension("unaccent");
        MapearBusquedaSinAcentos(modelBuilder);

        // El enum estado_usuario / estado_tenant NO se declara acá: lo registra el
        // MapEnum<T>() de las opciones de Npgsql. Declararlo en los dos lados genera el
        // tipo dos veces en la migración, y con los valores en orden alfabético en vez
        // del orden del enum.

        modelBuilder.ApplyConfigurationsFromAssembly(typeof(WaysDbContext).Assembly);

        AplicarFiltroDeBajaLogica(modelBuilder);
        AplicarFiltroDeTenant(modelBuilder);
        AplicarFiltroDeTenantEnTenant(modelBuilder);
        AplicarFiltroDeTenantEnUsuario(modelBuilder);
        AplicarFiltroDeTenantEnNumeracionCliente(modelBuilder);
        AplicarFiltroDeTenantEnNumeracionArticulo(modelBuilder);
        AplicarFiltroDeTenantEnArticuloEmpresa(modelBuilder);
        AplicarFiltroDeTenantEnOfertaLista(modelBuilder);
        AplicarFiltroDeTenantEnComboComponente(modelBuilder);
        AplicarFiltroDeTenantEnArticuloComponente(modelBuilder);
        AplicarFiltroDeTenantEnItemComprobanteVentaConsumo(modelBuilder);
        AplicarFiltroDeTenantEnItemRemitoConsumo(modelBuilder);
        AplicarFiltroDeTenantEnNumeracionComprobante(modelBuilder);
        AplicarFiltroDeTenantEnStock(modelBuilder);
        AplicarFiltroDeTenantEnStockLote(modelBuilder);
        AplicarFiltroDeTenantEnMovimientoStock(modelBuilder);
        AplicarFiltroDeTenantEnMovimientoCuentaCorriente(modelBuilder);
        AplicarFiltroDeTenantEnMovimientoCuentaCorrienteProveedor(modelBuilder);
        AplicarFiltroDeTenantEnMovimientoPersonal(modelBuilder);
        AplicarFiltroDeTenantEnJornadaPersonal(modelBuilder);
        AplicarFiltroDeTenantEnMovimientoCaja(modelBuilder);
        AplicarFiltroDeTenantEnArqueoTurno(modelBuilder);
        AplicarFiltroDeTenantEnMovimientoTesoreria(modelBuilder);
        AplicarFiltroDeTenantEnMovimientoCuenta(modelBuilder);
        AplicarFiltroDeTenantEnConciliacionTesoreria(modelBuilder);
        AplicarFiltroDeTenantEnAuditoria(modelBuilder);
        AplicarFiltroDeTenantEnNumeracionFiscal(modelBuilder);
        AplicarFiltroDeTenantEnAcumuladoDeFacturacion(modelBuilder);
        AplicarFiltroDeTenantEnReservaNumeracion(modelBuilder);
    }

    /// <summary>
    /// Estampa <c>IdTenant</c> en cada fila nueva y rechaza que se modifique en una
    /// existente: ningún caso de uso lee ni escribe <c>IdTenant</c> a mano (doc 09).
    /// En modo plataforma no se pisa: quien siembra o aprovisiona ya lo setea explícito,
    /// pero se valida que lo haya hecho.
    ///
    /// Los cuatro puntos de entrada públicos de <c>SaveChanges</c> pasan por acá: ninguno
    /// puede saltear el estampado llamando a la variante sync o a la sobrecarga con
    /// <c>acceptAllChangesOnSuccess</c>.
    /// </summary>
    public override int SaveChanges()
    {
        EstamparTenant();
        return base.SaveChanges();
    }

    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        EstamparTenant();
        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    public override Task<int> SaveChangesAsync(CancellationToken cancellationToken = default)
    {
        EstamparTenant();
        return base.SaveChangesAsync(cancellationToken);
    }

    public override Task<int> SaveChangesAsync(
        bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
    {
        EstamparTenant();
        return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
    }

    /// <summary>
    /// Todo punto de venta nuevo que no trae sucursal recibe la propia (1:1, con su nombre), en el
    /// mismo <c>SaveChanges</c> y por lo tanto en la misma transacción. Un único punto de paso:
    /// el alta del ABM, el aprovisionamiento y la siembra quedan cubiertos sin repetir la regla.
    /// </summary>
    private void CrearSucursalDeLosPuntosDeVentaNuevos()
    {
        foreach (var entrada in ChangeTracker.Entries<PuntoVenta>().ToList())
        {
            var puntoVenta = entrada.Entity;

            if (entrada.State != EntityState.Added || puntoVenta.IdSucursal != 0 || puntoVenta.Sucursal is not null)
            {
                continue;
            }

            // Sin empresa no hay sucursal posible: EF no puede resolver la FK compartida con un
            // IdEmpresa en 0 y Postgres rechaza el punto de venta igual (fk_puntos_venta_empresa).
            if (puntoVenta.IdEmpresa == 0)
            {
                continue;
            }

            puntoVenta.Sucursal = new Sucursal
            {
                IdTenant = puntoVenta.IdTenant,
                IdEmpresa = puntoVenta.IdEmpresa,
                Nombre = puntoVenta.Nombre,
                CreatedAt = puntoVenta.CreatedAt,
                UpdatedAt = puntoVenta.UpdatedAt,
                DeletedAt = puntoVenta.DeletedAt
            };
        }
    }

    private void EstamparTenant()
    {
        CrearSucursalDeLosPuntosDeVentaNuevos();

        RechazarEscriturasDeNumeracionCliente();
        RechazarEscriturasDeNumeracionArticulo();
        RechazarEscriturasDeNumeracionComprobante();
        RechazarEscriturasDeNumeracionFiscal();
        RechazarEscriturasDeAcumuladoDeFacturacion();
        RechazarEscriturasDeReservaNumeracion();

        foreach (var entrada in ChangeTracker.Entries<EntidadTenant>())
        {
            switch (entrada.State)
            {
                case EntityState.Added when !TenantActual.EsPlataforma:
                    entrada.Property(e => e.IdTenant).CurrentValue = TenantActual.Id
                        ?? throw new InvalidOperationException(
                            "No hay tenant en contexto: no se puede insertar una fila scopeada.");
                    break;

                case EntityState.Added when entrada.Entity.IdTenant == 0:
                    throw new InvalidOperationException(
                        "En modo plataforma hay que setear id_tenant explícito antes de insertar.");

                case EntityState.Modified when entrada.Property(e => e.IdTenant).IsModified:
                    throw new InvalidOperationException(
                        "El id_tenant de una fila existente no se puede modificar.");
            }
        }

        // Usuario no hereda de EntidadTenant (ver el comentario de Usuario.IdTenant), así que
        // el loop de arriba no lo alcanza: necesita el mismo rechazo escrito a mano, igual que
        // ya tiene su propio filtro de tenant (AplicarFiltroDeTenantEnUsuario).
        //
        // A propósito no se valida acá el estado Added (a diferencia del loop de EntidadTenant):
        // ServicioDeUsuarios.CrearAsync deriva IdTenant del actor de la identidad de sesión
        // (ActorDeGestion.IdTenant, doc 09 ADR-8), que es un dato de confianza distinto —y
        // deliberadamente separado— del TenantActual de la conexión, así que no hay un valor
        // único contra el cual estampar o validar acá sin duplicar esa lógica de negocio. Además,
        // NULL es un valor legítimo para Usuario.IdTenant en modo plataforma (staff de plataforma
        // y la semilla de root, InicializadorDeBaseDeDatos.SembrarRootAsync), así que ni siquiera
        // se puede reusar el sentinel "IdTenant == 0" del loop de EntidadTenant. RLS
        // (WITH CHECK de usuarios_tenant) es el backstop real para un Added con id_tenant ajeno.
        foreach (var entrada in ChangeTracker.Entries<Usuario>())
        {
            if (entrada.State == EntityState.Modified && entrada.Property(e => e.IdTenant).IsModified)
            {
                throw new InvalidOperationException(
                    "El id_tenant de una fila existente no se puede modificar.");
            }
        }
    }

    /// <summary>
    /// Judgment-day (ronda 1, item de hardening): <see cref="NumeracionCliente"/> documenta
    /// que <see cref="AsignadorDeNumeroCliente"/> es su único punto de
    /// escritura legítimo, y que lo hace con SQL crudo dentro de la transacción del llamador
    /// — nunca vía <c>SaveChangesAsync</c> (design decision 3). Ese contrato dependía
    /// enteramente de que nadie escribiera la entidad por el <c>ChangeTracker</c> por error;
    /// este guard lo convierte en un rechazo explícito, mismo patrón defense-in-depth que
    /// <see cref="EstamparTenant"/> aplica sobre <c>IdTenant</c>: un <c>Added</c>/<c>Modified</c>
    /// de <see cref="NumeracionCliente"/> que llega hasta acá solo puede ser un bypass del
    /// contador atómico (una carrera lo corrompería), así que se frena antes de tocar la base.
    /// </summary>
    private void RechazarEscriturasDeNumeracionCliente()
    {
        foreach (var entrada in ChangeTracker.Entries<NumeracionCliente>())
        {
            if (entrada.State is EntityState.Added or EntityState.Modified)
            {
                throw new InvalidOperationException(
                    "numeraciones_clientes solo se escribe con SQL crudo, vía " +
                    $"{nameof(AsignadorDeNumeroCliente)} — nunca por " +
                    $"{nameof(SaveChanges)}/{nameof(SaveChangesAsync)}.");
            }
        }
    }

    /// <summary>
    /// stage-3-articulos-y-precios (design decision 6): mismo guard que
    /// <see cref="RechazarEscriturasDeNumeracionCliente"/>, acá para
    /// <see cref="NumeracionArticulo"/> — <see cref="AsignadorDeCodigoInternoArticulo"/> es su
    /// único punto de escritura legítimo, con SQL crudo.
    /// </summary>
    private void RechazarEscriturasDeNumeracionArticulo()
    {
        foreach (var entrada in ChangeTracker.Entries<NumeracionArticulo>())
        {
            if (entrada.State is EntityState.Added or EntityState.Modified)
            {
                throw new InvalidOperationException(
                    "numeraciones_articulos solo se escribe con SQL crudo, vía " +
                    $"{nameof(AsignadorDeCodigoInternoArticulo)} — nunca por " +
                    $"{nameof(SaveChanges)}/{nameof(SaveChangesAsync)}.");
            }
        }
    }

    /// <summary>
    /// stage-5-pos-ventas (Slice 2, design decisión 9): mismo guard que
    /// <see cref="RechazarEscriturasDeNumeracionArticulo"/>, acá para
    /// <see cref="NumeracionComprobante"/> — <see cref="AsignadorDeNumeroComprobante"/> es su
    /// único punto de escritura legítimo, con SQL crudo, con creación perezosa de la fila
    /// dentro de la transacción del llamador.
    /// </summary>
    private void RechazarEscriturasDeNumeracionComprobante()
    {
        foreach (var entrada in ChangeTracker.Entries<NumeracionComprobante>())
        {
            if (entrada.State is EntityState.Added or EntityState.Modified)
            {
                throw new InvalidOperationException(
                    "numeraciones_comprobante solo se escribe con SQL crudo, vía " +
                    $"{nameof(AsignadorDeNumeroComprobante)} — nunca por " +
                    $"{nameof(SaveChanges)}/{nameof(SaveChangesAsync)}.");
            }
        }
    }

    /// <summary>
    /// stage-19a-slice1 (design.md decisión 13, proposal.md §F): mismo guard que
    /// <see cref="RechazarEscriturasDeNumeracionComprobante"/>, acá para
    /// <see cref="NumeracionFiscal"/> — <c>AsignadorDeNumeroFiscal</c> (slice 4) es su único
    /// punto de escritura legítimo, con SQL crudo, disciplina OPUESTA (toma el número DENTRO de
    /// la transacción de emisión, nunca en una transacción propia previa).
    /// </summary>
    private void RechazarEscriturasDeNumeracionFiscal()
    {
        foreach (var entrada in ChangeTracker.Entries<NumeracionFiscal>())
        {
            if (entrada.State is EntityState.Added or EntityState.Modified)
            {
                throw new InvalidOperationException(
                    "numeraciones_fiscales solo se escribe con SQL crudo, vía " +
                    "AsignadorDeNumeroFiscal — nunca por " +
                    $"{nameof(SaveChanges)}/{nameof(SaveChangesAsync)}.");
            }
        }
    }

    /// <summary>
    /// Mismo guard que <see cref="RechazarEscriturasDeNumeracionFiscal"/>, acá para
    /// <see cref="AcumuladoDeFacturacion"/>: el saldo solo se mueve con un <c>INSERT … ON CONFLICT DO
    /// UPDATE</c> crudo que suma el aporte en la base; un <c>SaveChanges</c> pisaría el valor leído y perdería
    /// aportes concurrentes.
    /// </summary>
    private void RechazarEscriturasDeAcumuladoDeFacturacion()
    {
        foreach (var entrada in ChangeTracker.Entries<AcumuladoDeFacturacion>())
        {
            if (entrada.State is EntityState.Added or EntityState.Modified)
            {
                throw new InvalidOperationException(
                    "acumulados_de_facturacion solo se escribe con SQL crudo (upsert que suma el aporte) — " +
                    $"nunca por {nameof(SaveChanges)}/{nameof(SaveChangesAsync)}.");
            }
        }
    }

    /// <summary>
    /// stage-pos-reserva-de-numeracion (DB CHANGE GATE aprobado): mismo guard que
    /// <see cref="RechazarEscriturasDeNumeracionFiscal"/>, acá para
    /// <see cref="ReservaNumeracion"/> — <see cref="AsignadorDeNumeroComprobante"/> es su único
    /// punto de escritura legítimo (abandono del bloque anterior, bump del contador e inserción
    /// del bloque nuevo, las tres con SQL crudo dentro de la misma transacción).
    /// </summary>
    private void RechazarEscriturasDeReservaNumeracion()
    {
        foreach (var entrada in ChangeTracker.Entries<ReservaNumeracion>())
        {
            if (entrada.State is EntityState.Added or EntityState.Modified)
            {
                throw new InvalidOperationException(
                    "reservas_numeracion solo se escribe con SQL crudo, vía " +
                    $"{nameof(AsignadorDeNumeroComprobante)} — nunca por " +
                    $"{nameof(SaveChanges)}/{nameof(SaveChangesAsync)}.");
            }
        }
    }

    /// <summary>
    /// Toda entidad que hereda de <see cref="EntidadBase"/> filtra las bajas lógicas
    /// automáticamente, bajo la clave <c>"BajaLogica"</c>. Para verlas hay que pedir
    /// <c>IgnoreQueryFilters(["BajaLogica"])</c> explícitamente — así no se arrastra
    /// también el filtro de tenant (ADR-6).
    /// </summary>
    private static void AplicarFiltroDeBajaLogica(ModelBuilder modelBuilder)
    {
        foreach (var entidad in modelBuilder.Model.GetEntityTypes())
        {
            if (!typeof(EntidadBase).IsAssignableFrom(entidad.ClrType))
            {
                continue;
            }

            if (entidad.ClrType == typeof(DataProtectionKey))
            {
                continue;
            }

            var parametro = Expression.Parameter(entidad.ClrType, "e");
            var propiedad = Expression.Property(parametro, nameof(EntidadBase.DeletedAt));
            var comparacion = Expression.Equal(
                propiedad, Expression.Constant(null, typeof(DateTimeOffset?)));

            entidad.SetQueryFilter("BajaLogica", Expression.Lambda(comparacion, parametro));
        }
    }

    /// <summary>
    /// Toda entidad que hereda de <see cref="EntidadTenant"/> filtra por tenant bajo la
    /// clave <c>"Tenant"</c> (ADR-1, ADR-6): plataforma ve todo, un tenant solo lo suyo.
    /// <c>IgnoreQueryFilters(["Tenant"])</c> lo saltea sin tocar la baja lógica — solo
    /// tiene sentido bajo una sesión de plataforma; RLS es quien realmente lo impide.
    /// </summary>
    private void AplicarFiltroDeTenant(ModelBuilder modelBuilder)
    {
        foreach (var entidad in modelBuilder.Model.GetEntityTypes())
        {
            if (!typeof(EntidadTenant).IsAssignableFrom(entidad.ClrType))
            {
                continue;
            }

            var parametro = Expression.Parameter(entidad.ClrType, "e");
            var propiedadIdTenant = Expression.Property(parametro, nameof(EntidadTenant.IdTenant));
            var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

            entidad.SetQueryFilter("Tenant", filtro);
        }
    }

    /// <summary>
    /// <see cref="Tenant"/> no hereda de <see cref="EntidadTenant"/> (su propia <c>Id</c>
    /// ES el alcance, ADR-1), así que necesita la variante escrita a mano en vez de la
    /// del loop por convención de <see cref="AplicarFiltroDeTenant"/>.
    /// </summary>
    private void AplicarFiltroDeTenantEnTenant(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(Tenant))!;

        var parametro = Expression.Parameter(typeof(Tenant), "e");
        var propiedadId = Expression.Property(parametro, nameof(Tenant.Id));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadId);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="Usuario"/> no hereda de <see cref="EntidadTenant"/> (su <c>IdTenant</c> es
    /// nullable = plataforma, ADR-1), así que necesita su propia variante en vez de la del
    /// loop de <see cref="AplicarFiltroDeTenant"/>: además de "plataforma o mismo tenant",
    /// también deja pasar todo en modo <see cref="ModoDeAcceso.Login"/> — el único momento
    /// en que se busca una cuenta por <c>mail</c> sin tenant resuelto todavía, exactamente
    /// lo que permiten las policies <c>usuarios_login_lectura</c>/<c>_actualiza</c> del lado
    /// de RLS (gate #2 pendiente). Sin esa rama, un login de un usuario de tenant nunca
    /// encontraría la fila: el filtro compararía <c>IdTenant</c> contra un
    /// <see cref="ITenantActual.Id"/> que en modo login es <c>null</c>.
    /// </summary>
    private void AplicarFiltroDeTenantEnUsuario(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(Usuario))!;

        var parametro = Expression.Parameter(typeof(Usuario), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(Usuario.IdTenant));

        var contexto = Expression.Constant(this, typeof(WaysDbContext));
        var tenantActualDelContexto = Expression.Property(contexto, nameof(TenantActual));

        var esPlataforma = Expression.Property(tenantActualDelContexto, nameof(ITenantActual.EsPlataforma));
        var modo = Expression.Property(tenantActualDelContexto, nameof(ITenantActual.Modo));
        var esLogin = Expression.Equal(modo, Expression.Constant(ModoDeAcceso.Login));
        var esTenant = Expression.Equal(modo, Expression.Constant(ModoDeAcceso.Tenant));
        var idDelContexto = Expression.Property(tenantActualDelContexto, nameof(ITenantActual.Id));

        // `esTenant &&` es obligatorio acá y no en ConstruirFiltroDeTenant: ahí el lado
        // de la comparación nunca es NULL (id de un tenant real), así que un
        // TenantActual.Id nulo (modo Ninguno, fail-closed) jamás iguala por accidente. Acá
        // sí puede — Usuario.IdTenant también es NULL para plataforma — así que sin este
        // guard, modo Ninguno (Id nulo) terminaría viendo las cuentas de plataforma
        // (NULL == NULL) en vez de fallar cerrado.
        var comparacion = Expression.AndAlso(esTenant, Expression.Equal(propiedadIdTenant, idDelContexto));

        var filtro = Expression.OrElse(Expression.OrElse(esPlataforma, esLogin), comparacion);

        entidad.SetQueryFilter("Tenant", Expression.Lambda(filtro, parametro));
    }

    /// <summary>
    /// <see cref="NumeracionCliente"/> no hereda de <see cref="EntidadTenant"/> (su
    /// <c>IdTenant</c> ES la PK, no una FK opcional — mismo motivo que <see cref="Tenant"/>),
    /// así que necesita la variante escrita a mano en vez de la del loop de
    /// <see cref="AplicarFiltroDeTenant"/>.
    /// </summary>
    private void AplicarFiltroDeTenantEnNumeracionCliente(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(NumeracionCliente))!;

        var parametro = Expression.Parameter(typeof(NumeracionCliente), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(NumeracionCliente.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="NumeracionArticulo"/> no hereda de <see cref="EntidadTenant"/> (mismo motivo
    /// que <see cref="NumeracionCliente"/>), así que necesita la variante escrita a mano.
    /// </summary>
    private void AplicarFiltroDeTenantEnNumeracionArticulo(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(NumeracionArticulo))!;

        var parametro = Expression.Parameter(typeof(NumeracionArticulo), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(NumeracionArticulo.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="ArticuloEmpresa"/> no hereda de <see cref="EntidadTenant"/> (task 1.4:
    /// junction PK-only, sin baja lógica), así que el loop por convención de
    /// <see cref="AplicarFiltroDeTenant"/> no la alcanza — necesita la misma variante escrita
    /// a mano que <see cref="AplicarFiltroDeTenantEnNumeracionCliente"/>/
    /// <see cref="AplicarFiltroDeTenantEnNumeracionArticulo"/>, con la diferencia de que acá SÍ
    /// se escribe por <c>SaveChangesAsync</c> normal (no hay guard de rechazo: a diferencia de
    /// los contadores, esta tabla no tiene un asignador atómico que proteger).
    ///
    /// <see cref="ArticuloEmpresa.IdTenant"/> tampoco se auto-estampa acá — al no heredar de
    /// <see cref="EntidadTenant"/>, queda fuera del interceptor que completa <c>IdTenant</c> por
    /// convención; quien construya la fila DEBE asignarlo, y el RLS <c>WITH CHECK</c> rechaza el
    /// INSERT con SQLSTATE 42501 si falta. Pendiente para Slice 2 cuando aterrice el camino de
    /// escritura real (ServicioDeArticulos).
    /// </summary>
    private void AplicarFiltroDeTenantEnArticuloEmpresa(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(ArticuloEmpresa))!;

        var parametro = Expression.Parameter(typeof(ArticuloEmpresa), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(ArticuloEmpresa.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="OfertaLista"/> no hereda de <see cref="EntidadTenant"/> (junction PK-only,
    /// mismo motivo que <see cref="ArticuloEmpresa"/>), así que necesita la misma variante
    /// escrita a mano que <see cref="AplicarFiltroDeTenantEnArticuloEmpresa"/>.
    ///
    /// <see cref="OfertaLista.IdTenant"/> tampoco se auto-estampa acá — quien construya la fila
    /// DEBE asignarlo, y el RLS <c>WITH CHECK</c> rechaza el INSERT con SQLSTATE 42501 si
    /// falta. Pendiente para Slice 2 cuando aterrice el camino de escritura real
    /// (<c>ServicioDeOfertas</c>, replace-set de <c>ofertas_listas</c>).
    /// </summary>
    private void AplicarFiltroDeTenantEnOfertaLista(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(OfertaLista))!;

        var parametro = Expression.Parameter(typeof(OfertaLista), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(OfertaLista.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="ComboComponente"/> no hereda de <see cref="EntidadTenant"/> (sin auditoría ni
    /// baja lógica), así que necesita la misma variante escrita a mano que
    /// <see cref="AplicarFiltroDeTenantEnOfertaLista"/>. Su <c>IdTenant</c> no se auto-estampa:
    /// quien arme la fila lo asigna y el <c>WITH CHECK</c> de RLS rechaza el INSERT si falta.
    /// </summary>
    private void AplicarFiltroDeTenantEnComboComponente(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(ComboComponente))!;

        var parametro = Expression.Parameter(typeof(ComboComponente), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(ComboComponente.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>Mismo motivo que <see cref="AplicarFiltroDeTenantEnComboComponente"/>: no hereda de <see cref="EntidadTenant"/>.</summary>
    private void AplicarFiltroDeTenantEnArticuloComponente(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(ArticuloComponente))!;

        var parametro = Expression.Parameter(typeof(ArticuloComponente), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(ArticuloComponente.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>Mismo motivo que <see cref="AplicarFiltroDeTenantEnComboComponente"/>: no hereda de <see cref="EntidadTenant"/>.</summary>
    private void AplicarFiltroDeTenantEnItemComprobanteVentaConsumo(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(ItemComprobanteVentaConsumo))!;

        var parametro = Expression.Parameter(typeof(ItemComprobanteVentaConsumo), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(ItemComprobanteVentaConsumo.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>Mismo motivo que <see cref="AplicarFiltroDeTenantEnComboComponente"/>: no hereda de <see cref="EntidadTenant"/>.</summary>
    private void AplicarFiltroDeTenantEnItemRemitoConsumo(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(ItemRemitoConsumo))!;

        var parametro = Expression.Parameter(typeof(ItemRemitoConsumo), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(ItemRemitoConsumo.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="NumeracionComprobante"/> no hereda de <see cref="EntidadTenant"/> (PK
    /// compuesta <c>(IdPuntoVenta, TipoComprobante)</c>, mismo motivo que
    /// <see cref="OfertaLista"/>/<see cref="ArticuloEmpresa"/>), así que necesita la misma
    /// variante escrita a mano.
    /// </summary>
    private void AplicarFiltroDeTenantEnNumeracionComprobante(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(NumeracionComprobante))!;

        var parametro = Expression.Parameter(typeof(NumeracionComprobante), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(NumeracionComprobante.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-19a-slice1 (proposal.md §F): <see cref="NumeracionFiscal"/> no hereda de
    /// <see cref="EntidadTenant"/> (PK compuesta <c>(IdPuntoVenta, CodigoAfip)</c>, mismo motivo
    /// que <see cref="NumeracionComprobante"/>), así que necesita la misma variante escrita a
    /// mano.
    /// </summary>
    private void AplicarFiltroDeTenantEnNumeracionFiscal(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(NumeracionFiscal))!;

        var parametro = Expression.Parameter(typeof(NumeracionFiscal), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(NumeracionFiscal.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="AcumuladoDeFacturacion"/> no hereda de <see cref="EntidadTenant"/> (PK compuesta, sin
    /// auditoría), mismo motivo que <see cref="NumeracionFiscal"/>: necesita la variante escrita a mano.
    /// </summary>
    private void AplicarFiltroDeTenantEnAcumuladoDeFacturacion(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(AcumuladoDeFacturacion))!;

        var parametro = Expression.Parameter(typeof(AcumuladoDeFacturacion), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(AcumuladoDeFacturacion.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-pos-reserva-de-numeracion (DB CHANGE GATE aprobado): <see cref="ReservaNumeracion"/>
    /// no hereda de <see cref="EntidadTenant"/> (sin <c>deleted_at</c>: <c>AbandonadaAt</c> ya es
    /// su único ciclo de vida, ver su doc-comment), así que necesita la misma variante escrita a
    /// mano que <see cref="NumeracionComprobante"/>/<see cref="NumeracionFiscal"/>.
    /// </summary>
    private void AplicarFiltroDeTenantEnReservaNumeracion(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(ReservaNumeracion))!;

        var parametro = Expression.Parameter(typeof(ReservaNumeracion), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(ReservaNumeracion.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-5-pos-ventas (Slice 3, design: Table Shapes — write path B): <see cref="Stock"/>
    /// PK-only (mismo motivo que <see cref="NumeracionComprobante"/>/<see cref="OfertaLista"/>),
    /// necesita la variante escrita a mano.
    /// </summary>
    private void AplicarFiltroDeTenantEnStock(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(Stock))!;

        var parametro = Expression.Parameter(typeof(Stock), "e");
        // nameof(Stock.IdTenant) no compila acá: dentro de WaysDbContext, "Stock" resuelve al
        // DbSet<Stock> del mismo nombre (arriba) antes que al tipo — mismo shadowing que
        // cualquier miembro de instancia tapa un tipo de igual nombre en C#. Nombre calificado
        // completo en vez de renombrar el DbSet (que sí matchea doc 10: la tabla es "stock",
        // invariante en singular, igual que su propiedad acá).
        var propiedadIdTenant = Expression.Property(parametro, nameof(Ways.Domain.Stock.Stock.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-12-lotes-vencimientos (Slice 1, design decisión 20): <see cref="StockLote"/>
    /// PK-only, sin auditoría (proposal gate §B, mismo criterio que <see cref="Stock"/>) —
    /// necesita la variante escrita a mano, mismo criterio que
    /// <see cref="AplicarFiltroDeTenantEnStock"/>. <see cref="Lote"/> SÍ hereda
    /// <see cref="EntidadTenant"/> (gate §A), así que el loop por convención de
    /// <see cref="AplicarFiltroDeTenant"/> ya lo cubre — no necesita variante propia.
    /// </summary>
    private void AplicarFiltroDeTenantEnStockLote(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(StockLote))!;

        var parametro = Expression.Parameter(typeof(StockLote), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(StockLote.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-5-pos-ventas (Slice 3, design: Table Shapes — write path B): <see cref="MovimientoStock"/>
    /// es un ledger append-only, no hereda <see cref="EntidadTenant"/> (ver el comentario de la
    /// clase) — necesita la variante escrita a mano, mismo criterio que <see cref="AplicarFiltroDeTenantEnStock"/>.
    /// </summary>
    private void AplicarFiltroDeTenantEnMovimientoStock(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(MovimientoStock))!;

        var parametro = Expression.Parameter(typeof(MovimientoStock), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(MovimientoStock.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-5-pos-ventas (Slice 3, design: Table Shapes — write path C): <see cref="MovimientoCuentaCorriente"/>
    /// es el mismo shape de ledger append-only que <see cref="MovimientoStock"/> — necesita la
    /// variante escrita a mano.
    /// </summary>
    private void AplicarFiltroDeTenantEnMovimientoCuentaCorriente(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(MovimientoCuentaCorriente))!;

        var parametro = Expression.Parameter(typeof(MovimientoCuentaCorriente), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(MovimientoCuentaCorriente.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-15-cc-proveedores-ledger (Slice 1, gate §B): <see cref="MovimientoCuentaCorrienteProveedor"/>
    /// es el mismo shape de ledger append-only que <see cref="MovimientoCuentaCorriente"/> —
    /// necesita la variante escrita a mano. <c>IdTenant</c> se escribe EXPLÍCITO por
    /// <c>EscriturasDeCuentaCorrienteProveedor</c> (slice 2), nunca por <c>EstamparTenant()</c>
    /// (stage-14 decisión 7).
    /// </summary>
    private void AplicarFiltroDeTenantEnMovimientoCuentaCorrienteProveedor(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(MovimientoCuentaCorrienteProveedor))!;

        var parametro = Expression.Parameter(typeof(MovimientoCuentaCorrienteProveedor), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(MovimientoCuentaCorrienteProveedor.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="MovimientoPersonal"/> es un libro append-only que no hereda <see cref="EntidadTenant"/>:
    /// necesita la variante escrita a mano, con <c>IdTenant</c> escrito explícito por
    /// <c>EscriturasDePersonal</c>.
    /// </summary>
    private void AplicarFiltroDeTenantEnMovimientoPersonal(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(MovimientoPersonal))!;

        var parametro = Expression.Parameter(typeof(MovimientoPersonal), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(MovimientoPersonal.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="JornadaPersonal"/> es mutable pero sin baja lógica, así que no hereda <see cref="EntidadTenant"/>:
    /// necesita la variante escrita a mano, con <c>IdTenant</c> escrito explícito por <c>EscriturasDePersonal</c>.
    /// </summary>
    private void AplicarFiltroDeTenantEnJornadaPersonal(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(JornadaPersonal))!;

        var parametro = Expression.Parameter(typeof(JornadaPersonal), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(JornadaPersonal.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-6-turnos-caja (Slice 1, design: Table Shapes — write path B): <see cref="MovimientoCaja"/>
    /// no hereda <see cref="EntidadTenant"/> (ver el comentario de la clase) — necesita la variante
    /// escrita a mano, mismo criterio que
    /// <see cref="AplicarFiltroDeTenantEnMovimientoStock"/>.
    /// </summary>
    private void AplicarFiltroDeTenantEnMovimientoCaja(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(MovimientoCaja))!;

        var parametro = Expression.Parameter(typeof(MovimientoCaja), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(MovimientoCaja.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);

        // No hereda de EntidadBase, así que AplicarFiltroDeBajaLogica no lo alcanza: un retiro dado de baja deja de contar
        // para el arqueo, el resumen, el detalle del turno y el libro de tesorería.
        var parametroDeBaja = Expression.Parameter(typeof(MovimientoCaja), "e");
        entidad.SetQueryFilter(
            "BajaLogica",
            Expression.Lambda(
                Expression.Equal(
                    Expression.Property(parametroDeBaja, nameof(MovimientoCaja.DeletedAt)),
                    Expression.Constant(null, typeof(DateTimeOffset?))),
                parametroDeBaja));
    }

    /// <summary>
    /// stage-6-turnos-caja (Slice 1, design: Table Shapes — write path A): <see cref="ArqueoTurno"/>
    /// es append-only, escrito una sola vez al cierre — misma variante escrita a mano que
    /// <see cref="AplicarFiltroDeTenantEnMovimientoCaja"/>.
    /// </summary>
    private void AplicarFiltroDeTenantEnArqueoTurno(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(ArqueoTurno))!;

        var parametro = Expression.Parameter(typeof(ArqueoTurno), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(ArqueoTurno.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-6-turnos-caja (Slice 1, design: Table Shapes — write path D): <see cref="MovimientoTesoreria"/>
    /// es el mismo shape de ledger append-only que <see cref="MovimientoCaja"/> — necesita la
    /// variante escrita a mano.
    /// </summary>
    private void AplicarFiltroDeTenantEnMovimientoTesoreria(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(MovimientoTesoreria))!;

        var parametro = Expression.Parameter(typeof(MovimientoTesoreria), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(MovimientoTesoreria.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="MovimientoCuenta"/> es un ledger append-only con el mismo shape que
    /// <see cref="MovimientoTesoreria"/>: necesita la variante escrita a mano.
    /// </summary>
    private void AplicarFiltroDeTenantEnMovimientoCuenta(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(MovimientoCuenta))!;

        var parametro = Expression.Parameter(typeof(MovimientoCuenta), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(MovimientoCuenta.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// <see cref="ConciliacionTesoreria"/> es un registro append-only sin baja lógica, como <see cref="MovimientoTesoreria"/>:
    /// necesita la variante escrita a mano.
    /// </summary>
    private void AplicarFiltroDeTenantEnConciliacionTesoreria(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(ConciliacionTesoreria))!;

        var parametro = Expression.Parameter(typeof(ConciliacionTesoreria), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(ConciliacionTesoreria.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary>
    /// stage-14-auditoria-trazabilidad (Slice 1, design decisión 7): <see cref="Ways.Domain.Auditoria.Auditoria"/>
    /// NO hereda <see cref="EntidadTenant"/> (arrastraría <see cref="EntidadBase"/>, que el gate
    /// prohíbe) — necesita la variante escrita a mano, mismo criterio que
    /// <see cref="AplicarFiltroDeTenantEnMovimientoStock"/>. <c>IdTenant</c> se escribe EXPLÍCITO
    /// por el caller (<c>ServicioDeAuditoria</c>), nunca por <c>EstamparTenant()</c>: ese método
    /// pisaría el tenant del SUJETO auditado (proposal decisión 1) con el tenant de la SESIÓN.
    /// </summary>
    private void AplicarFiltroDeTenantEnAuditoria(ModelBuilder modelBuilder)
    {
        var entidad = modelBuilder.Model.FindEntityType(typeof(Ways.Domain.Auditoria.Auditoria))!;

        var parametro = Expression.Parameter(typeof(Ways.Domain.Auditoria.Auditoria), "e");
        var propiedadIdTenant = Expression.Property(parametro, nameof(Ways.Domain.Auditoria.Auditoria.IdTenant));
        var filtro = ConstruirFiltroDeTenant(parametro, propiedadIdTenant);

        entidad.SetQueryFilter("Tenant", filtro);
    }

    /// <summary><c>e => this.TenantActual.EsPlataforma || propiedadDeAlcance == this.TenantActual.Id</c>.
    /// <c>Expression.Constant(this, typeof(WaysDbContext))</c> es lo que EF reconoce como
    /// acceso a la instancia en ejecución, no un valor fijo capturado al armar el modelo.</summary>
    private LambdaExpression ConstruirFiltroDeTenant(ParameterExpression parametro, Expression propiedadDeAlcance)
    {
        var contexto = Expression.Constant(this, typeof(WaysDbContext));
        var tenantActualDelContexto = Expression.Property(contexto, nameof(TenantActual));

        var esPlataforma = Expression.Property(tenantActualDelContexto, nameof(ITenantActual.EsPlataforma));
        var idDelContexto = Expression.Property(tenantActualDelContexto, nameof(ITenantActual.Id));

        var alcanceComoNullable = propiedadDeAlcance.Type == typeof(int?)
            ? propiedadDeAlcance
            : Expression.Convert(propiedadDeAlcance, typeof(int?));

        var comparacion = Expression.Equal(alcanceComoNullable, idDelContexto);

        return Expression.Lambda(Expression.OrElse(esPlataforma, comparacion), parametro);
    }
}
