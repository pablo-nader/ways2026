using Microsoft.Extensions.DependencyInjection;
using Ways.Application.Asistente;
using Ways.Application.Abstracciones;
using Ways.Application.Articulos;
using Ways.Application.ArticulosBase;
using Ways.Application.Auditoria;
using Ways.Application.Bajas;
using Ways.Application.Caja;
using Ways.Application.CatalogoOnline;
using Ways.Application.Catalogos;
using Ways.Application.Clientes;
using Ways.Application.Combos;
using Ways.Application.Composicion;
using Ways.Application.Compras;
using Ways.Application.CuentaCorriente;
using Ways.Application.Dispositivos;
using Ways.Application.Dominios;
using Ways.Application.Etiquetas;
using Ways.Application.Faltantes;
using Ways.Application.Familias;
using Ways.Application.Fiscal;
using Ways.Application.MercadoPago;
using Ways.Application.Pagos;
using Ways.Application.Ofertas;
using Ways.Application.Organizacion;
using Ways.Application.Parametros;
using Ways.Application.Pos;
using Ways.Application.Precios;
using Ways.Application.Plantel;
using Ways.Application.Proveedores;
using Ways.Application.Reportes;
using Ways.Application.Stock;
using Ways.Application.Usuarios;
using Ways.Application.Ventas;
using Ways.Application.Vitrinas;

namespace Ways.Application;

public static class DependencyInjection
{
    public static IServiceCollection AgregarApplication(this IServiceCollection services)
    {
        services.AddSingleton<IRelojDelSistema, RelojDelSistema>();

        // stage-14-auditoria-trazabilidad, Slice 1: el writer se registra completo desde esta
        // slice, aunque sin call sites todavía (slices 2-4 lo inyectan recién ahí).
        services.AddScoped<ServicioDeAuditoria>();
        // stage-14-auditoria-trazabilidad, Slice 5: el lado de lectura — GET /api/auditoria.
        services.AddScoped<ServicioDeConsultaDeAuditoria>();

        // AsignadorDeNumeroCliente (Ways.Application.Clientes) es estática, sin ciclo de
        // vida de DI que registrar — el IWaysDbContext llega por parámetro en cada llamada.

        services.AddScoped<ServicioDeAutenticacion>();
        services.AddScoped<ServicioDeUsuarios>();
        services.AddScoped<ServicioDePerfil>();

        // stage-desktop-pos: pairing/resolución de dispositivos de escritorio.
        services.AddScoped<ServicioDeDispositivos>();

        // Dominios propios de cada tenant: alta, verificación y baja, solo plataforma.
        services.AddScoped<ServicioDeDominios>();

        // Vitrina pública de cada empresa: la administra el admin del tenant.
        services.AddScoped<ServicioDeVitrinas>();

        // Tienda online: publicación e imagen de cada artículo (admin) y consulta del catálogo público.
        services.AddScoped<ServicioDeCatalogoWeb>();
        services.AddScoped<ConsultaDeCatalogoPublico>();
        services.AddScoped<ConsultaDeCombosPublicos>();

        services.AddScoped<ServicioDeAreas>();
        services.AddScoped<ServicioDeMarcas>();
        services.AddScoped<ServicioDeProductos>();
        services.AddScoped<ServicioDeVariantes>();
        services.AddScoped<ServicioDePresentaciones>();
        services.AddScoped<ServicioDeUnidadesDeMedida>();
        services.AddScoped<ServicioDeArticulosBase>();
        services.AddScoped<ServicioDeGrupos>();
        services.AddScoped<ServicioDeMediosPago>();
        services.AddScoped<ServicioDeCategorias>();
        services.AddScoped<ServicioDeCatalogosFiscales>();
        services.AddScoped<ServicioDeListasPrecio>();

        services.AddScoped<ServicioDeParametros>();

        services.AddScoped<ServicioDeClientes>();
        services.AddScoped<ServicioDeProveedores>();
        services.AddScoped<ServicioDePersonal>();
        services.AddScoped<ServicioDeCuentaDePersonal>();
        services.AddScoped<ServicioDeCargaSemanalDeHoras>();
        services.AddScoped<ServicioDePagoDePersonal>();
        services.AddScoped<ServicioDeArticulos>();
        services.AddScoped<ServicioDePrecios>();
        services.AddScoped<ServicioDeFamilias>();
        services.AddScoped<ServicioDeAgrupacionDeFamilias>();
        services.AddScoped<ServicioDeOfertas>();
        services.AddScoped<ServicioDeCombos>();

        // stage-articulos-grilla-api: GET /api/articulos/grilla — compone ServicioDePrecios
        // (mismo criterio que ServicioDeEtiquetas más abajo), registrado junto al resto de
        // Articulos.
        services.AddScoped<ServicioDeGrillaDeArticulos>();

        // stage-18-etiquetas-y-consulta, Slice 2 (task 2.23): compone ServicioDeArticulos
        // (selección por filtro) + ServicioDeOfertas (precio/ofertas) — registrado después de
        // ambos, aunque el orden de AddScoped no importa para la resolución de DI.
        services.AddScoped<ServicioDeEtiquetas>();

        services.AddScoped<ServicioDeEscaneo>();
        services.AddScoped<ServicioDeVentas>();
        services.AddScoped<ServicioDeCambioDeMedios>();
        services.AddScoped<ServicioDeVentasDeAdministracion>();

        // stage-pos-reserva-de-numeracion (DB CHANGE GATE aprobado): reserva de bloques offline,
        // registrado junto a ServicioDeVentas por compartir el mismo espacio de numeración.
        services.AddScoped<ServicioDeReservasDeNumeracion>();

        // stage-pos-venta-offline-backend (Parte A): instantánea de venta offline — compone
        // ServicioDeOfertas (precio en lote), registrado junto al resto de Ventas/POS.
        services.AddMemoryCache();
        services.AddScoped<ServicioDeInstantaneaDePos>();

        // Rendición de la cola local del dispositivo (POST /api/pos/rendicion-de-cola) — el insumo
        // de la guarda de cierre de turno; registrado junto a ServicioDeInstantaneaDePos por
        // compartir su forma exacta (device-only, su propio punto de venta).
        services.AddScoped<ServicioDeRendicionDeCola>();

        services.AddScoped<ServicioDeFaltantes>();

        // Propuestas del asistente: el registro de ejecutores es el único lugar que conoce los tipos de operación.
        services.AddScoped<ServicioDePropuestasAsistente>();
        services.AddScoped<IEjecutorDePropuesta, EjecutorDeAjusteDeStock>();

        services.AddScoped<ServicioDeComposicion>();
        services.AddScoped<ServicioDeStock>();
        services.AddScoped<ServicioDeMovimientosDeStock>();
        services.AddScoped<ServicioDeLotes>();

        // stage-6-turnos-caja, Slice 4: LectorDeMovimientosDelTurno es el único lector de la
        // derivación (design decisión 5), compartido por ServicioDeTurnos.CerrarAsync y
        // ServicioDeResumenDeTurno. LectorDeContenidoDeResumen (follow-up D6-content
        // enrichment) es un lector HERMANO, solo consumido por ServicioDeResumenDeTurno.
        services.AddScoped<LectorDeMovimientosDelTurno>();
        services.AddScoped<LectorDeContenidoDeResumen>();
        // etapa 5 (cierre por retiro): armador compartido por ServicioDeTurnos.CerrarPorRetiroAsync
        // y ObtenerResumenDeCierreAsync — ver su doc-comment.
        services.AddScoped<LectorDeResumenDeCierrePorRetiro>();
        // La IO de la guarda de rendición de dispositivos del cierre — consumida solo por
        // ServicioDeTurnos (los dos modos de cierre), igual que los dos lectores de arriba.
        services.AddScoped<LectorDeRendicionDeDispositivos>();
        services.AddScoped<ServicioDeTurnos>();
        services.AddScoped<ServicioDeRetiros>();
        services.AddScoped<ServicioDeResumenDeTurno>();
        services.AddScoped<VisibilidadDeTurnos>();
        services.AddScoped<ServicioDeAplicacionesDeNotasDeCredito>();
        services.AddScoped<ServicioDePagos>();

        // stage-7-cuenta-corriente (Slice 2): pago a cuenta (RC) — reusa
        // ServicioDeTurnos.ExigirTurnoAbiertoBajoLockAsync, se registra junto a la caja.
        services.AddScoped<ServicioDeCuentaCorriente>();
        services.AddScoped<ServicioDeCobros>();

        // stage-7-cuenta-corriente (Slice 3): reliquidación a precio del día — el lector de
        // elegibles alimenta tanto el preview como el commit del servicio.
        services.AddScoped<LectorDeConsumosReliquidables>();
        services.AddScoped<ServicioDeReliquidacion>();

        services.AddScoped<ServicioDeAprovisionamiento>();
        services.AddScoped<ServicioDeOrganizacion>();

        // stage-20-organizacion-relaciones-y-bajas, Slice 3: el guard de uso se registra completo
        // desde esta slice y SIN NINGÚN LLAMADOR a propósito (design OD3) — no hay red de base
        // atrás suyo (db-error-backstops es estructuralmente N/A), así que se entrega inerte para
        // poder revisarlo por sus propios méritos antes de que algo pueda invocarlo. La slice 4 lo
        // cablea. InventarioDeDependientes es estático y puro: no tiene ciclo de vida que registrar.
        services.AddScoped<InspectorDeUso>();

        // fix/bajas-catalogos-guarda-de-uso: el guard de referencias de los catálogos de
        // tenant y proveedores — reusa InspectorDeUso en modo referencia (sin corte por
        // created_at, ver el doc-comment de GuardaDeReferencias).
        services.AddScoped<GuardaDeReferencias>();
        services.AddScoped<IUsoEnLote>(sp => sp.GetRequiredService<GuardaDeReferencias>());

        // stage-8-compras-transferencias-inventario, Slice 2: el ciclo de vida entero de la
        // compra — reusa ServicioDePrecios (AplicarPrecioSugeridoAsync), nunca
        // ServicioDeStock/ServicioDeVentas (Slice 2 non-negotiable).
        services.AddScoped<ServicioDeCompras>();
        // stage-8-compras-transferencias-inventario, Slice 4: el saldo derivado del proveedor
        // (design decisión 11) — dedicado, no extiende ServicioDeProveedores.
        services.AddScoped<ServicioDeSaldoDeProveedor>();

        // stage-16-ordenes-de-compra, Slice 2: borrador CRUD + enviar (numeración propia, serie
        // 'OC', vía AsignadorDeNumeroComprobante — no se toca). cerrar/anular llegan en slice 4.
        services.AddScoped<ServicioDeOrdenesDeCompra>();

        // stage-15-cc-proveedores-ledger, Slice 4: el lado de lectura del ledger de proveedores —
        // estado de cuenta paginado (task 4.3).
        services.AddScoped<ServicioDeCuentaCorrienteDeProveedor>();

        // stage-17-presupuestos-y-remitos, Slice 2: ABM + enviar (numeración propia, serie
        // 'PRES', vía AsignadorDeNumeroComprobante — no se toca) + anular. La conversión
        // (EscriturasDePresupuesto, llamada desde ServicioDeVentas) llega en Slice 3.
        services.AddScoped<ServicioDePresupuestos>();

        // stage-17-presupuestos-y-remitos, Slice 5: ABM + emitir (numeración propia, serie 'REM',
        // FEFO, el cuarto write site de stock) + anular.
        services.AddScoped<ServicioDeRemitos>();

        // stage-17-presupuestos-y-remitos, Slice 6: la consolidación — N remitos emitidos en UN
        // comprobante TXR itemless (serie 'TXR', vía AsignadorDeNumeroComprobante — no se toca).
        services.AddScoped<ServicioDeFacturacionDeRemitos>();

        // stage-10-agregacion-dashboard, Slice 2: LectorDeSerieTemporal es la única superficie de
        // SQL crudo de toda la etapa (design decisión 2) — ServicioDeReportesDeVentas es su
        // primer consumidor.
        services.AddScoped<LectorDeSerieTemporal>();
        services.AddScoped<ServicioDeReportesDeVentas>();
        services.AddScoped<ServicioDeConsultasDeVentas>();
        services.AddScoped<ServicioDeFichaDeArticulo>();
        services.AddScoped<ServicioDeResumenDeArticulo>();

        // stage-10-agregacion-dashboard, Slice 5: ServicioDeReportesDeEgresos reusa
        // LectorDeSerieTemporal para pagos/resumen; compras/por-proveedor es LINQ puro.
        services.AddScoped<ServicioDeReportesDeEgresos>();
        services.AddScoped<ServicioDeLibroIva>();
        // stage-10-agregacion-dashboard, Slice 5: top artículos — LINQ puro, sin costo/margen
        // (eso vive en ServicioDeReportesDeRentabilidad, slice 4, bajo LecturaDeRentabilidad).
        services.AddScoped<ServicioDeReportesDeArticulos>();
        // stage-10-agregacion-dashboard, Slice 4: el margen — LINQ propio, sin dependencia de
        // LectorDeSerieTemporal (no bucketea, design: Interfaces / Contracts Rentabilidad).
        services.AddScoped<ServicioDeReportesDeRentabilidad>();

        // stage-11-exportacion-reportes, Slice 5a (design: G2/G3 — minimal aggregation):
        // ServicioDeHistoricoDeCajas es la única agregación nueva de la slice (G2 histórico);
        // LectorDeLineasDelTurno son dos lecturas indexadas llanas para el detalle del turno
        // (G2 detail), consumidas junto a ServicioDeResumenDeTurno, ya registrado arriba.
        services.AddScoped<ServicioDeHistoricoDeCajas>();
        services.AddScoped<LectorDeLineasDelTurno>();

        // stage-11-exportacion-reportes, Slice 7 (design: G2/G3 — minimal aggregation): G3, el
        // libro de tesorería — cero derivación, solo lectura encadenada por Id.
        services.AddScoped<ServicioDeCuentasDeTesoreria>();
        services.AddScoped<ServicioDeAjusteDeCuentaDeTesoreria>();
        services.AddScoped<ServicioDeReconstruccionDeCuentas>();
        services.AddScoped<ServicioDeAjusteDeEfectivoDeTesoreria>();
        services.AddScoped<ServicioDeConciliacionDeTesoreria>();
        services.AddScoped<ServicioDeLibroDeTesoreria>();
        services.AddScoped<AcumuladorDeSaldosDeTesoreria>();
        services.AddScoped<ServicioDeReportesDeValoracion>();

        // stage-11-exportacion-reportes, Slice 9 (proposal decisión 10, droppable a Etapa 13):
        // existencias — LINQ puro sobre stock ⋈ articulos, sin dependencia de LectorDeSerieTemporal.
        services.AddScoped<ServicioDeReportesDeStock>();

        // stage-19a-slice4: el ABM de certificados fiscales bajo Politicas.AdministracionFiscal —
        // IAlmacenDeClavesFiscales se registra del lado de Infrastructure (DependencyInjection.cs),
        // que es donde vive la implementación concreta del cifrado (CifradoDeClavesFiscales).
        services.AddScoped<ServicioDeCertificados>();

        // Conexión OAuth de cada empresa con Mercado Pago; el cliente HTTP, el cifrado y el protector del state viven en Infrastructure.
        services.AddScoped<ServicioDeConexionMercadoPago>();
        services.AddScoped<ServicioDeLocalesMercadoPago>();
        services.AddScoped<ServicioDeCajasMercadoPago>();
        services.AddScoped<ServicioDeTerminalesMercadoPago>();
        services.AddScoped<ServicioDeDiagnosticoMercadoPago>();
        services.AddScoped<ServicioDeCobrosMercadoPago>();
        services.AddScoped<ServicioDeConciliacionMercadoPago>();
        services.AddScoped<ServicioDePropuestasDeTesoreriaMercadoPago>();
        services.AddScoped<ServicioDeRenovacionDeConexionesMercadoPago>();
        services.AddScoped<ServicioDeAvisosDeMercadoPago>();
        services.AddScoped<IProveedorDeTokenMercadoPago, ProveedorDeTokenMercadoPago>();

        return services;
    }
}
