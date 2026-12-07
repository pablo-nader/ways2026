using System.Text.Json.Serialization;
using Ways.Application.Ofertas;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Clientes;

namespace Ways.Application.Pos;

/// <summary>
/// Precio resuelto de un artículo en UNA lista de precios, dentro de
/// <see cref="ArticuloDeInstantanea.PreciosPorLista"/>. Mismo shape que
/// <see cref="ResultadoDeResolucion"/>: el resultado YA RESUELTO de
/// <c>ServicioDeOfertas.ResolverConEscalonesAsync</c> a <c>cantidad = 1</c> contra esa lista y la
/// empresa del punto de venta. El dispositivo nunca vuelve a evaluar ofertas (decisión del dueño).
///
/// <see cref="EscalonesDeFamilia"/> es la grilla para una oferta de familia con cantidad mínima: el
/// dispositivo suma las cantidades del carrito por <see cref="ArticuloDeInstantanea.IdFamilia"/> y
/// elige la celda con la mayor <see cref="EscalonDeFamilia.CantidadDeFamiliaDesde"/> que entra en
/// esa suma y, dentro de ella, el mayor <see cref="EscalonDeFamilia.CantidadDesde"/> que entra en la
/// cantidad de la línea. Es un campo aparte, ausente si ninguna oferta de familia llega al
/// artículo, para que <see cref="Escalones"/> y los campos planos conserven su significado en los
/// POS ya instalados.
///
/// <see cref="Escalones"/> es la curva de precio por cantidad: un escalón por cada
/// <c>cantidadMinima &gt; 1</c> que cambia el resultado, ascendente por
/// <see cref="EscalonDeCantidad.CantidadDesde"/>; el dispositivo solo elige el último escalón cuyo
/// umbral entra en la cantidad del carrito. Sin escalones viaja <c>null</c> y el
/// <see cref="JsonIgnoreAttribute"/> deja la clave ausente: la mayoría de los artículos no tiene
/// oferta por volumen y repetir <c>"escalones":null</c> por artículo y por lista solo engorda el
/// payload. Que llegue <c>null</c> y no <c>[]</c> lo garantiza
/// <see cref="ArmadorDeInstantanea.ArmarArticulos"/>.
///
/// <see cref="AplicadasCompletas"/> (y la misma clave en cada escalón y celda) existe por las ofertas "solo múltiplos":
/// los campos de siempre llevan solo las ofertas comunes y esta lista, la resolución entera en el orden del servidor
/// (<see cref="PrecioParaInstantanea"/>). Falta cuando ninguna oferta aplicada es "solo múltiplos".
/// </summary>
public sealed record PrecioDeListaDeInstantanea(
    int IdListaPrecio,
    decimal PrecioOriginal,
    decimal PrecioFinal,
    decimal DescuentoUnitario,
    IReadOnlyList<OfertaAplicadaDto> Aplicadas,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyList<EscalonDeCantidad>? Escalones = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyList<EscalonDeFamilia>? EscalonesDeFamilia = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyList<OfertaAplicadaDto>? AplicadasCompletas = null);

/// <summary>
/// Un artículo dentro de <see cref="InstantaneaDePos"/>: identidad, códigos, IVA y su precio en
/// cada lista resuelta (<see cref="PreciosPorLista"/>, ascendente por lista). Un artículo sin
/// precio vigente en una lista no tiene entrada para esa lista; sin precio en ninguna, el artículo
/// no viaja (online ya rechazaría <c>articulo_sin_precio_vigente</c>), salvo el artículo por importe (<see cref="UnidadVenta.Importe"/>): viaja siempre con
/// <see cref="PreciosPorLista"/> vacío, porque se vende por el monto que tipea el cajero y no por una lista. <see cref="UnidadVenta"/>
/// le dice al carrito offline si la línea admite fracciones; es parte del contenido de la
/// etiqueta de <see cref="InstantaneaDePos"/>, así que un dispositivo con una instantánea anterior
/// recibe el cambio como contenido nuevo. <see cref="IdFamilia"/> le permite al carrito sumar las
/// cantidades de una familia; ausente si el artículo no tiene. <c>IdArea</c>,
/// <c>EsProducto</c> y <c>ControlaLote</c> quedan afuera: el servidor los resuelve del artículo
/// fresco al sincronizar (<c>ServicioDeVentas.MaterializarItems</c>), nunca del request.
/// <see cref="TeclaAtajo"/> es la tecla de función del artículo por importe; ausente si no tiene.
/// <see cref="PrecioMinimo"/> es el piso de venta por unidad que el servidor calculó con el costo del artículo y el margen
/// resuelto para este punto de venta (<c>ReglaDePisoDeCosto</c>), con dos decimales; ausente si el artículo no tiene costo.
/// Es lo único que viaja del costo: nunca el costo ni el margen, y el dispositivo no lo muestra, solo lo usa para no
/// cobrar una línea por debajo.
/// </summary>
public sealed record ArticuloDeInstantanea(
    int IdArticulo,
    string CodigoInterno,
    string Nombre,
    IReadOnlyList<string> CodigosBarra,
    int IdAlicuotaIva,
    decimal PorcentajeIva,
    bool AcumulaEnVenta,
    UnidadVenta UnidadVenta,
    IReadOnlyList<PrecioDeListaDeInstantanea> PreciosPorLista,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    int? IdFamilia = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    TeclaAtajo? TeclaAtajo = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    decimal? PrecioMinimo = null);

/// <summary>
/// Un cliente visible para el punto de venta: activo y compartido o de la empresa del punto de
/// venta, más el Consumidor Final siempre. <see cref="IdListaPrecio"/> es <c>null</c> cuando la
/// lista del cliente está dada de baja: una FK a una fila dada de baja se trata igual que una FK
/// nula. <see cref="Saldo"/> es el caché de cuenta corriente al momento de la instantánea.
/// </summary>
public sealed record ClienteDeInstantanea(
    int IdCliente,
    int Numero,
    string Nombre,
    string? Apellido,
    string? RazonSocial,
    TipoDocumento? TipoDocumento,
    string? NumeroDocumento,
    int IdCondicionFiscal,
    int? IdEmpresa,
    int? IdListaPrecio,
    bool EsConsumidorFinal,
    decimal Saldo,
    decimal LimiteCredito,
    bool CreditoIlimitado,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Domicilio = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Telefono = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Celular = null);

/// <summary>
/// Un componente de un combo de la instantánea: exactamente uno entre <see cref="IdArticulo"/> e
/// <see cref="IdFamilia"/> viaja (el otro queda ausente), con su <see cref="Cantidad"/> (entero, mayor a cero). El
/// componente familia se empareja con <see cref="ArticuloDeInstantanea.IdFamilia"/>.
/// </summary>
public sealed record ComponenteDeComboDeInstantanea(
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    int? IdArticulo,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    int? IdFamilia,
    decimal Cantidad);

/// <summary>
/// Un combo vigente que el dispositivo puede completar sin red: <see cref="Codigo"/> es el número que se tipea tras la
/// <c>C</c>, <see cref="Precio"/> el del conjunto completo y <see cref="Componentes"/> el conjunto entero, con los
/// artículos primero (por id) y las familias después (por id). Un combo con algún componente que la instantánea no
/// puede vender (artículo inactivo, sin precio, cuya unidad de venta no admite la cantidad del componente o dado de baja;
/// familia sin ningún artículo vendible) no viaja: ver <see cref="ArmadorDeInstantanea.ArmarCombos"/>.
/// </summary>
public sealed record ComboDeInstantanea(
    int IdCombo,
    int Codigo,
    string Nombre,
    decimal Precio,
    IReadOnlyList<ComponenteDeComboDeInstantanea> Componentes);

/// <summary>
/// Respuesta de <c>GET /api/pos/instantanea?version=2</c>: todo lo que el checkout de un punto de
/// venta de escritorio necesita para cotizar y vender SIN red, para SU PROPIO punto de venta
/// (<c>PoliticaDeModoDePuntoVenta</c>, reusada tal cual). Completa y sin paginar: cada precio quedó
/// resuelto contra el mismo <see cref="Momento"/>, nunca contra instantes distintos de páginas
/// sucesivas. <see cref="Momento"/> queda fuera de la etiqueta de contenido
/// (<see cref="EtiquetaDeInstantanea"/>), así que dos pedidos con el mismo contenido comparten ETag
/// y el segundo puede responder <c>304</c>.
///
/// <see cref="Combos"/> son los combos activos del punto de venta (de su empresa o de todo el tenant) que el
/// dispositivo puede completar con los artículos de esta misma instantánea, ascendentes por id de combo. Ausente (no
/// <c>[]</c>) si no hay ninguno: así una instantánea sin combos es byte por byte la de antes y su etiqueta de contenido
/// no cambia al desplegar la funcionalidad.
///
/// <see cref="Listas"/> son las listas de precios que la instantánea resuelve (las de <see cref="ClienteDeInstantanea.IdListaPrecio"/>
/// y las activas), ascendentes por id, con lo que una línea por importe necesita para cotizarse sin red: si es derivada, su
/// porcentaje. Ausente (no <c>[]</c>) en el formato original, que no lo lleva; una instantánea guardada antes de este campo
/// tampoco lo trae y el dispositivo cotiza online esas líneas.
///
/// <see cref="ImporteEnvio"/> es el parámetro <c>importe_envio</c> resuelto para el punto de venta (punto de venta &gt; empresa
/// &gt; default) y <see cref="EnvioPorDefecto"/> el flag <c>envio_por_defecto</c> del punto de venta: lo que el dispositivo
/// necesita para vender con envío sin red (el importe que cobra viaja luego en <c>SolicitudDeVenta.ImporteEnvio</c>). Ausentes
/// en una instantánea guardada antes de este campo: sin importe local el dispositivo no vende con envío sin red.
/// </summary>
public sealed record InstantaneaDePos(
    DateTimeOffset Momento,
    int IdPuntoVenta,
    IReadOnlyList<ArticuloDeInstantanea> Articulos,
    IReadOnlyList<ClienteDeInstantanea> Clientes,
    IReadOnlyList<MedioPagoDeInstantanea> MediosDePago,
    decimal ToleranciaPago,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyList<ComboDeInstantanea>? Combos = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyList<ListaDeInstantanea>? Listas = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    decimal? ImporteEnvio = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    bool? EnvioPorDefecto = null);

/// <summary>Una lista de precios de <see cref="InstantaneaDePos.Listas"/>: <see cref="Porcentaje"/> es el de una lista
/// <c>Derivada</c> (negativo descuenta, positivo recarga) y <c>null</c> en una <c>Fija</c>.</summary>
public sealed record ListaDeInstantanea(int IdListaPrecio, ModoLista Modo, decimal? Porcentaje);

/// <summary>
/// Artículo del formato original de la instantánea (pedido sin <c>?version=2</c>): precio plano
/// de la lista del Consumidor Final. Lo siguen pidiendo los POS de escritorio ya instalados, que
/// traen la página bundleada y no se actualizan solos — un artículo sin estos campos les haría
/// cobrar importes indefinidos. Ver <see cref="ArmadorDeInstantanea.ProyectarLegada"/>.
/// </summary>
public sealed record ArticuloDeInstantaneaLegada(
    int IdArticulo,
    string CodigoInterno,
    string Nombre,
    IReadOnlyList<string> CodigosBarra,
    decimal PrecioOriginal,
    decimal PrecioFinal,
    decimal DescuentoUnitario,
    IReadOnlyList<OfertaAplicadaDto> Aplicadas,
    int IdAlicuotaIva,
    decimal PorcentajeIva,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyList<EscalonDeCantidad>? Escalones = null);

/// <summary>Formato original de <c>GET /api/pos/instantanea</c> (sin <c>?version=2</c>), byte por
/// byte el que leen los POS de escritorio ya instalados.</summary>
public sealed record InstantaneaLegadaDePos(
    DateTimeOffset Momento,
    int IdPuntoVenta,
    IReadOnlyList<ArticuloDeInstantaneaLegada> Articulos,
    IReadOnlyList<MedioPagoDeInstantanea> MediosDePago,
    decimal ToleranciaPago);

/// <summary>
/// Cuerpo de <c>POST /api/pos/rendicion-de-cola</c> — el dispositivo declara el estado de su cola
/// local para que el cierre de turno pueda verificarlo (ver
/// <see cref="Ways.Domain.Ventas.ReglaDeRendicionDeCola"/>). Sin <c>idPuntoVenta</c> ni
/// <c>idDispositivo</c> a propósito, mismo criterio que <see cref="InstantaneaDePos"/>: los dos
/// salen de <c>IContextoDeUsuario.IdDispositivo</c>, nunca del request.
///
/// <see cref="EntregadoHasta"/> es el número más alto que el dispositivo ya le imprimió a un
/// cliente (<c>proximo - 1</c> de su puntero local); <c>desde - 1</c> del bloque vivo ⇒ todavía no
/// repartió ninguno. <see cref="Pendientes"/> es cuántas de esas ventas no llegaron al servidor
/// (outbox + rechazadas) — existe para que el rechazo del cierre pueda decir CUÁNTAS faltan.
/// </summary>
public sealed record SolicitudDeRendicionDeCola(string CodigoTipoComprobante, long EntregadoHasta, int Pendientes);

/// <summary>Recorte de <c>MedioPagoListado</c> (catálogo genérico) a lo que el checkout offline
/// necesita para armar <c>PagoDeVenta</c> y decidir vuelto/referencia sin ida y vuelta — mismo
/// criterio que <c>ComprobanteListado</c> vs. el detalle completo: nunca <c>IdEmpresa</c>/
/// <c>Orden</c>/<c>RecargoPorcentaje</c>, que el checkout no lee. <c>PorcentajeFacturacion</c> sí viaja, para que
/// la copia local del dispositivo lo conserve; hoy ningún consumidor lo lee. <c>Proveedor</c> dice quién cobra por el medio
/// (<c>mercadopago_qr</c>) o <c>null</c>: el POS abre el cobro con QR en vez de pedir una referencia a mano.</summary>
public sealed record MedioPagoDeInstantanea(
    int IdMedioPago,
    string Nombre,
    ComportamientoMedioPago Comportamiento,
    bool AdmiteVuelto,
    bool RequiereReferencia,
    decimal PorcentajeFacturacion,
    string? Proveedor = null);
