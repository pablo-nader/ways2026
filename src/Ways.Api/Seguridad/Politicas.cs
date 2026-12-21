using Microsoft.AspNetCore.Authorization;
using Ways.Domain.Usuarios;

namespace Ways.Api.Seguridad;

public static class Politicas
{
    /// <summary>Root y admin. Es la puerta del ABM de usuarios.</summary>
    public const string GestionDeUsuarios = "gestion_usuarios";

    /// <summary>Solo admin (RolesBase: "admin administra usuarios, catálogo y
    /// configuración") — la puerta del ABM de catálogos y parámetros de tenant. Root queda
    /// afuera a propósito (doc 09/design.md: "root administra tenants, no opera ninguno"),
    /// mismo criterio que <see cref="SoloPlataforma"/> en espejo.</summary>
    public const string GestionDeCatalogo = "gestion_catalogo";

    /// <summary>Solo root: root administra tenants, no opera ninguno (doc 09) — la puerta del
    /// aprovisionamiento de tenants (ADR-16) y de las acciones plataforma-only sobre
    /// tenants (listar/editar/suspender/reactivar, <c>OrganizacionEndpoints</c>).</summary>
    public const string SoloPlataforma = "solo_plataforma";

    /// <summary>Root o admin — la puerta de lectura/edición de empresas y puntos de venta
    /// (<c>OrganizacionEndpoints</c>): root ve/edita cualquiera, un admin de tenant ve/edita
    /// solo los de su propio tenant (lo garantiza el filtro de EF/RLS +
    /// <c>PoliticaDeRoles.ValidarAlcanceDeTenant</c>, no esta policy). Mismo criterio de
    /// claims que <see cref="GestionDeUsuarios"/>, nombrada aparte porque es un concern
    /// distinto (organización, no cuentas).</summary>
    public const string GestionDeOrganizacion = "gestion_organizacion";

    /// <summary>Vendedor, supervisor o admin — la puerta de la superficie de lectura del POS
    /// (artículos, códigos de barra, clientes, listas de precio, parámetros, catálogos
    /// fiscales/medios de pago, resolución de ofertas) y del checkout/anulación/lectura de
    /// stock (etapa 5). Supervisor se suma por paridad con el legacy (decisión del
    /// orquestador, registrada en el spec). Root queda afuera, mismo criterio que
    /// <see cref="GestionDeCatalogo"/> ("root administra tenants, no opera ninguno" —
    /// design.md decisión 6). ASP.NET Core compone políticas con AND: los endpoints de
    /// escritura apilan <see cref="GestionDeCatalogo"/> sobre esta para no relajar el ABM.</summary>
    public const string OperacionDePos = "operacion_de_pos";

    /// <summary>Cualquier rol autenticado (Root, admin, supervisor o vendedor) — la puerta del
    /// <c>GET /api/puntos-venta</c> (listado). Es la única ruta de <c>OrganizacionEndpoints</c>
    /// que necesitan tanto el ABM administrativo (<see cref="GestionDeOrganizacion"/>, root/admin,
    /// <c>PuntosVenta.tsx</c>) como el selector de PV del POS (<see cref="OperacionDePos"/>,
    /// vendedor/supervisor/admin) — un AND de esas dos policies excluiría a vendedor y supervisor
    /// del admin, o a root del POS, así que en vez de apilarlas se usa esta policy combinada solo
    /// para el listado; el resto de <c>OrganizacionEndpoints</c> (obtener por id, editar) sigue
    /// exclusivamente bajo <see cref="GestionDeOrganizacion"/>.</summary>
    public const string LecturaDePuntosVenta = "lectura_puntos_venta";

    /// <summary>Supervisor o admin — la puerta de la reliquidación a precio del día y el ajuste
    /// manual de cuenta corriente (stage-7-cuenta-corriente, tasks.md Orchestrator Decision 2;
    /// spec: operacion-de-pos / SupervisionDeCuentaCorriente Policy Gates Reliquidación And
    /// Ajuste Manual). Nombrada genéricamente a propósito (no "ReliquidacionDeCuenta") para que
    /// el tightening diferido de cierre (open question de stage 6) pueda apilarse acá sin una
    /// segunda policy. Vendedor queda afuera: es la única desviación deliberada de paridad
    /// legacy de esta etapa (el legacy no tiene ningún gate de rol sobre cuenta corriente).</summary>
    public const string SupervisionDeCuentaCorriente = "supervision_cuenta_corriente";

    /// <summary>Supervisor o admin — la puerta de los reportes de gestión operativos/de volumen
    /// bajo <c>/api/reportes/*</c> (stage-10-agregacion-dashboard; spec reportes-de-gestion:
    /// LecturaDeReportes Policy Gates The Volume/Operational Reports). Vendedor y Root quedan
    /// afuera. <c>/rentabilidad</c> y <c>/comisiones</c> apilan
    /// <see cref="LecturaDeRentabilidad"/> encima de esta — ASP.NET Core compone políticas con
    /// AND, mismo criterio que <see cref="OperacionDePos"/> + <see cref="GestionDeCatalogo"/>.</summary>
    public const string LecturaDeReportes = "lectura_reportes";

    /// <summary>Solo admin — la puerta del margen y las comisiones (stage-10-agregacion-dashboard;
    /// spec rentabilidad-y-comisiones: LecturaDeRentabilidad Policy Admits Admin Only). El costo
    /// es el dato más sensible del sistema; esta etapa no amplía quién lo ve. Se apila sobre
    /// <see cref="LecturaDeReportes"/> en <c>/rentabilidad</c> y <c>/comisiones</c>.</summary>
    public const string LecturaDeRentabilidad = "lectura_rentabilidad";

    /// <summary>Solo admin — la puerta de <c>GET /api/auditoria</c> (y su export sibling)
    /// (stage-14-auditoria-trazabilidad, Slice 5; spec auditoria-de-operaciones: "GET /api/auditoria
    /// Is Filtered, Paginated, And Admin-Only"; design decisión 6). Misma forma exacta que
    /// <see cref="LecturaDeRentabilidad"/>, pero SIN apilar sobre <see cref="LecturaDeReportes"/>
    /// — el log de auditoría no es un reporte de gestión, es la puerta de un dato distinto.
    /// Supervisor, Vendedor y Root quedan afuera.</summary>
    public const string LecturaDeAuditoria = "lectura_auditoria";

    /// <summary>Supervisor o admin — la puerta del ajuste manual de cuenta corriente de
    /// PROVEEDORES (stage-15-cc-proveedores-ledger, Slice 5; proposal decisión 8; design decisión
    /// 12; spec cuenta-corriente-de-proveedores: "Manual Ajuste Requires A Detalle Under A
    /// Dedicated Policy"). Mismo claim set exacto que <see cref="SupervisionDeCuentaCorriente"/>
    /// (el ajuste del lado cliente), pero nombre PROPIO — reusar
    /// <see cref="SupervisionDeCuentaCorriente"/> haría que un futuro tightening reservado para el
    /// cierre de caja (su propio doc-comment) se aplicara sin querer al lado proveedor. Mismo
    /// patrón "mismos claims, nombre propio" que <see cref="LecturaDeAuditoria"/> frente a
    /// <see cref="LecturaDeRentabilidad"/>. Las lecturas (saldo, estado de cuenta) siguen bajo
    /// <see cref="OperacionDePos"/>, sin policy nueva — solo la escritura discrecional del saldo
    /// sube el gate.</summary>
    public const string SupervisionDeCuentaDeProveedor = "supervision_cuenta_proveedor";

    /// <summary>Solo admin — la puerta del ABM de certificados fiscales y de la carga de
    /// condición fiscal de empresa / número fiscal de punto de venta (stage-19a, Slice 4;
    /// design.md fact 7, proposal.md §H). Riesgo genuinamente nuevo: material de clave
    /// privada cifrado más la identidad legal del emisor ante ARCA — mismo criterio de la
    /// etapa 15 que separó <see cref="LecturaDeAuditoria"/> de <see cref="LecturaDeRentabilidad"/>
    /// en vez de reusar <see cref="GestionDeCatalogo"/>. Root queda afuera (root administra
    /// tenants, no opera ninguno); la EMISIÓN fiscal en sí (slice 5) va bajo
    /// <see cref="OperacionDePos"/> — esta policy es solo la puerta de configuración/ABM.</summary>
    public const string AdministracionFiscal = "administracion_fiscal";

    /// <summary>Exige la claim <see cref="ClaimsWays.IdDispositivo"/> (cualquier valor) — la
    /// puerta de <c>POST /api/ventas/reservas-numeracion</c> (stage-pos-reserva-de-numeracion, DB
    /// CHANGE GATE aprobado): solo una sesión abierta por <c>POST /api/auth/login-dispositivo</c>
    /// puede reservar un bloque offline, nunca una sesión web normal (login por mail). Se apila
    /// sobre <see cref="OperacionDePos"/> (ASP.NET Core compone políticas con AND, mismo criterio
    /// que <see cref="GestionDeCatalogo"/> sobre <see cref="OperacionDePos"/> en otros endpoints
    /// de escritura) — sigue haciendo falta un rol de venta (Vendedor/Supervisor/Admin), la claim
    /// de dispositivo es una condición ADICIONAL, no un reemplazo del rol.</summary>
    public const string RequiereDispositivo = "requiere_dispositivo";

    /// <summary>Supervisor o admin — la puerta de los endpoints cuya respuesta se deriva del costo
    /// y no se puede enmascarar campo por campo (la sugerencia de precio es costo × margen). Los
    /// listados que el vendedor sí lee siguen bajo <see cref="OperacionDePos"/> y devuelven el
    /// costo en <c>null</c>. Mismo claim set que <see cref="LecturaDeReportes"/>, con nombre propio
    /// para que un cambio en quién lee reportes no mueva quién ve costos.</summary>
    public const string LecturaDeCostos = "lectura_costos";

    /// <summary>Supervisor o admin — la puerta de lectura del personal (<c>GET /api/personal</c>).
    /// La escritura del ABM sigue en <see cref="GestionDeCatalogo"/>. Mismo claim set que
    /// <see cref="LecturaDeReportes"/>, con nombre propio para que cambiar quién lee reportes no
    /// mueva quién ve al personal.</summary>
    public const string LecturaDePersonal = "lectura_personal";

    /// <summary>Supervisor o admin — la puerta de las escrituras de la cuenta del personal (carga de
    /// horas y ajuste). El ABM del personal sigue en <see cref="GestionDeCatalogo"/> y su lectura, incluido
    /// el estado de cuenta, en <see cref="LecturaDePersonal"/>.</summary>
    public const string GestionDeCuentaDePersonal = "gestion_cuenta_personal";

    /// <summary>Supervisor o admin — la puerta del back office de faltantes (<c>/api/faltantes</c>): verlos agrupados y
    /// marcarlos como repuestos. El cajero los carga y los ve por <c>/api/pos/faltantes</c>.</summary>
    public const string GestionDeFaltantes = "gestion_faltantes";

    /// <summary>Supervisor o admin — la puerta de la bandeja de propuestas del asistente (<c>/api/propuestas-asistente</c>). Cada
    /// tipo de propuesta exige además la política de su ejecutor (hoy <see cref="GestionDeCatalogo"/>, solo admin).</summary>
    public const string GestionDeAsistente = "gestion_asistente";

    public static AuthorizationBuilder AgregarPoliticasWays(this AuthorizationBuilder builder)
    {
        return builder
            .AddPolicy(GestionDeUsuarios, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Root).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(GestionDeCatalogo, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(ClaimsWays.RolId, ((int)RolConocido.Admin).ToString()))
            .AddPolicy(SoloPlataforma, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(ClaimsWays.RolId, ((int)RolConocido.Root).ToString()))
            .AddPolicy(GestionDeOrganizacion, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Root).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(OperacionDePos, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Vendedor).ToString(),
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(LecturaDePuntosVenta, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Root).ToString(),
                            ((int)RolConocido.Admin).ToString(),
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Vendedor).ToString()))
            .AddPolicy(SupervisionDeCuentaCorriente, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(LecturaDeReportes, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(LecturaDeRentabilidad, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(ClaimsWays.RolId, ((int)RolConocido.Admin).ToString()))
            .AddPolicy(LecturaDeAuditoria, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(ClaimsWays.RolId, ((int)RolConocido.Admin).ToString()))
            .AddPolicy(SupervisionDeCuentaDeProveedor, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(AdministracionFiscal, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(ClaimsWays.RolId, ((int)RolConocido.Admin).ToString()))
            .AddPolicy(RequiereDispositivo, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(ClaimsWays.IdDispositivo))
            .AddPolicy(LecturaDePersonal, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(GestionDeCuentaDePersonal, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(GestionDeFaltantes, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(GestionDeAsistente, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Admin).ToString()))
            .AddPolicy(LecturaDeCostos, politica =>
                politica.RequireAuthenticatedUser()
                        .RequireClaim(
                            ClaimsWays.RolId,
                            ((int)RolConocido.Supervisor).ToString(),
                            ((int)RolConocido.Admin).ToString()));
    }
}
