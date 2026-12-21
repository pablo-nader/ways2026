using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Metadata;
using Ways.Application.Organizacion;
using Ways.Domain.Articulos;
using Ways.Domain.Auditoria;
using Ways.Domain.Caja;
using Ways.Domain.Catalogos;
using Ways.Domain.Clientes;
using Ways.Domain.Combos;
using Ways.Domain.Composicion;
using Ways.Domain.Compras;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Dispositivos;
using Ways.Domain.Asistente;
using Ways.Domain.Faltantes;
using Ways.Domain.MercadoPago;
using Ways.Domain.Fiscal;
using Ways.Domain.Pagos;
using Ways.Domain.Ofertas;
using Ways.Domain.Organizacion;
using Ways.Domain.Precios;
using Ways.Domain.Plantel;
using Ways.Domain.Proveedores;
using Ways.Domain.Stock;
using Ways.Domain.Usuarios;
using Ways.Domain.Ventas;

namespace Ways.Application.Abstracciones;

/// <summary>
/// Superficie de persistencia que ve la capa de aplicación.
/// La implementación concreta (EF Core + Npgsql) vive en Infrastructure.
/// </summary>
public interface IWaysDbContext
{
    DbSet<Usuario> Usuarios { get; }
    DbSet<Rol> Roles { get; }
    DbSet<Tenant> Tenants { get; }
    DbSet<Empresa> Empresas { get; }
    DbSet<PuntoVenta> PuntosVenta { get; }
    DbSet<Sucursal> Sucursales { get; }

    DbSet<Dominio> Dominios { get; }

    DbSet<Vitrina> Vitrinas { get; }

    // stage-desktop-pos: expuesto desde esta slice — ServicioDeDispositivos es el primer
    // consumidor de Application.
    DbSet<Dispositivo> Dispositivos { get; }

    DbSet<Area> Areas { get; }
    DbSet<Categoria> Categorias { get; }
    DbSet<Marca> Marcas { get; }
    DbSet<Producto> Productos { get; }
    DbSet<Variante> Variantes { get; }
    DbSet<Presentacion> Presentaciones { get; }
    DbSet<UnidadMedida> UnidadesMedida { get; }
    DbSet<ArticuloBase> ArticulosBase { get; }
    DbSet<Grupo> Grupos { get; }
    DbSet<MedioPago> MediosPago { get; }
    DbSet<CondicionFiscal> CondicionesFiscales { get; }
    DbSet<AlicuotaIva> AlicuotasIva { get; }
    DbSet<TipoComprobante> TiposComprobante { get; }
    DbSet<Parametro> Parametros { get; }

    // Stage 2 (clientes-proveedores): AsignadorDeNumeroCliente/ServicioDeAprovisionamiento
    // consumen estos 4 desde este mismo lote (a diferencia de los catálogos de tenant de
    // arriba, sin consumidor de Application todavía).
    DbSet<Cliente> Clientes { get; }
    DbSet<Proveedor> Proveedores { get; }
    DbSet<ProveedorDiaPedido> ProveedoresDiasPedido { get; }
    DbSet<ProveedorDiaSinPedido> ProveedoresDiasSinPedido { get; }
    DbSet<Personal> Personal { get; }
    DbSet<MovimientoPersonal> MovimientosPersonal { get; }
    DbSet<JornadaPersonal> JornadasPersonal { get; }
    DbSet<ListaPrecio> ListasPrecio { get; }
    DbSet<NumeracionCliente> NumeracionesClientes { get; }

    // stage-3-articulos-y-precios, Slice 2: primer consumidor de Application de estos 5 —
    // ServicioDeArticulos (articulos/codigos_barra/articulos_empresas) y
    // ServicioDeArticulos.SugerirPrecioAsync (precios, solo lectura esta slice; el alta real
    // vive en ServicioDePrecios, Slice 3). NumeracionesArticulos NO se expone: su único
    // escritor legítimo (AsignadorDeCodigoInternoArticulo) recibe el WaysDbContext concreto
    // por parámetro, no a través de esta interfaz — mismo criterio que NumeracionesClientes
    // arriba, que sí está expuesto porque InicializadorDeBaseDeDatos lo consume vía esta
    // interfaz para su backfill (caso que Articulo no tiene, al ser additive-only).
    DbSet<Articulo> Articulos { get; }
    DbSet<CodigoBarra> CodigosBarra { get; }
    DbSet<CodigoProveedor> CodigosProveedor { get; }
    DbSet<ArticuloEmpresa> ArticulosEmpresas { get; }

    DbSet<ImagenDeArticulo> ImagenesArticulo { get; }
    DbSet<Precio> Precios { get; }

    DbSet<Familia> Familias { get; }

    // stage-4-ofertas, Slice 2: primer consumidor de Application — ServicioDeOfertas
    // (list/create/edit/soft-delete + replace-set de ofertas_listas).
    DbSet<Oferta> Ofertas { get; }
    DbSet<OfertaLista> OfertasListas { get; }

    DbSet<Combo> Combos { get; }
    DbSet<ComboComponente> CombosComponentes { get; }
    DbSet<ArticuloComponente> ArticulosComponentes { get; }
    DbSet<ItemComprobanteVentaConsumo> ItemsComprobanteVentaConsumos { get; }
    DbSet<ItemRemitoConsumo> ItemsRemitoConsumos { get; }

    // stage-5-pos-ventas, Slice 4: ServicioDeVentas es el primer consumidor de Application de
    // estos 6 — Slice 3 solo adelantaba el modelo a la migración (design: Table Shapes A/B/C).
    // NumeracionesComprobante sigue sin exponerse acá (ver el comentario de WaysDbContext):
    // AsignadorDeNumeroComprobante recibe el IWaysDbContext por parámetro y opera con ADO.NET
    // crudo, no un DbSet.
    DbSet<ComprobanteVenta> ComprobantesVenta { get; }
    DbSet<ItemComprobanteVenta> ItemsComprobanteVenta { get; }
    DbSet<Cobro> Cobros { get; }
    DbSet<AplicacionCobro> AplicacionesCobro { get; }
    DbSet<Ways.Domain.Stock.Stock> Stock { get; }
    DbSet<MovimientoStock> MovimientosStock { get; }
    DbSet<MovimientoCuentaCorriente> MovimientosCuentaCorriente { get; }

    // stage-6-turnos-caja, Slice 2: ServicioDeTurnos es el primer consumidor de Application de
    // estos 2 — Slice 1 solo adelantaba el modelo a la migración (design: Table Shapes A/B).
    DbSet<TurnoCaja> TurnosCaja { get; }
    DbSet<MovimientoCaja> MovimientosCaja { get; }

    // stage-6-turnos-caja, Slice 4: ServicioDeTurnos.CerrarAsync es el primer consumidor de
    // Application de estos 2 — Slice 1 solo adelantaba el modelo a la migración (design: Table
    // Shapes A/D). ArqueosTurno es append-only (una fila por medio arqueable, escrita una sola
    // vez al cierre); MovimientosTesoreria encadena su Inicio desde el Final de la última fila
    // del mismo punto de venta.
    DbSet<ArqueoTurno> ArqueosTurno { get; }
    DbSet<MovimientoTesoreria> MovimientosTesoreria { get; }
    DbSet<CuentaTesoreria> CuentasTesoreria { get; }
    DbSet<MovimientoCuenta> MovimientosCuenta { get; }
    DbSet<ConciliacionTesoreria> ConciliacionesTesoreria { get; }

    // stage-6-turnos-caja, Slice 3: ServicioDePagos es el primer consumidor de Application de
    // este DbSet — Slice 1 solo adelantaba el modelo a la migración (design: Table Shapes C).
    DbSet<Pago> Pagos { get; }
    DbSet<ItemPago> ItemsPago { get; }
    DbSet<AplicacionPago> AplicacionesPago { get; }
    DbSet<AplicacionNotaCreditoCompra> AplicacionesNotaCreditoCompra { get; }

    // stage-8-compras-transferencias-inventario, Slice 2: ServicioDeCompras es el primer
    // consumidor de Application de estos 2 — Slice 1 solo adelantaba el modelo a la migración
    // (design: Table Shapes A/B).
    DbSet<ComprobanteCompra> ComprobantesCompra { get; }
    DbSet<ItemComprobanteCompra> ItemsComprobanteCompra { get; }
    DbSet<AlicuotaComprobanteCompra> AlicuotasComprobanteCompra { get; }
    DbSet<PercepcionComprobanteCompra> PercepcionesComprobanteCompra { get; }

    // stage-12-lotes-vencimientos, Slice 3: ServicioDeLotes es el primer consumidor de
    // Application de estos 2 — Slice 1 solo adelantaba el modelo a la migración (proposal gate
    // §A/§B).
    DbSet<Lote> Lotes { get; }
    DbSet<StockLote> StockLotes { get; }

    // stage-14-auditoria-trazabilidad, Slice 1: ServicioDeAuditoria.Registrar es el primer
    // (y único, en esta slice) escritor — nadie más consume este DbSet todavía (slices 2-4).
    // Nombre totalmente calificado, mismo motivo que Ways.Domain.Stock.Stock arriba: la
    // propiedad "Auditoria" colisionaría con el tipo del mismo nombre del namespace homónimo.
    DbSet<Ways.Domain.Auditoria.Auditoria> Auditoria { get; }

    // stage-15-cc-proveedores-ledger, Slice 1: la fixture de fidelidad del backfill (task 1.20)
    // es el primer consumidor de Application de este DbSet — EscriturasDeCuentaCorrienteProveedor
    // (slice 2) no lo necesita (opera raw-ADO, mismo criterio que EscriturasDeCuentaCorriente).
    DbSet<MovimientoCuentaCorrienteProveedor> MovimientosCuentaCorrienteProveedor { get; }

    // stage-16-ordenes-de-compra, Slice 2: ServicioDeOrdenesDeCompra es el primer consumidor de
    // Application de estos 2 — Slice 1 solo adelanta el modelo a la migración (proposal §B/§C).
    DbSet<OrdenCompra> OrdenesCompra { get; }
    DbSet<ItemOrdenCompra> ItemsOrdenCompra { get; }
    DbSet<OrdenCompraRecurrente> OrdenesCompraRecurrentes { get; }
    DbSet<Faltante> Faltantes { get; }
    DbSet<PropuestaAsistente> PropuestasAsistente { get; }

    // stage-17-presupuestos-y-remitos, Slice 1 (task 1.17, design.md:448): expuestos desde esta
    // slice — a diferencia del "modelo adelantado a la migración" de OrdenCompra/ItemOrdenCompra
    // arriba (sin consumidor de Application en su propio lote), acá el task list del slice pide
    // explícitamente los dos `DbSet` en esta interfaz ya en slice 1. `ServicioDePresupuestos`
    // (slice 2) es el primer consumidor real.
    DbSet<Presupuesto> Presupuestos { get; }
    DbSet<ItemPresupuesto> ItemsPresupuesto { get; }

    // stage-17-presupuestos-y-remitos, Slice 4 (task 4.18, design.md:448): expuestos desde esta
    // slice, mismo criterio que Presupuesto/ItemPresupuesto (task 1.17) — ServicioDeRemitos
    // (slice 5) es el primer consumidor real.
    DbSet<Remito> Remitos { get; }
    DbSet<ItemRemito> ItemsRemito { get; }

    // stage-19a-slice1 (schema fiscal, DB CHANGE GATE ratificado): expuesto desde esta slice —
    // ServicioDeCertificados (slice 4) es el primer consumidor de Application. NumeracionFiscal
    // sigue sin exponerse acá (ver el comentario de WaysDbContext): AsignadorDeNumeroFiscal
    // (slice 4) recibe el IWaysDbContext concreto por parámetro y opera con ADO.NET crudo.
    DbSet<CertificadoFiscal> CertificadosFiscales { get; }

    // Conexión OAuth de cada empresa con Mercado Pago; los tokens van cifrados y no salen del servicio.
    DbSet<ConexionMercadoPago> ConexionesMercadoPago { get; }

    DbSet<LocalMercadoPago> LocalesMercadoPago { get; }

    DbSet<CajaMercadoPago> CajasMercadoPago { get; }

    DbSet<CobroMercadoPago> CobrosMercadoPago { get; }

    // Reportes de transacciones de Mercado Pago importados (E6) y sus filas con el resultado del cotejo.
    DbSet<ConciliacionMercadoPago> ConciliacionesMercadoPago { get; }

    DbSet<FilaConciliacionMercadoPago> FilasConciliacionMercadoPago { get; }

    // Movimientos de tesorería que una conciliación propone (diferencia de comisión y retiros) y el Admin aplica o descarta (E7).
    DbSet<PropuestaDeTesoreriaMercadoPago> PropuestasTesoreriaMercadoPago { get; }

    // Decisión de facturar una venta (facturación por medio de pago). El acumulado por medio y mes NO se
    // expone: su único escritor es un upsert crudo, como numeraciones_fiscales.
    DbSet<FacturacionDeVenta> FacturacionesDeVenta { get; }

    // stage-pos-reserva-de-numeracion: expuesto desde esta slice — ServicioDeVentas.
    // ExigirNumeroPreasignadoPropioAsync (chequeo de pertenencia del número pre-asignado, vía
    // LINQ) es el único consumidor de lectura de Application hoy;
    // ServicioDeReservasDeNumeracion no lo necesita (delega toda la escritura/lectura del bloque
    // a AsignadorDeNumeroComprobante.ReservarBloqueAsync, que opera con ADO.NET crudo, no vía
    // este DbSet — mismo criterio que NumeracionesComprobante, que por eso sigue sin exponerse
    // acá).
    DbSet<ReservaNumeracion> ReservasNumeracion { get; }

    /// <summary>Superficie de transacción/conexión de EF Core (slice 3, tarea 3F,
    /// <c>ServicioDeAprovisionamiento</c>, ADR-16): <c>CreateExecutionStrategy().ExecuteAsync</c>
    /// y <c>BeginTransactionAsync</c> no tienen un equivalente más angosto en este proyecto.
    /// Sigue sin exponer el <see cref="Microsoft.EntityFrameworkCore.DbContext"/> concreto:
    /// <c>DatabaseFacade</c> es la misma abstracción de EF Core que ya expone la superficie
    /// pública de cualquier <c>DbContext</c>, no un tipo de Infrastructure.</summary>
    DatabaseFacade Database { get; }

    /// <summary>Metadata del modelo (stage-20 slice 3, D1): <see cref="InspectorDeUso"/> arma
    /// su statement recorriendo <c>GetReferencingForeignKeys()</c>, que es la única fuente
    /// posible del conjunto de dependientes — cualquier lista escrita a mano se desactualiza en
    /// silencio. Mismo criterio que <c>Database</c> arriba: <c>IModel</c> es la misma abstracción
    /// de EF Core que ya expone la superficie pública de cualquier <c>DbContext</c>, no un tipo
    /// de Infrastructure, y <c>DbContext.Model</c> la satisface implícitamente — la interfaz gana
    /// una línea y ninguna implementación cambia.</summary>
    IModel Model { get; }

    /// <summary>Rastreador de cambios (<c>ef-retry-safe-writes</c>, forma (a)): la única pieza
    /// que hace retry-safe a un lambda de <c>ExecuteAsync</c> que agrega entidades — un
    /// <c>Clear()</c> como primera sentencia descarta las entidades <c>Added</c> del intento
    /// fallido antes de que el intento siguiente las reconstruya, así el
    /// <c>SaveChangesAsync</c> final inserta un solo set y no dos. Mismo criterio que
    /// <c>Database</c>/<c>Model</c> arriba: <c>ChangeTracker</c> es la misma abstracción de EF
    /// Core que ya expone la superficie pública de cualquier <c>DbContext</c>, no un tipo de
    /// Infrastructure. También sirve para dejar de rastrear solo lo que una operación revertida
    /// agregó (<c>Entries()</c> y <c>State = Detached</c>), sin tocar lo que el llamador ya tenía
    /// rastreado.</summary>
    ChangeTracker ChangeTracker { get; }

    Task<int> SaveChangesAsync(CancellationToken cancellationToken = default);
}
