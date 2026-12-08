using System.Text.Json.Serialization;
using Ways.Application.Compras;
using Ways.Domain.Compras;
using Ways.Domain.Pagos;

namespace Ways.Application.Pagos;

/// <summary>Proyección de <see cref="Pago"/> ya persistido — resultado interno de las altas y
/// ediciones del servicio.</summary>
public sealed record PagoRegistrado(
    int Id,
    int? IdTurnoCaja,
    int? IdPuntoVenta,
    DateTimeOffset Fecha,
    CategoriaPago Categoria,
    int? IdProveedor,
    int? IdArea,
    string Concepto,
    string? Detalle,
    int IdMedioPago,
    string? NumeroFactura,
    decimal Importe,
    int IdEmpleado,
    int? IdComprobanteCompra,
    OrigenFondosPago OrigenFondos,
    [property: JsonIgnore] bool Repetido = false);

/// <summary>Fila de <c>GET /api/pagos</c> (historial paginado) — mismo criterio de shape
/// reducido que <c>Ways.Application.Caja.TurnoListado</c>. <c>IdPuntoVenta</c> nullable: un pago
/// puede no llevar punto de venta puntual (histórico pre-empresa). <see cref="OrigenFondos"/>
/// también aparece acá (y en <c>LectorDeLineasDelTurno.LeerPagosAsync</c>, mismo DTO): esta fila
/// es informativa (Z-report/historial), nunca un total de arqueo — el origen viaja para que la UI
/// pueda etiquetar "Caja general" sin filtrar nada.
///
/// <see cref="IdTurnoCaja"/>/<see cref="TurnoAbierto"/> le dicen a la UI si el POS todavía puede
/// editar el pago (<c>PUT /api/pagos/{id}</c> exige el turno abierto); los campos editables
/// (<see cref="IdProveedor"/>…<see cref="NumeroFactura"/>) permiten precargar ese formulario desde
/// el detalle del turno sin una segunda lectura. <see cref="IdComprobanteCompra"/> le dice al POS
/// que el pago está ligado a una compra (categoría y proveedor quedan bloqueados en la edición).
/// <see cref="IdMovimientoPersonal"/> no nulo le dice que el pago nació de un pago de personal: no se edita,
/// no se da de baja ni se liga a una compra por separado (409 <c>gasto_de_pago_de_personal</c>).
/// <see cref="Lineas"/> trae el reparto por medio; <see cref="IdMedioPago"/> es el de la primera línea.</summary>
public sealed record PagoListado(
    int Id,
    int? IdPuntoVenta,
    DateTimeOffset Fecha,
    CategoriaPago Categoria,
    int IdMedioPago,
    decimal Importe,
    OrigenFondosPago OrigenFondos,
    int? IdTurnoCaja,
    bool TurnoAbierto,
    int? IdProveedor,
    int? IdArea,
    string Concepto,
    string? Detalle,
    string? NumeroFactura,
    int? IdComprobanteCompra,
    int? IdMovimientoPersonal,
    IReadOnlyList<LineaDePagoListada> Lineas);

/// <summary>Línea por medio de un pago en un listado. <see cref="PagoListado.IdMedioPago"/> sigue exponiendo solo el medio
/// de la primera línea (el del ítem vivo de menor id) para los clientes que aún no leen las líneas.
/// <see cref="NombreMedioPago"/> sale en <c>null</c> si el medio se dio de baja.</summary>
public sealed record LineaDePagoListada(int IdItem, int IdMedioPago, string? NombreMedioPago, decimal Importe, string? Referencia);

/// <summary>Página de resultados de <c>GET /api/pagos</c> — mismo shape que
/// <c>Ways.Application.Caja.PaginaDeTurnos</c>.</summary>
public sealed record PaginaDePagos(IReadOnlyList<PagoListado> Items, int Total, int Pagina, int Tamanio);

// ---- Pagos de administración (stage-gastos-admin-retroactivos, PR3) -----------------------
//
// Owner's use case 2: el admin registra, en cualquier momento (incluida una fecha RETROACTIVA),
// un pago que nunca pasó por un turno — pagado directo de la tesorería (caja general) de la
// empresa. Contrato propio, no una extensión del alta del POS: la forma es distinta a
// propósito (IdEmpresa + Fecha de negocio en vez de IdPuntoVenta obligatorio resolviendo turno)
// — mezclar los dos en un solo record con campos condicionales sería más confuso que dos
// contratos chicos, mismo criterio que separar SolicitudDeCompra de SolicitudDeAjuste.

/// <summary>Fila de <c>GET /api/pagos/administracion</c> — proyección más rica que
/// <see cref="PagoListado"/> (pensada para el historial operativo del turno, esta es la
/// pantalla de gestión completa): nombres resueltos de proveedor/área/medio de pago vía LEFT
/// JOIN (dangling-fk-read-models — un catálogo dado de baja lógica nunca puede tirar la fila ni
/// romper el listado, el nombre simplemente sale <c>null</c>) y el número de compra ligada para
/// trazabilidad. <see cref="TurnoAbierto"/>: <c>true</c> solo si el pago tiene turno y ese turno
/// sigue abierto (la edición de un pago de caja de un turno cerrado recalcula su arqueo).
/// <see cref="IdMovimientoPersonal"/> no nulo: el pago nació de un pago de personal y su edición, su baja y su
/// vinculación a una compra responden 409 <c>gasto_de_pago_de_personal</c>.
/// <see cref="Lineas"/> trae el reparto por medio; <see cref="IdMedioPago"/> es el de la primera línea.
/// <see cref="Disponible"/> es lo que la pantalla rotula «Sin aplicar». <see cref="IdPersonal"/>/<see cref="NombrePersonal"/>: el
/// empleado de un pago nacido de personal. <see cref="CantidadDeCompras"/> cuenta las compras distintas con una aplicación viva;
/// <see cref="NumeroDeCompraAplicada"/> es el número externo de esa compra solo cuando es una única y lo tiene.
/// <see cref="Conciliado"/>: la marca vigente de la empresa cubre la fecha con la que el pago cuenta para el libro, la misma
/// regla que decide la edición, la baja y la desaplicación.</summary>
public sealed record PagoDeAdministracionListado(
    int Id,
    DateTimeOffset Fecha,
    int IdEmpresa,
    int? IdPuntoVenta,
    int? IdTurnoCaja,
    CategoriaPago Categoria,
    int? IdProveedor,
    string? NombreProveedor,
    int? IdArea,
    string? NombreArea,
    string Concepto,
    string? Detalle,
    int IdMedioPago,
    string? NombreMedioPago,
    string? NumeroFactura,
    decimal Importe,
    OrigenFondosPago OrigenFondos,
    int? IdComprobanteCompra,
    bool TurnoAbierto,
    int? IdMovimientoPersonal,
    IReadOnlyList<LineaDePagoListada> Lineas,
    decimal Aplicado = 0m,
    decimal? Disponible = null,
    IReadOnlyList<AplicacionDePagoListada>? Aplicaciones = null,
    int? IdPersonal = null,
    string? NombrePersonal = null,
    int CantidadDeCompras = 0,
    string? NumeroDeCompraAplicada = null,
    bool Conciliado = false);

/// <summary>Una aplicación viva de un pago a una compra, tal como la ve el historial de administración. El número es el
/// externo de la compra (<c>null</c> si no lo tiene).</summary>
public sealed record AplicacionDePagoListada(
    int IdAplicacion, int IdComprobanteCompra, string? NumeroCompra, decimal Importe, DateTimeOffset Fecha);

/// <summary>Página de resultados de <c>GET /api/pagos/administracion</c> — mismo shape que
/// <see cref="PaginaDePagos"/>.</summary>
public sealed record PaginaDePagosDeAdministracion(
    IReadOnlyList<PagoDeAdministracionListado> Items, int Total, int Pagina, int Tamanio,
    decimal TotalImporte = 0m, decimal TotalSinAplicar = 0m);

/// <summary>Filtros de <c>GET /api/pagos/administracion</c>. <see cref="Concepto"/> es "contiene", sin distinguir mayúsculas.
/// <see cref="IdPersonal"/> matchea el pago nacido de un movimiento de ese empleado; <see cref="IdMedioPago"/>, el pago con una
/// línea viva de ese medio.</summary>
public sealed record FiltrosDePagosDeAdministracion(
    int? IdEmpresa = null,
    int? IdPuntoVenta = null,
    DateTimeOffset? Desde = null,
    DateTimeOffset? Hasta = null,
    CategoriaPago? Categoria = null,
    OrigenFondosPago? OrigenFondos = null,
    int? IdProveedor = null,
    int? IdPersonal = null,
    int? IdMedioPago = null,
    string? Concepto = null);

/// <summary>Columnas por las que <c>GET /api/pagos/administracion</c> acepta <c>orden</c>.</summary>
public enum ColumnaDeOrdenDePagos
{
    Fecha,
    Destinatario,
    Categoria,
    Concepto,
    Medio,
    Origen,
    PuntoVenta,
    Importe,
    SinAplicar,
}

// ---- Vinculación posterior a una compra (stage-gasto-a-compra, PR4) ------------------------
//
// Owner requirement: cualquier pago (POS o admin) puede ligarse a una compra DESPUÉS de creado,
// no solo al momento del alta (a diferencia de SolicitudDePagoConLineas.IdComprobanteCompra/
// SolicitudDePagoDeAdministracionConLineas.IdComprobanteCompra, que solo aplican en el alta).

/// <summary>Cuerpo de <c>POST /api/pagos/{id}/vincular-compra</c> — un solo campo a propósito,
/// mismo criterio minimalista que <c>SolicitudDeAplicarPrecios</c> para un comando puntual.</summary>
public sealed record SolicitudDeVincularCompra(int IdComprobanteCompra);

// ---- Pago de una compra desde su detalle o su cuenta corriente --------------------------------

/// <summary>Cuerpo de <c>POST /api/compras/{id}/pagos</c>. La empresa, el punto de venta, el
/// proveedor y la categoría salen de la compra, nunca del cliente: un pago es siempre un pago de
/// categoría proveedor, de origen tesorería, imputado a esa compra. <see cref="Fecha"/> es la fecha
/// de negocio (puede ser retroactiva, nunca futura, mismas reglas que
/// <see cref="SolicitudDePagoDeAdministracionConLineas.Fecha"/>). <see cref="Concepto"/> es opcional: sin él
/// queda <c>Pago &lt;tipo&gt; &lt;número&gt;</c>.</summary>
public sealed record SolicitudDePagoDeCompra(DateOnly Fecha, decimal Importe, int IdMedioPago, string? Concepto);

/// <summary>Respuesta de <c>POST /api/compras/{id}/pagos</c>: el pago creado y el estado de pago de
/// la compra después de este pago, leído bajo el mismo lock que lo validó.</summary>
public sealed record ResultadoDePagoDeCompra([property: JsonPropertyName("gasto")] PagoRegistrado Pago, decimal Pagado, decimal SaldoPendiente);

/// <summary>El pago de sueldo recién persistido junto con sus ítems: el desglose del libro de personal lista una
/// línea por ítem.</summary>
public sealed record PagoDeSueldoPersistido(Pago Pago, IReadOnlyList<ItemPago> Items);

/// <summary>Redondeo del importe de <c>POST /api/compras/{id}/pagos</c> (un solo medio): el mismo que aplicaba Postgres al persistir en
/// <c>numeric(14,2)</c> (mitad lejos de cero), para que un importe con más de dos decimales se comporte como antes.</summary>
internal static class ImporteDeUnSoloMedio
{
    public static decimal Redondear(decimal importe) => Math.Round(importe, 2, MidpointRounding.AwayFromZero);
}

// ---- Comandos del servicio con líneas por medio (E2-S3a) ---------------------------------------
// Forma interna del servicio: el importe del pago es la suma de sus líneas. Las solicitudes de /api/pagos se adaptan con
// `AComando`; solo `POST /api/compras/{id}/pagos` conserva la forma `{idMedioPago, importe}` y se adapta a UNA línea con `Desde`.

/// <summary>Alta del POS con líneas por medio. El servidor valida cada medio (existe y no es cuenta corriente).</summary>
public sealed record ComandoDePago(
    int IdPuntoVenta,
    CategoriaPago Categoria,
    int? IdProveedor,
    int? IdArea,
    string Concepto,
    string? Detalle,
    IReadOnlyList<LineaDePago> Lineas,
    string? NumeroFactura,
    int? IdComprobanteCompra = null,
    OrigenFondosPago OrigenFondos = OrigenFondosPago.CajaTurno,
    int? IdOrdenCompra = null);

/// <summary>Alta administrativa con líneas por medio. <see cref="Fecha"/> es la fecha de NEGOCIO elegida por el admin: puede
/// ser retroactiva, nunca futura respecto del "hoy" local de <see cref="IdEmpresa"/>/<see cref="IdPuntoVenta"/>.</summary>
public sealed record ComandoDePagoDeAdministracion(
    DateOnly Fecha,
    int IdEmpresa,
    int? IdPuntoVenta,
    CategoriaPago Categoria,
    int? IdProveedor,
    int? IdArea,
    string Concepto,
    string? Detalle,
    IReadOnlyList<LineaDePago> Lineas,
    string? NumeroFactura,
    int? IdComprobanteCompra = null,
    IReadOnlyList<AplicacionSolicitada>? Aplicaciones = null,
    string? ClaveDeIdempotencia = null);

/// <summary>Edición con líneas por medio: reemplaza el conjunto de líneas del pago.</summary>
public sealed record ComandoDeEdicionDePago(
    CategoriaPago Categoria,
    int? IdProveedor,
    int? IdArea,
    string Concepto,
    string? Detalle,
    IReadOnlyList<LineaDePago> Lineas,
    string? NumeroFactura,
    int? IdPersonal = null,
    OrigenFondosPago? OrigenFondos = null);

/// <summary>Pago de una compra con líneas por medio. Equivale a <see cref="SolicitudDePagoDeCompra"/>.</summary>
public sealed record ComandoDePagoDeCompra(DateOnly Fecha, IReadOnlyList<LineaDePago> Lineas, string? Concepto)
{
    public static ComandoDePagoDeCompra Desde(SolicitudDePagoDeCompra s) =>
        new(s.Fecha, [new LineaDePago(s.IdMedioPago, ImporteDeUnSoloMedio.Redondear(s.Importe), null)], s.Concepto);
}

// ---- Contrato HTTP /api/pagos con líneas por medio (E2-S4) ---------------------------------------
// El importe del pago es la suma de sus líneas, así que ninguna de estas solicitudes lleva `idMedioPago` ni `importe` sueltos.

/// <summary>Cuerpo de <c>POST /api/pagos</c>. Sin <c>idTurnoCaja</c> a propósito: el turno siempre lo resuelve el servidor desde
/// <see cref="IdPuntoVenta"/> (mismo criterio que <c>Ways.Application.Caja.SolicitudDeApertura</c>). Si viene
/// <see cref="IdComprobanteCompra"/>, <see cref="Categoria"/> tiene que ser <see cref="CategoriaPago.Proveedor"/> e
/// <see cref="IdProveedor"/> se deriva de la compra cuando falta y se exige que coincida cuando viene. El importe es la suma de
/// las <see cref="Lineas"/>; cada línea se valida contra el servidor: el medio tiene que existir y no ser de cuenta corriente.</summary>
public sealed record SolicitudDePagoConLineas(
    int IdPuntoVenta,
    CategoriaPago Categoria,
    int? IdProveedor,
    int? IdArea,
    string Concepto,
    string? Detalle,
    string? NumeroFactura,
    IReadOnlyList<LineaDePago> Lineas,
    int? IdComprobanteCompra = null,
    OrigenFondosPago OrigenFondos = OrigenFondosPago.CajaTurno)
{
    public ComandoDePago AComando() => new(
        IdPuntoVenta, Categoria, IdProveedor, IdArea, Concepto, Detalle, Lineas, NumeroFactura,
        IdComprobanteCompra, OrigenFondos);
}

/// <summary>Cuerpo de <c>POST /api/pos/pedidos-del-dia/ordenes/{id}/pago</c>: el pago de la orden desde el POS. La orden viene en la ruta y todo
/// lo demás —proveedor, punto de venta, concepto, origen— lo decide el servidor. <see cref="ClaveDeIdempotencia"/> es obligatoria: un
/// GUID por pago (no por envío) que el cliente repite mientras no conozca el resultado (<c>400 clave_de_idempotencia_invalida</c> si falta,
/// o no es un GUID). El importe es la suma de las <see cref="Lineas"/>: puede diferir del total de la orden.</summary>
public sealed record SolicitudDePagoDeOrdenDelDiaDePos(string? ClaveDeIdempotencia, IReadOnlyList<LineaDePago>? Lineas);

/// <summary>Cuerpo de <c>POST /api/pagos/administracion</c>. <see cref="Fecha"/> es la fecha de NEGOCIO elegida por el admin
/// (puede ser retroactiva, nunca futura); <see cref="IdPuntoVenta"/> es opcional y solo da trazabilidad, nunca resuelve un turno.
/// El importe es la suma de las <see cref="Lineas"/>. <see cref="Aplicaciones"/> (0 a 20 compras con su importe) se aplican en la
/// MISMA transacción que el alta: solo valen con categoría proveedor y un <see cref="IdProveedor"/> explícito (<c>400
/// aplicaciones_requieren_proveedor</c>) y no se combinan con <see cref="IdComprobanteCompra"/> (<c>400
/// aplicaciones_con_compra_ligada</c>, que ya aplica el pago a esa compra); cada una pasa las reglas de
/// <c>POST /api/pagos/{id}/aplicaciones</c>, salvo que lo que excede el saldo de una compra se absorbe como redondeo si
/// entra en la tolerancia (es por pago: lo absorbido en todas las compras juntas no puede superarla), y cualquier fallo deshace también el pago. Lo que no se aplica queda como sin aplicar.
/// <see cref="ClaveDeIdempotencia"/> es opcional: un GUID que el cliente genera por alta (no por envío) y repite mientras no conozca
/// el resultado, aunque cambie el contenido (<c>400
/// clave_de_idempotencia_invalida</c> si viene y no es un GUID, o es el vacío). Sin clave, cada pedido crea un pago.</summary>
public sealed record SolicitudDePagoDeAdministracionConLineas(
    DateOnly Fecha,
    int IdEmpresa,
    int? IdPuntoVenta,
    CategoriaPago Categoria,
    int? IdProveedor,
    int? IdArea,
    string Concepto,
    string? Detalle,
    string? NumeroFactura,
    IReadOnlyList<LineaDePago> Lineas,
    int? IdComprobanteCompra = null,
    IReadOnlyList<AplicacionSolicitada>? Aplicaciones = null,
    string? ClaveDeIdempotencia = null)
{
    public ComandoDePagoDeAdministracion AComando() => new(
        Fecha, IdEmpresa, IdPuntoVenta, Categoria, IdProveedor, IdArea, Concepto, Detalle, Lineas, NumeroFactura,
        IdComprobanteCompra, Aplicaciones, ClaveDeIdempotencia);
}

/// <summary>Cuerpo de <c>PUT /api/pagos/{id}</c> y <c>PUT /api/pagos/administracion/{id}</c>: reemplaza el conjunto de líneas
/// del pago. Edita también un pago con varios medios. <see cref="IdPersonal"/> convierte un pago de sueldos común en un pago
/// de ese empleado en la misma transacción: exige categoría sueldos, el pago no puede ser ya de personal, y el concepto lo
/// genera el servidor, así que <see cref="Concepto"/> tiene que venir vacío (<c>400 concepto_de_pago_de_personal</c>).
/// <see cref="OrigenFondos"/> cambia de dónde salió la plata del pago y solo lo acepta la edición administrativa (en el POS es
/// <c>400 origen_solo_administracion</c>); <c>null</c> conserva el origen actual y un pago sin turno no puede pasar a caja
/// (<c>409 pago_sin_turno</c>).</summary>
public sealed record SolicitudDeEdicionDePagoConLineas(
    CategoriaPago Categoria,
    int? IdProveedor,
    int? IdArea,
    string Concepto,
    string? Detalle,
    string? NumeroFactura,
    IReadOnlyList<LineaDePago> Lineas,
    int? IdPersonal = null,
    OrigenFondosPago? OrigenFondos = null)
{
    public ComandoDeEdicionDePago AComando() => new(
        Categoria, IdProveedor, IdArea, Concepto, Detalle, Lineas, NumeroFactura, IdPersonal, OrigenFondos);
}

/// <summary>Cuerpo de <c>POST /api/pagos/de-compra/{idCompra}</c>. Mismas reglas que <see cref="SolicitudDePagoDeCompra"/>
/// con <see cref="Lineas"/> en lugar de medio e importe, y a diferencia de aquella admite pagar de más (el excedente queda a
/// favor en el pago nuevo) y aplicar pagos ya existentes. Todo campo se usa o se rechaza: <c>fecha</c> se valida siempre (no
/// futura) y es la fecha de negocio del pago nuevo y de las aplicaciones que crea el pedido, <c>concepto</c> es del pago
/// nuevo (sin <c>lineas</c> es <c>400 concepto_sin_pago_nuevo</c>), <c>lineas</c> (0 a 20) son el pago nuevo y
/// <c>aplicaciones</c> (0 a 20) son pagos existentes cuyo disponible se aplica a esta compra; al menos una de las dos
/// listas no puede estar vacía. Con <c>lineas</c>, la compra tiene que seguir con saldo después de aplicar lo existente
/// (<c>409 compra_sin_saldo_pendiente</c>). <c>cerrarEnCero</c> (por defecto <c>false</c>) cierra a mano la diferencia entre el
/// saldo y lo que paga el pedido (aplicaciones + líneas) si no supera la tolerancia de redondeo de la compra: lo que falta se
/// perdona (la compra queda Pagada) y lo que sobra del pago nuevo se absorbe en vez de quedar a favor; pasada la tolerancia es
/// <c>409 redondeo_excede_tolerancia</c> y no se escribe nada. <c>notasDeCredito</c> (0 a 20, cada nota una vez) consume crédito de
/// notas de crédito confirmadas del mismo proveedor (<c>idNotaDeCredito</c> e <c>importe</c>) y baja el saldo de la compra antes
/// que el pago nuevo, igual que un pago existente; cuenta como pedido (con <c>lineas</c> y <c>aplicaciones</c> vacías alcanza).</summary>
public sealed record SolicitudDePagoDeCompraConLineas(
    DateOnly Fecha,
    IReadOnlyList<LineaDePago>? Lineas,
    string? Concepto,
    IReadOnlyList<AplicacionDePagoExistente>? Aplicaciones = null,
    bool CerrarEnCero = false,
    IReadOnlyList<AplicacionDeNotaDeCreditoExistente?>? NotasDeCredito = null)
{
    public ComandoDePagoDeCompraConAplicaciones AComando() =>
        new(Fecha, Lineas, Concepto, Aplicaciones, CerrarEnCero, NotasDeCredito);
}

/// <summary>Pago recién persistido del contrato nuevo: sin el medio ni el nombre de la cabecera, el reparto vive en
/// <see cref="Lineas"/>. <see cref="Aplicaciones"/> y <see cref="Disponible"/> («sin aplicar») solo los completa el alta de
/// administración (<c>POST /api/pagos/administracion</c>): las aplicaciones vivas con las que quedó el pago y lo que le sobra;
/// <c>disponible</c> es <c>null</c> en un pago que no es de proveedor. <see cref="RedondeoAbsorbido"/> es lo que se pidió aplicar
/// de más que el saldo de las compras y entró en la tolerancia: no se aplica sino que se absorbe como redondeo del pago (0 si no hubo
/// exceso). <see cref="Repetido"/> es del mismo alta: <c>true</c> (status 200) cuando la clave de idempotencia ya había creado ese pago y no
/// se escribió nada, con el pago como está ahora; <c>false</c> (201) cuando lo creó este pedido. En el resto de las rutas son <c>null</c>.</summary>
public sealed record PagoConLineas(
    int Id,
    int? IdTurnoCaja,
    int? IdPuntoVenta,
    DateTimeOffset Fecha,
    CategoriaPago Categoria,
    int? IdProveedor,
    int? IdArea,
    string Concepto,
    string? Detalle,
    string? NumeroFactura,
    decimal Importe,
    int IdEmpleado,
    int? IdComprobanteCompra,
    OrigenFondosPago OrigenFondos,
    IReadOnlyList<LineaDePagoListada> Lineas,
    IReadOnlyList<AplicacionDePagoListada>? Aplicaciones = null,
    decimal? Disponible = null,
    decimal? RedondeoAbsorbido = null,
    bool? Repetido = null)
{
    public static PagoConLineas Desde(PagoRegistrado p, IReadOnlyList<LineaDePagoListada> lineas) => new(
        p.Id, p.IdTurnoCaja, p.IdPuntoVenta, p.Fecha, p.Categoria, p.IdProveedor, p.IdArea, p.Concepto, p.Detalle,
        p.NumeroFactura, p.Importe, p.IdEmpleado, p.IdComprobanteCompra, p.OrigenFondos, lineas);
}

/// <summary>Respuesta de <c>POST /api/pagos/de-compra/{idCompra}</c>: el pago bajo la clave <c>pago</c> (la ruta de compras
/// conserva <c>gasto</c>) y el estado de pago de la compra. <c>pago</c> es <c>null</c> cuando el pedido no trajo líneas (solo
/// aplicó pagos existentes); <c>aplicaciones</c> son todas las aplicaciones vivas a la compra después de la operación;
/// <c>disponibleDelPago</c> es lo que del pago nuevo quedó a favor (<c>null</c> sin pago nuevo). <c>redondeo</c> es la diferencia
/// que cerró <c>cerrarEnCero</c> (<c>null</c> si no se pidió o no había diferencia): positiva si faltaba pagar y se perdonó (la
/// compra quedó Pagada), negativa si el pago nuevo pagó de más y el excedente se absorbió (disponible 0).</summary>
public sealed record ResultadoDePagoDeCompraConLineas(
    PagoConLineas? Pago,
    decimal Pagado,
    decimal SaldoPendiente,
    IReadOnlyList<AplicacionALaCompraListada> Aplicaciones,
    decimal? DisponibleDelPago,
    decimal? Redondeo = null,
    IReadOnlyList<AplicacionDeNotaDeCreditoALaCompra>? NotasDeCredito = null);

/// <summary>Una aplicación viva de un pago a la compra, tal como la devuelve el pago de una compra.</summary>
public sealed record AplicacionALaCompraListada(int IdAplicacion, int IdPago, decimal Importe, DateTimeOffset Fecha);

/// <summary>Resultado interno de pagar una compra con aplicaciones: el pago nuevo (si hubo líneas) y el estado de la compra.</summary>
public sealed record ResultadoDePagoDeCompraConAplicaciones(
    PagoRegistrado? Pago,
    decimal Pagado,
    decimal SaldoPendiente,
    IReadOnlyList<AplicacionALaCompraListada> Aplicaciones,
    decimal? DisponibleDelPago,
    decimal? Redondeo = null,
    IReadOnlyList<AplicacionDeNotaDeCreditoALaCompra>? NotasDeCredito = null);

/// <summary>Un pago aplicado a una compra, como lo muestra <c>GET /api/compras/{id}/pagos</c>. <c>idAplicacion</c> + <c>idPago</c>
/// alcanzan para desaplicar (<c>DELETE /api/pagos/{idPago}/aplicaciones/{idAplicacion}</c>). <c>origen</c> es «Tesorería»,
/// «Caja del turno» o «Pago a cuenta» (aplicación hecha después sobre un crédito del proveedor); <c>conciliado</c> es que la
/// tesorería ya está conciliada hasta la fecha con la que el pago cuenta para el libro, y entonces no se desaplica. <c>saldoTrasQuitarlo</c> es el saldo pendiente de la compra una vez desaplicado este pago (la compra
/// pierde también el redondeo que se le perdonó).</summary>
public sealed record PagoAplicadoALaCompra(
    int IdAplicacion,
    int IdPago,
    DateTimeOffset Fecha,
    string Concepto,
    IReadOnlyList<string> Medios,
    string Origen,
    decimal ImporteAplicado,
    bool Conciliado,
    decimal SaldoTrasQuitarlo);

/// <summary>Respuesta de <c>GET /api/compras/{id}/pagos</c>: los pagos aplicados vivos y el estado de pago de la compra
/// (mismo <c>pagado</c> y saldo que el listado: aplicaciones más redondeo perdonado, saldo con piso en 0).</summary>
public sealed record PagosAplicadosALaCompra(
    decimal Total,
    decimal Pagado,
    decimal SaldoPendiente,
    IReadOnlyList<PagoAplicadoALaCompra> Pagos);
