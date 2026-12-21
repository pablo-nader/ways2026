using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Ways.Api.Seguridad;

namespace Ways.IntegrationTests;

/// <summary>
/// Stage-5-pos-ventas, Slice 1 (task 1.7, design: Authorization Surface — omission guard,
/// mandatory). ASP.NET Core compone metadata de autorización con AND (design decisión 6): un
/// endpoint de escritura bajo un grupo relajado a <see cref="Politicas.OperacionDePos"/> queda
/// abierto a Vendedor si alguien olvida apilar <see cref="Politicas.GestionDeCatalogo"/>. Esta
/// prueba camina el <see cref="EndpointDataSource"/> real (no una lista mantenida a mano de
/// rutas) y falla la build ante ese olvido, en vez de depender de la disciplina del siguiente
/// PR.
///
/// El allowlist cubre dos familias, ambas explícitas y comentadas: (a) las cuatro rutas que el
/// design nombra por su cuenta — el carryover de <c>/api/ofertas/resolver</c> (etapa 4) y el
/// contrato de checkout/anulación que Slice 4/5 todavía no aterrizan (quedan acá ya, para que
/// esta prueba no requiera edición cuando aparezcan); (b) los endpoints de escritura
/// preexistentes que NUNCA estuvieron bajo <c>GestionDeCatalogo</c> porque viven en una
/// superficie administrativa distinta y más estricta (usuarios, organización, aprovisionamiento
/// de plataforma, login) — ninguno de esos grupos admite Vendedor, así que no son el riesgo que
/// esta prueba vigila, pero tienen que declararse a propósito para que el chequeo sea honesto
/// sobre TODO el <see cref="EndpointDataSource"/>, no solo sobre los cinco grupos que este slice
/// re-gateó.
/// </summary>
[Collection("Ways.IntegrationTests secuencial")]
public class SuperficieDeAutorizacionTests(WaysApiFixture fixture) : IClassFixture<WaysApiFixture>
{
    private static readonly HashSet<(string Metodo, string Ruta)> Allowlist =
    [
        // Los cuatro que el design nombra explícitamente.
        ("POST", "/api/auth/login"),
        ("POST", "/api/auth/logout"),
        // Autoservicio del usuario en sesión sobre su propia cuenta (cualquier rol, sin id en la ruta).
        ("PUT", "/api/auth/perfil"),
        ("POST", "/api/auth/cambiar-password"),
        // stage-desktop-pos: login de cajero contra un dispositivo ya vinculado — anónimo, mismo
        // criterio EXACTO que "/api/auth/login" de arriba (ninguno de los dos puede exigir una
        // policy de rol: son los dos únicos puntos de entrada SIN sesión previa del sistema).
        ("POST", "/api/auth/login-dispositivo"),
        // Webhook de Mercado Pago (E3-T4): anónimo a propósito, sin sesión ni rol; la firma x-signature es la única credencial.
        // Sus pruebas (firma válida/inválida, ts, orden desconocida, aislamiento por tenant) están en MercadoPagoWebhookTests.
        ("POST", "/api/integraciones/mercadopago/webhook"),
        ("POST", "/api/ofertas/resolver"),
        // feature combos (T3b): la vista previa del carrito con combos — read-only POST, mismo grupo
        // y mismo criterio exacto que "/api/ofertas/resolver" de arriba (el cajero Vendedor la
        // llama en cada cambio del carrito). El positivo por rol real es
        // CombosPrevisualizacionTests.UnVendedorPrevisualizaElCarritoConCombos.
        ("POST", "/api/ofertas/resolver-con-combos"),
        // Marca de ofertas del POS: lectura pura por POST (lote de ids), mismo grupo y mismo criterio exacto que
        // "/api/ofertas/resolver" (el Vendedor la llama en cada búsqueda). El positivo por rol real es
        // OfertasVigentesTests.UnVendedorConsultaLasOfertasVigentes.
        ("POST", "/api/ofertas/vigentes"),
        // Slice 4 (task 4.6): MapGroup("/api/ventas").MapPost("/", ...) — el RoutePattern.RawText
        // real lleva la barra final (mismo shape que "/api/plataforma/tenants/"/"/api/usuarios/"
        // más abajo), a diferencia del literal sin barra que este allowlist traía adelantado
        // desde Slice 1.
        ("POST", "/api/ventas/"),
        // stage-5-pos-ventas (Slice 5, task 5.2): el RawText real lleva la restricción ":int"
        // (mismo criterio que "/api/empresas/{id:int}"/"/api/puntos-venta/{id:int}" más abajo,
        // y que el propio GET "/api/ventas/{id:int}" del mismo grupo) — corrige el literal sin
        // restricción que este allowlist traía adelantado desde Slice 1.
        ("POST", "/api/ventas/{id:int}/anulacion"),
        // Vista previa de una devolución: lectura pura por POST (el cuerpo lleva las líneas), mismo grupo y gate que el checkout.
        ("POST", "/api/ventas/devoluciones/previsualizacion"),
        // Cambio de medios de una venta del turno abierto desde la caja: mismo criterio que la anulación (un Vendedor corrige lo
        // que cobró). Su prueba positiva por rol es CambioDeMediosDeVentaTests.UnVendedorCambiaElMedioDeUnaVentaDelTurnoAbiertoYQuedaAuditado.
        ("PUT", "/api/ventas/{id:int}/medios"),
        // stage-pos-reserva-de-numeracion (DB CHANGE GATE aprobado): reserva de bloque offline —
        // mismo grupo /api/ventas, mismo criterio que "/api/ventas/" (OperacionDePos, sin
        // GestionDeCatalogo apilado: un Vendedor/cajero de dispositivo tiene que poder pedir su
        // propio bloque). Apila RequiereDispositivo en su lugar (Politicas.cs) — el positivo por
        // rol real (un cajero Vendedor logueado por dispositivo reservando con éxito) lo cubre
        // ReservaDeNumeracionEndpointsTests.ReservarUnBloqueDevuelveElRangoYCreaUnaFilaViva.
        ("POST", "/api/ventas/reservas-numeracion"),
        // Rendición de la cola local del dispositivo — mismo grupo /api/pos y mismo criterio que
        // GET /api/pos/instantanea: sin GestionDeCatalogo apilado (es el cajero Vendedor del
        // dispositivo el que rinde, no un admin), con RequiereDispositivo en su lugar. El positivo
        // por rol real lo cubre
        // RendicionDeColaEndpointsTests.UnCajeroVendedorDeDispositivoRindeSuColaYQuedaPersistida.
        ("POST", "/api/pos/rendicion-de-cola"),
        // Faltantes: el cajero los anota desde su dispositivo (OperacionDePos + RequiereDispositivo; positivo por rol en
        // FaltantesEndpointsTests.ElCajeroAnotaUnArticulo...). Marcar repuesto es de Supervisor y Admin
        // (GestionDeFaltantes; positivo en MarcarRepuestoAlcanzaTodosLosPendientes...).
        ("POST", "/api/pos/faltantes"),
        // Pedidos del día: el cajero marca y desmarca recibida una orden desde su dispositivo (OperacionDePos +
        // RequiereDispositivo; positivos por rol real en PedidosDelDiaPosEndpointsTests.MarcarRecibida... y DesmarcarVuelve...).
        ("POST", "/api/pos/pedidos-del-dia/ordenes/{id:int}/recibida"),
        ("DELETE", "/api/pos/pedidos-del-dia/ordenes/{id:int}/recibida"),
        // El cajero paga la orden del día desde el cajón de su turno (OperacionDePos + RequiereDispositivo; positivo por rol real en
        // PedidosDelDiaPosEndpointsTests.PagarConDosMedios...; la sesión sin dispositivo recibe 403 en UnaSesionSinDispositivoNoPagaLaOrden).
        ("POST", "/api/pos/pedidos-del-dia/ordenes/{id:int}/pago"),
        ("POST", "/api/faltantes/repuesto"),
        // Bandeja de propuestas del asistente: el grupo exige GestionDeAsistente (Supervisor y Admin) y, además, cada
        // propuesta se resuelve con la política de su tipo (para ajuste_de_stock, GestionDeCatalogo). Positivos por rol real en
        // PropuestasAsistenteEndpointsTests.ConfirmarEjecuta... y UnSupervisorNoVeNiResuelve...
        ("POST", "/api/propuestas-asistente/{id:int}/confirmacion"),
        ("POST", "/api/propuestas-asistente/{id:int}/descarte"),
        // Cobros con QR de Mercado Pago del dispositivo: mismo grupo /api/pos y mismo criterio que la rendición de cola (los hace el cajero
        // Vendedor del dispositivo, no un admin), con RequiereDispositivo en su lugar. Los positivos por rol real los cubre
        // MercadoPagoCobrosTests (un cajero de dispositivo crea y cancela; una sesión web recibe 403).
        ("POST", "/api/pos/mercadopago/cobros/"),
        ("POST", "/api/pos/mercadopago/cobros/{idCobro:int}/cancelar"),
        ("POST", "/api/pos/mercadopago/cobros/{idCobro:int}/apartar"),
        // Alta rápida de cliente desde el POS: mismo grupo /api/clientes (OperacionDePos), sin
        // GestionDeCatalogo apilado porque la hace el Vendedor. El positivo por rol real es
        // ClientesEndpointsTests.UnVendedorCreaUnClienteRapidoConLosDefaultsForzados.
        ("POST", "/api/clientes/rapido"),

        // stage-6-turnos-caja (Slice 2, task 2.6): apertura de turno y movimientos de caja — sin
        // GestionDeCatalogo apilado, mismo criterio que "/api/ventas/" (un Vendedor tiene que
        // poder abrir su turno y registrar un retiro/refuerzo).
        ("POST", "/api/caja/turnos/"),
        ("POST", "/api/caja/turnos/{id:int}/movimientos"),
        // stage-6-turnos-caja (Slice 4, task 4.8): cierre de turno — mismo criterio que las dos
        // rutas de arriba (proposal decisión 2 ofrece tightening a Supervisor+Admin, flagged en
        // el gate; sigue OperacionDePos por ahora, sin decisión tomada).
        ("POST", "/api/caja/turnos/{id:int}/cierre"),
        // etapa "cierre por retiro" (spec arqueo-de-cierre: Cierre Por Retiro): el SEGUNDO modo
        // de cierre, mapeado en el MISMO grupo /api/caja/turnos y por lo tanto bajo la MISMA
        // OperacionDePos que "/cierre" (CajaEndpoints.cs) — spec turnos-de-caja / Apertura And
        // Cierre Authorization cubre a los dos modos por igual: es el cajero el que retira el
        // efectivo contado y cierra, así que exigirle GestionDeCatalogo le sacaría a Vendedor la
        // operación que este modo existe para modelar.
        ("POST", "/api/caja/turnos/{id:int}/cierre-por-retiro"),
        // stage-6-turnos-caja (Slice 3, task 3.2) y E2-S4: captura de pago con líneas por medio — sin GestionDeCatalogo
        // apilado, mismo criterio que las rutas de caja de arriba (spec: pagos / Pago Authorization, un Vendedor tiene que
        // poder registrar un pago). Positivos por rol: PagosApiConLineasTests.
        ("POST", "/api/pagos/"),
        // Edición de un pago del turno abierto desde el POS: mismo criterio que el alta. Su prueba
        // positiva por rol es PagosEdicionEndpointsTests.UnVendedorEditaUnPagoDeSuTurnoAbierto.
        ("PUT", "/api/pagos/{id:int}"),
        // stage-8-compras-transferencias-inventario (Slice 2, task 2.7): las cinco rutas de
        // escritura de compras (crear/editar/confirmar/anular/aplicar-precios) SÍ apilan
        // GestionDeCatalogo (design: API Surface) — no van en este allowlist. Nada nuevo acá.
        // stage-8-compras-transferencias-inventario (Slice 3, task 3.4): POST
        // /api/stock/transferencias y POST /api/stock/conteos SÍ apilan GestionDeCatalogo, mismo
        // criterio que /api/stock/ajustes — tampoco van en este allowlist.
        // stage-7-cuenta-corriente (Slice 2, task 2.7): pago a cuenta (RC) — sin GestionDeCatalogo
        // apilado, mismo criterio que "/api/ventas/" (un Vendedor tiene que poder cobrar una
        // cuenta corriente).
        ("POST", "/api/clientes/{idCliente:int}/cuenta-corriente/pagos"),
        // stage-7-cuenta-corriente (Slice 3, task 3.5): commit de reliquidación — sin
        // GestionDeCatalogo apilado (apila SupervisionDeCuentaCorriente en su lugar, ver
        // CuentaCorrienteEndpoints); este guard solo vigila la ausencia de GestionDeCatalogo, no
        // reemplaza el chequeo de rol real (SuperficieDeAutorizacionTests de PagosACuentaTests/
        // ReliquidacionTests cubre 403 Vendedor).
        ("POST", "/api/clientes/{idCliente:int}/cuenta-corriente/reliquidacion"),
        // stage-7-cuenta-corriente (Slice 4, task 4.4): ajuste manual — mismo criterio que la
        // línea de arriba (apila SupervisionDeCuentaCorriente en vez de GestionDeCatalogo, ver
        // CuentaCorrienteEndpoints); 403 Vendedor cubierto en AjustesDeCuentaCorrienteTests.
        ("POST", "/api/clientes/{idCliente:int}/cuenta-corriente/ajustes"),
        // E7-S3: aplicar y liberar el cobro de un recibo — mismo criterio que el ajuste (OperacionDePos en el grupo y
        // SupervisionDeCuentaCorriente apilado, sin GestionDeCatalogo). El 403 del Vendedor y el 200 del Supervisor están en
        // CobrosEndpointsTests.
        ("POST", "/api/cobros/{idRecibo:int}/aplicaciones"),
        ("DELETE", "/api/cobros/{idRecibo:int}/aplicaciones/{idAplicacion:int}"),
        // stage-15-cc-proveedores-ledger (Slice 5, task 5.2, design decisión 12): ajuste manual
        // de PROVEEDORES — mapeado TOP-LEVEL sobre `app`, mismo criterio de composición que
        // "/api/proveedores/{id}/saldo" (ProveedoresEndpoints.cs); apila
        // SupervisionDeCuentaDeProveedor en vez de GestionDeCatalogo. 403 Vendedor cubierto en
        // AjusteDeCuentaCorrienteDeProveedorTests.
        ("POST", "/api/proveedores/{idProveedor:int}/cuenta-corriente/ajustes"),
        // Cuenta del personal: carga de horas y ajuste. Usan GestionDeCuentaDePersonal (Supervisor y Admin) en
        // vez de GestionDeCatalogo, que dejaría afuera al Supervisor. El 403 del Vendedor y el 201 del
        // Supervisor están en CuentaDePersonalEndpointsTests.AdminYSupervisorEscribenYLeenPeroElVendedorQuedaAfuera.
        ("POST", "/api/personal/{id:int}/horas"),
        ("POST", "/api/personal/{id:int}/ajustes"),
        // Carga semanal de horas: guardar la semana usa GestionDeCuentaDePersonal (Supervisor y Admin), igual que la carga
        // individual. El 403 del Vendedor y el 200 del Supervisor están en
        // CargaSemanalDeHorasTests.LectoraYGestionRespetanLasPoliticasDeCadaRol.
        ("POST", "/api/personal/horas/semana"),
        // Pago de personal: mismo criterio que la carga de horas y el ajuste (Supervisor y Admin); el 403 del
        // Vendedor y el 403 del Supervisor con origen tesorería (la regla va en el servicio, no en la política)
        // están en PagoDePersonalTests.
        ("POST", "/api/personal/{id:int}/pagos"),
        // Pago de personal desde el POS: OperacionDePos sin GestionDeCatalogo (el Vendedor es quien lo usa); la restricción a
        // cajón del turno y sin descuento de cuenta corriente la aplica el servicio (403 prohibido), probada en
        // PagoDePersonalDelPosTests.
        ("POST", "/api/pos/personal/{id:int}/pagos"),
        // stage-17-presupuestos-y-remitos (Slice 2, design decisión 17/proposal decisión 10):
        // /api/presupuestos agrupa SOLO bajo OperacionDePos, nada apilado — a diferencia de
        // /api/ordenes-compra, que SÍ apila GestionDeCatalogo. Un Vendedor tiene que poder
        // quotear/enviar/anular un presupuesto, mismo criterio que "/api/ventas/".
        ("POST", "/api/presupuestos/"),
        ("PUT", "/api/presupuestos/{id:int}"),
        ("POST", "/api/presupuestos/{id:int}/enviar"),
        ("POST", "/api/presupuestos/{id:int}/anular"),
        // stage-17-presupuestos-y-remitos (Slice 5, design decisión 17/proposal decisión 10):
        // /api/remitos agrupa SOLO bajo OperacionDePos, mismo criterio que /api/presupuestos —
        // un Vendedor tiene que poder despachar un remito.
        ("POST", "/api/remitos/"),
        ("PUT", "/api/remitos/{id:int}"),
        ("POST", "/api/remitos/{id:int}/emitir"),
        ("POST", "/api/remitos/{id:int}/anular"),
        // stage-17-presupuestos-y-remitos (Slice 6, design decisión 17/proposal decisión 10): la
        // consolidación — mismo grupo, mismo criterio que las cuatro rutas de arriba.
        ("POST", "/api/remitos/facturacion"),
        // stage-18-etiquetas-y-consulta (Slice 2, design decisión 13/proposal decisión 10):
        // POST /api/etiquetas/datos agrupa SOLO bajo OperacionDePos, nada apilado — read-only
        // POST, mismo criterio exacto que "/api/ofertas/resolver" de arriba.
        ("POST", "/api/etiquetas/datos"),
        // stage-19a-slice5 (task 5.7, spec operacion-de-pos: "Fiscal Emission Stays Under
        // OperacionDePos, Not AdministracionFiscal"): la emisión fiscal en sí — SOLO
        // OperacionDePos, nada apilado, mismo criterio que "/api/ventas/"/"/api/presupuestos/" —
        // la letra/totales/CAE los decide el servidor, el riesgo gateado no es quién aprieta el
        // botón (target 5.24, task 5.24).
        ("POST", "/api/fiscal/comprobantes/"),
        ("POST", "/api/fiscal/comprobantes/{id:int}/reintentar"),
        ("POST", "/api/fiscal/facturaciones/{id:int}/procesar"),
        ("POST", "/api/fiscal/facturaciones/procesar"),
        // Aprovisionamiento y administración de tenants — SoloPlataforma, root-only, jamás
        // admite Vendedor (Politicas.cs).
        ("POST", "/api/plataforma/tenants/"),
        ("PUT", "/api/plataforma/tenants/{id:int}"),
        ("POST", "/api/plataforma/tenants/{id:int}/suspender"),
        ("POST", "/api/plataforma/tenants/{id:int}/reactivar"),
        // stage-20 slice 4 (task 4.9): la baja lógica del tenant, en el MISMO grupo
        // SoloPlataforma que las cuatro de arriba — cero policies nuevas (criterio V5).
        ("DELETE", "/api/plataforma/tenants/{id:int}"),
        // Dominios propios de un tenant: el mismo grupo SoloPlataforma, declarado por el grupo
        // /api/plataforma/tenants/{id:int}/dominios (DominiosEndpoints).
        ("POST", "/api/plataforma/tenants/{id:int}/dominios/"),
        ("POST", "/api/plataforma/tenants/{id:int}/dominios/{idDominio:int}/verificar"),
        ("DELETE", "/api/plataforma/tenants/{id:int}/dominios/{idDominio:int}"),

        // Organización (empresas/puntos de venta) — GestionDeOrganizacion (Root + Admin, sin
        // Vendedor).
        ("PUT", "/api/empresas/{id:int}"),
        // Vitrina de la empresa (landing del comercio): mismo grupo de policy que la edición de la empresa.
        // La prueba positiva por rol es VitrinaAdminTests.SinSesionDa401YSoloElAdminYLaPlataformaPuedenAdministrarLaVitrina,
        // que hace las cuatro operaciones como admin y rebota a Supervisor y Vendedor con 403.
        ("PUT", "/api/empresas/{id:int}/vitrina"),
        ("PUT", "/api/empresas/{id:int}/vitrina/logo"),
        ("DELETE", "/api/empresas/{id:int}/vitrina"),
        ("DELETE", "/api/empresas/{id:int}/vitrina/logo"),
        ("PUT", "/api/puntos-venta/{id:int}"),
        // Alta de un punto de venta sobre una empresa existente: la declara la ruta y no el grupo,
        // igual que el PUT. Ver RutasSinPolicyDeGrupo más abajo.
        ("POST", "/api/puntos-venta/"),
        // stage-20 slice 4 (task 4.9): las dos bajas lógicas, bajo la MISMA
        // GestionDeOrganizacion que sus PUT. La del punto de venta la declara la ruta y no el
        // grupo, por la asimetría deliberada del grupo (leer sigue siendo
        // LecturaDePuntosVenta para el selector del POS) — y por eso NO alcanza con declararla
        // acá: ver RutasSinPolicyDeGrupo más abajo (judgment-day ronda 1, hallazgo C4).
        ("DELETE", "/api/empresas/{id:int}"),
        ("DELETE", "/api/puntos-venta/{id:int}"),
        // stage-desktop-pos (DB CHANGE GATE aprobado): flip de modo — MISMO grupo sin policy y
        // MISMA GestionDeOrganizacion que el PUT/DELETE de arriba; también declarada por ruta, no
        // por grupo, mismo motivo. Ver RutasSinPolicyDeGrupo más abajo.
        ("POST", "/api/puntos-venta/{id:int}/modo"),
        // Sucursales (T4): mover la caja de sucursal y el ABM de sucursales; mismo grupo sin policy, policy por ruta.
        ("POST", "/api/puntos-venta/{id:int}/sucursal"),
        ("POST", "/api/sucursales/"),
        ("PUT", "/api/sucursales/{id:int}"),
        ("DELETE", "/api/sucursales/{id:int}"),
        // Sucursales (T5): fusionar una sucursal en otra; mismo grupo sin policy, policy por ruta.
        ("POST", "/api/sucursales/{id:int}/fusionar"),

        // ABM de usuarios — GestionDeUsuarios (Root + Admin, sin Vendedor).
        ("POST", "/api/usuarios/"),
        ("PUT", "/api/usuarios/{id:int}"),
        ("POST", "/api/usuarios/{id:int}/password"),
        ("POST", "/api/usuarios/{id:int}/desbloquear"),
        ("DELETE", "/api/usuarios/{id:int}"),

        // stage-19a-slice4 (task 4.7/4.8): ABM de certificados fiscales + carga de condición
        // fiscal de empresa / número fiscal de PV — AdministracionFiscal (solo Admin, sin
        // Vendedor, sin Root), superficie administrativa propia igual que GestionDeUsuarios/
        // GestionDeOrganizacion de arriba — nunca GestionDeCatalogo.
        ("POST", "/api/fiscal/certificados/"),
        ("DELETE", "/api/fiscal/certificados/{id:int}"),
        ("PUT", "/api/fiscal/empresas/{id:int}/condicion-fiscal"),
        ("PUT", "/api/fiscal/puntos-venta/{id:int}/numero-fiscal")
    ];

    [Fact]
    public void TodoEndpointNoGetFueraDelAllowlistApilaGestionDeCatalogo()
    {
        var fuente = fixture.Services.GetRequiredService<EndpointDataSource>();

        var faltantes = new List<string>();

        foreach (var endpoint in fuente.Endpoints)
        {
            if (endpoint is not RouteEndpoint ruta)
            {
                continue;
            }

            var metodos = ruta.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods;
            if (metodos is null || metodos.Contains("GET"))
            {
                // Sin restricción de método (MapFallback, MapOpenApi) o GET: fuera del alcance
                // del guard — la superficie de lectura es justamente lo que este slice abrió.
                continue;
            }

            var patron = ruta.RoutePattern.RawText ?? string.Empty;
            var metodo = metodos.Single();

            if (Allowlist.Contains((metodo, patron)))
            {
                continue;
            }

            var apilaGestionDeCatalogo = ruta.Metadata
                .GetOrderedMetadata<IAuthorizeData>()
                .Any(dato => dato.Policy == Politicas.GestionDeCatalogo);

            if (!apilaGestionDeCatalogo)
            {
                faltantes.Add($"{metodo} {patron}");
            }
        }

        Assert.True(
            faltantes.Count == 0,
            $"Endpoint(s) de escritura sin GestionDeCatalogo y fuera del allowlist: {string.Join(", ", faltantes)}");
    }

    /// <summary>
    /// CUARTO guard (judgment-day stage-20 slice 4, ronda 1, juez A — SUGGESTION): estar en el
    /// allowlist de arriba solo dice "este endpoint no necesita apilar GestionDeCatalogo", NO dice
    /// qué policy lleva. Para un endpoint de escritura cuyo grupo SÍ tiene
    /// <c>RequireAuthorization</c> eso alcanza (borrar la policy del grupo rompe a todos sus
    /// hermanos), pero <c>/api/puntos-venta</c> NO tiene policy de grupo —la asimetría deliberada
    /// del selector del POS, ver <c>OrganizacionEndpoints</c>— y ahí cada ruta declara la suya.
    /// Sacarle el <c>.RequireAuthorization(GestionDeOrganizacion)</c> al <c>DELETE</c> lo dejaría
    /// caer al fallback autenticado-only —cualquier Vendedor logueado dando de baja un punto de
    /// venta— con los otros tres walkers verdes: el primero lo saltea por el allowlist y los dos
    /// de GET no lo miran porque no es GET. Este afirma la policy exacta, por ruta.
    ///
    /// Cubre las DOS rutas de escritura de ese grupo (judgment-day ronda 2, hallazgo R2-4): el
    /// <c>PUT</c> tiene el mismo punto ciego que el <c>DELETE</c>, y proteger uno solo dejaba a la
    /// edición del punto de venta al alcance de cualquier Vendedor logueado con la suite verde.
    /// </summary>
    private static readonly (string Metodo, string Ruta, string PolicyExigida)[] RutasSinPolicyDeGrupo =
    [
        ("DELETE", "/api/puntos-venta/{id:int}", Politicas.GestionDeOrganizacion),
        // judgment-day ronda 2 (R2-4, jueces A y B): el PUT del mismo grupo comparte el punto
        // ciego exacto del DELETE — está en el allowlist de arriba, no es GET, y su grupo no tiene
        // policy—, así que sacarle su `.RequireAuthorization` también lo dejaba caer al fallback
        // autenticado-only con los tres walkers verdes. Cubrir uno de los dos y no el otro dejaba
        // media puerta abierta.
        ("PUT", "/api/puntos-venta/{id:int}", Politicas.GestionDeOrganizacion),
        // stage-desktop-pos (DB CHANGE GATE aprobado): mismo punto ciego que el PUT/DELETE de
        // arriba — el flip de modo vive en el mismo grupo sin policy y declara la suya por ruta.
        ("POST", "/api/puntos-venta/{id:int}/modo", Politicas.GestionDeOrganizacion),
        ("POST", "/api/puntos-venta/{id:int}/sucursal", Politicas.GestionDeOrganizacion),
        ("POST", "/api/sucursales/", Politicas.GestionDeOrganizacion),
        ("PUT", "/api/sucursales/{id:int}", Politicas.GestionDeOrganizacion),
        ("DELETE", "/api/sucursales/{id:int}", Politicas.GestionDeOrganizacion),
        ("POST", "/api/sucursales/{id:int}/fusionar", Politicas.GestionDeOrganizacion),
        // Alta de punto de venta: mismo punto ciego, la policy se declara por ruta.
        ("POST", "/api/puntos-venta/", Politicas.GestionDeOrganizacion)
    ];

    [Fact]
    public void CadaRutaSinPolicyDeGrupoApilaSuPolicyExigida()
    {
        var fuente = fixture.Services.GetRequiredService<EndpointDataSource>();

        foreach (var (metodo, ruta, policyExigida) in RutasSinPolicyDeGrupo)
        {
            var endpoint = fuente.Endpoints
                .OfType<RouteEndpoint>()
                .SingleOrDefault(e =>
                    string.Equals(e.RoutePattern.RawText, ruta, StringComparison.Ordinal)
                    && e.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods.Contains(metodo) == true);

            Assert.True(endpoint is not null, $"No existe el endpoint {metodo} {ruta}.");

            Assert.True(
                endpoint!.Metadata.GetMetadata<IAllowAnonymous>() is null,
                $"{metodo} {ruta} lleva AllowAnonymous.");

            var policies = endpoint.Metadata
                .GetOrderedMetadata<IAuthorizeData>()
                .Select(dato => dato.Policy)
                .ToList();

            Assert.True(
                policies.Contains(policyExigida, StringComparer.Ordinal),
                $"{metodo} {ruta} no apila {policyExigida}; apila [{string.Join(", ", policies)}].");
        }
    }

    /// <summary>
    /// QUINTO guard (judgment-day, stage-pos-reserva-de-numeracion, GAP 2): <c>POST
    /// /api/ventas/reservas-numeracion</c> apila DOS policies por AND —
    /// <see cref="Politicas.OperacionDePos"/>, heredada del grupo <c>/api/ventas</c>, Y
    /// <see cref="Politicas.RequiereDispositivo"/>, declarada por esta ruta— y ninguno de los tres
    /// guards de arriba mira la SEGUNDA: el primero la salta por el allowlist (ya no necesita
    /// <see cref="Politicas.GestionDeCatalogo"/>) y los otros dos no la miran porque no es GET.
    /// Sin este walker, sacarle el <c>.RequireAuthorization(Politicas.RequiereDispositivo)</c> a
    /// esa ruta en <c>VentasEndpoints.cs</c> deja la superficie entera en verde — mismo punto
    /// ciego que <see cref="RutasSinPolicyDeGrupo"/>, pero para una policy ADICIONAL sobre un
    /// grupo que sí tiene la suya (por eso es una lista propia, no la misma). El 403 observable
    /// (un actor sin claim de dispositivo sigue recibiendo 403 igual, por la guarda propia del
    /// servicio — ver el doc-comment de
    /// <c>ReservaDeNumeracionEndpointsTests.UnActorWebNoPuedeReservarUnBloque</c>) NO prueba que
    /// esta declaración exista; este walker sí.
    /// </summary>
    private static readonly (string Metodo, string Ruta, string PolicyAdicionalExigida)[] RutasConPolicyAdicionalSobreSuGrupo =
    [
        ("POST", "/api/ventas/reservas-numeracion", Politicas.RequiereDispositivo),
        ("POST", "/api/pos/rendicion-de-cola", Politicas.RequiereDispositivo),
        ("POST", "/api/pos/faltantes", Politicas.RequiereDispositivo),
        ("GET", "/api/pos/faltantes", Politicas.RequiereDispositivo),
        ("POST", "/api/faltantes/repuesto", Politicas.GestionDeFaltantes),
        ("POST", "/api/pos/mercadopago/cobros/", Politicas.RequiereDispositivo),
        ("POST", "/api/pos/mercadopago/cobros/{idCobro:int}/cancelar", Politicas.RequiereDispositivo),
        ("POST", "/api/pos/mercadopago/cobros/{idCobro:int}/apartar", Politicas.RequiereDispositivo)
    ];

    [Fact]
    public void CadaRutaConPolicyAdicionalSobreSuGrupoLaApila()
    {
        var fuente = fixture.Services.GetRequiredService<EndpointDataSource>();

        foreach (var (metodo, ruta, policyAdicional) in RutasConPolicyAdicionalSobreSuGrupo)
        {
            var endpoint = fuente.Endpoints
                .OfType<RouteEndpoint>()
                .SingleOrDefault(e =>
                    string.Equals(e.RoutePattern.RawText, ruta, StringComparison.Ordinal)
                    && e.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods.Contains(metodo) == true);

            Assert.True(endpoint is not null, $"No existe el endpoint {metodo} {ruta}.");

            var policies = endpoint!.Metadata
                .GetOrderedMetadata<IAuthorizeData>()
                .Select(dato => dato.Policy)
                .ToList();

            Assert.True(
                policies.Contains(policyAdicional, StringComparer.Ordinal),
                $"{metodo} {ruta} no apila {policyAdicional}; apila [{string.Join(", ", policies)}].");
        }
    }

    /// <summary>
    /// Conciliación con el reporte de Mercado Pago (E6): subir el archivo y confirmar una fila escriben y son de Admin
    /// (<see cref="Politicas.GestionDeCatalogo"/> apilada sobre la lectura del grupo, así que no necesitan entrar al allowlist); el
    /// listado y el detalle son de Supervisor y Admin (<see cref="Politicas.LecturaDeReportes"/>). Un 403 observable no prueba que
    /// la declaración exista: este walker sí. Los positivos por rol real están en <c>MercadoPagoVentaTests</c>
    /// (<c>ConfirmarYSubirSonSoloDelAdmin</c>, <c>UnReporteConciliaElCobroLigado…</c>).
    /// </summary>
    private static readonly (string Metodo, string Ruta, string[] PoliciesExigidas)[] RutasDeConciliacionDeMercadoPago =
    [
        ("POST", "/api/mercadopago/conciliaciones/", [Politicas.LecturaDeReportes, Politicas.GestionDeCatalogo]),
        ("GET", "/api/mercadopago/conciliaciones/", [Politicas.LecturaDeReportes]),
        ("GET", "/api/mercadopago/conciliaciones/{idConciliacion:int}", [Politicas.LecturaDeReportes]),
        ("POST", "/api/mercadopago/conciliaciones/{idConciliacion:int}/filas/{idFila:int}/confirmar", [Politicas.LecturaDeReportes, Politicas.GestionDeCatalogo]),
        ("GET", "/api/mercadopago/conciliaciones/{idConciliacion:int}/propuestas", [Politicas.LecturaDeReportes]),
        ("POST", "/api/mercadopago/conciliaciones/{idConciliacion:int}/propuestas/{idPropuesta:int}/aplicar", [Politicas.LecturaDeReportes, Politicas.GestionDeCatalogo]),
        ("POST", "/api/mercadopago/conciliaciones/{idConciliacion:int}/propuestas/{idPropuesta:int}/descartar", [Politicas.LecturaDeReportes, Politicas.GestionDeCatalogo]),
        ("POST", "/api/mercadopago/conciliaciones/{idConciliacion:int}/propuestas/{idPropuesta:int}/reabrir", [Politicas.LecturaDeReportes, Politicas.GestionDeCatalogo])
    ];

    [Fact]
    public void LasRutasDeConciliacionDeMercadoPagoApilanLaPolicyDeSuRol()
    {
        var fuente = fixture.Services.GetRequiredService<EndpointDataSource>();

        foreach (var (metodo, ruta, exigidas) in RutasDeConciliacionDeMercadoPago)
        {
            var endpoint = fuente.Endpoints
                .OfType<RouteEndpoint>()
                .SingleOrDefault(e =>
                    string.Equals(e.RoutePattern.RawText, ruta, StringComparison.Ordinal)
                    && e.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods.Contains(metodo) == true);

            Assert.True(endpoint is not null, $"No existe el endpoint {metodo} {ruta}.");

            var policies = endpoint!.Metadata
                .GetOrderedMetadata<IAuthorizeData>()
                .Select(dato => dato.Policy)
                .ToList();

            foreach (var exigida in exigidas)
            {
                Assert.True(
                    policies.Contains(exigida, StringComparer.Ordinal),
                    $"{metodo} {ruta} no apila {exigida}; apila [{string.Join(", ", policies)}].");
            }
        }
    }

    /// <summary>
    /// WARNING real (judgment-day, Judge A): el guard de arriba salta explícitamente todo
    /// endpoint GET (<c>metodos.Contains("GET")</c>) — quedaba ciego a un grupo GET sin
    /// <c>RequireAuthorization</c> (el caso real: <c>/api/catalogos-fiscales</c>, que caía al
    /// fallback autenticado-only). Este segundo guard cubre justo ese punto ciego: camina el
    /// mismo <see cref="EndpointDataSource"/> real y falla-cerrado sobre las superficies de
    /// lectura que este slice re-gateó a <see cref="Politicas.OperacionDePos"/> — cualquier GET
    /// nuevo bajo esos prefijos que no apile una policy al menos tan estricta como
    /// <see cref="Politicas.OperacionDePos"/> (o quede en el fallback autenticado-only, sin
    /// policy nombrada) rompe la build.
    /// </summary>
    private static readonly string[] PrefijosDeLecturaReGateados =
    [
        "/api/articulos",
        "/api/clientes",
        "/api/listas-precio",
        "/api/catalogos/",
        "/api/catalogos-fiscales",
        "/api/parametros",
        "/api/ofertas",
        // GET /api/puntos-venta (listado) — re-gateado a Politicas.LecturaDePuntosVenta para
        // habilitar el selector de PV del POS (Vendedor/Supervisor) sin sacarle el acceso a
        // Root/Admin (PuntosVenta.tsx). GET /{id:int} sigue bajo GestionDeOrganizacion, ya
        // cubierto por el allowlist de policies de abajo.
        "/api/puntos-venta",
        // stage-5-pos-ventas (Slice 5, task 5.4): GET /api/stock — balance del badge del POS,
        // spec: stock / Stock Read Access Under OperacionDePos.
        "/api/stock",
        // stage-6-turnos-caja (Slice 2, task 2.10): GET /api/caja/turnos/abierto,
        // GET /api/caja/turnos/{id} y GET /api/caja/turnos (historial) — mismo criterio que
        // "/api/stock", las tres rutas de lectura de CajaEndpoints quedan bajo OperacionDePos.
        "/api/caja/turnos",
        // stage-6-turnos-caja (Slice 3, task 3.5) y E2-S4: GET /api/pagos (historial con líneas) — mismo criterio
        // que "/api/caja/turnos".
        "/api/pagos",
        // stage-8-compras-transferencias-inventario (Slice 2, task 2.7): GET /api/compras
        // (listado) y GET /api/compras/{id} (detalle) — mismo criterio que "/api/pagos".
        "/api/compras",
        // stage-8-compras-transferencias-inventario (Slice 4, task 4.4): GET
        // /api/proveedores/{id}/saldo — mapeada TOP-LEVEL bajo OperacionDePos (el AND-composition
        // trap, ver ProveedoresEndpoints.cs). El prefijo también alcanza GET /api/proveedores
        // (listado) y GET /api/proveedores/{id} (detalle), que siguen bajo GestionDeCatalogo —
        // ambas ya cubiertas por PoliticasAlMenosTanEstrictasComoOperacionDePos de abajo.
        "/api/proveedores",
        // judgment-day Slice 5, ronda 2, juez A — WARNING: omisión preexistente del Slice 2 que
        // este hallazgo destapó. stage-17-presupuestos-y-remitos (Slice 2, task 2.x): GET
        // /api/presupuestos (listado) y GET /api/presupuestos/{id}/{para-venta} — el grupo agrupa
        // SOLO bajo OperacionDePos (mismo criterio que "/api/stock"/"/api/pagos"), pero nunca se
        // había agregado a este segundo guard.
        "/api/presupuestos",
        // stage-17-presupuestos-y-remitos (Slice 5, design decisión 17/proposal decisión 10): GET
        // /api/remitos (listado) y GET /api/remitos/{id} — mismo criterio que "/api/presupuestos".
        "/api/remitos"
    ];

    // Policies que, de aparecer en vez de OperacionDePos, siguen siendo un gate válido —
    // ninguna relaja la superficie que este guard vigila a "autenticado sin rol". La única
    // excepción documentada es LecturaDePuntosVenta, que sí agrega Root frente a OperacionDePos
    // pero sigue exigiendo un rol conocido (nunca cae al fallback autenticado-only).
    private static readonly HashSet<string> PoliticasAlMenosTanEstrictasComoOperacionDePos =
    [
        Politicas.OperacionDePos,
        Politicas.GestionDeCatalogo,
        Politicas.GestionDeUsuarios,
        Politicas.GestionDeOrganizacion,
        Politicas.SoloPlataforma,
        Politicas.LecturaDePuntosVenta
    ];

    [Fact]
    public void TodoEndpointGetBajoLasSuperficiesReGateadasApilaOperacionDePos()
    {
        var fuente = fixture.Services.GetRequiredService<EndpointDataSource>();

        var faltantes = new List<string>();

        foreach (var endpoint in fuente.Endpoints)
        {
            if (endpoint is not RouteEndpoint ruta)
            {
                continue;
            }

            var metodos = ruta.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods;
            if (metodos is null || !metodos.Contains("GET"))
            {
                continue;
            }

            var patron = ruta.RoutePattern.RawText ?? string.Empty;
            if (!PrefijosDeLecturaReGateados.Any(prefijo => patron.StartsWith(prefijo, StringComparison.Ordinal)))
            {
                continue;
            }

            var tienePoliticaValida = ruta.Metadata
                .GetOrderedMetadata<IAuthorizeData>()
                .Any(dato => dato.Policy is not null && PoliticasAlMenosTanEstrictasComoOperacionDePos.Contains(dato.Policy));

            if (!tienePoliticaValida)
            {
                faltantes.Add($"GET {patron}");
            }
        }

        Assert.True(
            faltantes.Count == 0,
            $"Endpoint(s) GET sin OperacionDePos (o una policy más estricta) bajo las superficies re-gateadas: {string.Join(", ", faltantes)}");
    }

    /// <summary>
    /// TERCER guard (judgment-day 19a-slice-4, ronda 1, juez B — 3ra ocurrencia de la clase
    /// GET-authz omitido, después de <c>/api/catalogos-fiscales</c> (Slice 1) y
    /// <c>/api/presupuestos</c> (WARNING preexistente, señalado en judgment-day Slice 5 ronda 2
    /// juez A): los dos guards de arriba solo saben pedir "algo al menos tan estricto como
    /// OperacionDePos" — un Vendedor/Supervisor colándose vía OperacionDePos en un GET bajo
    /// <c>/api/fiscal</c> sería una regresión real de superficie (material de clave privada
    /// cifrado, identidad legal del emisor) que NINGUNO de los dos detecta. Este walker registra
    /// prefijos cuya policy exigida es MÁS estricta que <see cref="Politicas.OperacionDePos"/> y
    /// falla-cerrado si algún GET bajo ellos no apila esa policy exacta O lleva
    /// <see cref="IAllowAnonymous"/> — sin este segundo chequeo, un <c>.AllowAnonymous()</c>
    /// agregado sobre un endpoint que YA heredaba la policy del grupo pasaría desapercibido: la
    /// metadata de <see cref="IAuthorizeData"/> del grupo sigue presente, es el middleware de
    /// autorización el que la ignora en runtime al ver <see cref="IAllowAnonymous"/>.
    /// </summary>
    private static readonly (string Prefijo, string PolicyExigida)[] PrefijosDeLecturaMasEstrictosQueOperacionDePos =
    [
        // stage-19a-slice4 (target 63, judgment-day ronda 1 juez B): GET /api/fiscal/certificados
        // — solo Admin, mismo criterio que POST/PUT/DELETE del mismo grupo (FiscalEndpoints.cs).
        // Registrado a nivel de prefijo de GRUPO ("/api/fiscal"), no de ruta puntual, para que un
        // GET nuevo bajo /api/fiscal/empresas/... o /api/fiscal/puntos-venta/... (sin GET hoy)
        // caiga bajo este guard sin edición.
        ("/api/fiscal", Politicas.AdministracionFiscal),
        // Familias de artículos (doc 10 §3): todo el grupo es de admin, también las lecturas, porque el detalle trae los
        // costos de la referencia de la familia. Registrado por prefijo de GRUPO para que un GET nuevo caiga bajo este
        // guard sin edición. Las rutas de escritura no necesitan entrada en el allowlist de arriba: apilan
        // GestionDeCatalogo desde el grupo, y el guard de las rutas que no son GET lo comprueba.
        ("/api/familias", Politicas.GestionDeCatalogo),
        // Todo lo que cuelga de /api/plataforma es de root, también las lecturas (listar tenants y
        // sus dominios). Por prefijo de grupo, para que un GET nuevo caiga bajo el guard sin edición.
        ("/api/plataforma", Politicas.SoloPlataforma),
        // Historial de gestión de pagos: solo Admin también en las lecturas (mueve dinero de la tesorería sin turno).
        ("/api/pagos/administracion", Politicas.GestionDeCatalogo),
        // Los faltantes agrupados son del back office (Supervisor y Admin); el cajero lee por /api/pos/faltantes.
        ("/api/faltantes", Politicas.GestionDeFaltantes)
    ];

    [Fact]
    public void TodoEndpointGetBajoSuperficiesMasEstrictasQueOperacionDePosApilaSuPolicyExigida()
    {
        var fuente = fixture.Services.GetRequiredService<EndpointDataSource>();

        var faltantes = new List<string>();

        foreach (var endpoint in fuente.Endpoints)
        {
            if (endpoint is not RouteEndpoint ruta)
            {
                continue;
            }

            var metodos = ruta.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods;
            if (metodos is null || !metodos.Contains("GET"))
            {
                continue;
            }

            var patron = ruta.RoutePattern.RawText ?? string.Empty;

            foreach (var (prefijo, policyExigida) in PrefijosDeLecturaMasEstrictosQueOperacionDePos)
            {
                // Match por SEGMENTO, no por substring crudo (judgment-day 19a-slice-4 ronda 2
                // juez A, SUGGESTION): "/api/fiscal" no puede capturar un futuro
                // "/api/fiscalizacion" solo porque comparte el prefijo de caracteres — o el patrón
                // es EXACTAMENTE el prefijo, o el prefijo sigue con un separador de ruta.
                var coincideSegmento = patron.Equals(prefijo, StringComparison.Ordinal)
                    || patron.StartsWith(prefijo + "/", StringComparison.Ordinal);

                if (!coincideSegmento)
                {
                    continue;
                }

                var noEsAnonimo = ruta.Metadata.GetMetadata<IAllowAnonymous>() is null;
                var apilaLaPolicyExigida = noEsAnonimo && ruta.Metadata
                    .GetOrderedMetadata<IAuthorizeData>()
                    .Any(dato => dato.Policy == policyExigida);

                if (!apilaLaPolicyExigida)
                {
                    faltantes.Add($"GET {patron} (esperaba {policyExigida})");
                }
            }
        }

        Assert.True(
            faltantes.Count == 0,
            $"Endpoint(s) GET sin su policy exigida bajo una superficie más estricta que OperacionDePos: {string.Join(", ", faltantes)}");
    }
}
