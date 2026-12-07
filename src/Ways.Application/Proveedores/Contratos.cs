namespace Ways.Application.Proveedores;

/// <summary>Un día de pedido y su día de entrega, ISO (1 = lunes … 7 = domingo). La entrega es la próxima ocurrencia de
/// ese día de la semana después del día del pedido; el mismo día significa entrega el mismo día.</summary>
public sealed record DiaDePedido(int DiaPedido, int DiaEntrega);

/// <summary>Pedidos y entregas de un proveedor. Con <see cref="CualquierDia"/> se le pide cualquier día, entrega a
/// <see cref="DemoraDias"/> días (0, 1, 2, 3, 5 o 7) y <see cref="Dias"/> va vacío; sin <see cref="CualquierDia"/>,
/// <see cref="Dias"/> trae al menos un renglón y la demora no se usa. Con <see cref="SeCompraPersonalmente"/> no hay
/// entrega aparte: cada renglón tiene el mismo día de pedido y de entrega y, con cualquier día, la demora es 0. Es a la vez el cuerpo opcional del alta y la
/// edición (<c>pedidos</c>) y lo que devuelve el listado.</summary>
public sealed record PedidosDeProveedor(
    bool CualquierDia, int DemoraDias, IReadOnlyList<DiaDePedido>? Dias, bool SeCompraPersonalmente = false);

/// <summary>Cuerpo de <c>pedidos</c> en el alta y la edición. <see cref="DemoraDias"/> omitida vale
/// <see cref="Ways.Domain.Proveedores.ReglaDePedidos.DemoraPorDefecto"/> (1), no 0; un 0 explícito es entrega el mismo
/// día; con <see cref="SeCompraPersonalmente"/> omitida vale 0. Un renglón nulo de <see cref="Dias"/> se rechaza como
/// <c>dia_invalido</c>; con <see cref="SeCompraPersonalmente"/>, un día de entrega distinto del de pedido o una demora
/// distinta de 0 se rechazan como <c>entrega_en_compra_personal</c>.</summary>
public sealed record PedidosSolicitados(
    bool CualquierDia, int? DemoraDias, IReadOnlyList<DiaDePedido?>? Dias, bool SeCompraPersonalmente = false);

public record ProveedorListado(
    int Id,
    string RazonSocial,
    string? NombreFantasia,
    string? Cuit,
    int IdCondicionFiscal,
    string? Domicilio,
    string? Telefono,
    string? Email,
    string? Vendedor,
    string? CelularVendedor,
    string? Supervisor,
    string? CelularSupervisor,
    decimal? Margen,
    string? Observaciones,
    bool Activo,
    int? IdEmpresa,
    bool PercibeIibb,
    bool PercibeIva,
    bool PreciosIncluyenIva,
    decimal Saldo,
    PedidosDeProveedor Pedidos);

/// <summary>Fila de <c>GET /api/proveedores</c>: el proveedor más <see cref="EnUso"/>, que es <c>true</c> cuando alguna
/// fila lo referencia según el guard de la baja, así que su <c>DELETE</c> respondería <c>proveedor_en_uso</c>.</summary>
public sealed record ProveedorDeGrilla : ProveedorListado
{
    public ProveedorDeGrilla(ProveedorListado proveedor, bool enUso)
        : base(proveedor) => EnUso = enUso;

    public bool EnUso { get; init; }
}

/// <summary>Página de <c>GET /api/proveedores</c>. Los totales cubren todas las filas filtradas, no solo la
/// página: <see cref="TotalDebo"/> suma los saldos positivos y <see cref="TotalAFavor"/> la magnitud de los
/// negativos (siempre &gt;= 0).</summary>
public sealed record PaginaDeProveedores(
    IReadOnlyList<ProveedorDeGrilla> Items, int Total, int Pagina, int Tamanio, decimal TotalDebo, decimal TotalAFavor);

/// <summary><see cref="Cuit"/> es único por tenant cuando se lo provee (spec: cuit Uniqueness
/// Is Scoped Per Tenant) — <c>NULL</c> permitido y nunca comparado contra otra fila.
/// <see cref="IdCondicionFiscal"/> es requerido, mismo criterio que <c>AltaCliente</c>.</summary>
public record AltaProveedor(
    string RazonSocial,
    string? NombreFantasia,
    string? Cuit,
    int IdCondicionFiscal,
    string? Domicilio,
    string? Telefono,
    string? Email,
    string? Vendedor,
    string? CelularVendedor,
    string? Supervisor,
    string? CelularSupervisor,
    decimal? Margen,
    string? Observaciones,
    int? IdEmpresa = null,
    bool Activo = true,
    bool PercibeIibb = false,
    bool PercibeIva = false,
    bool PreciosIncluyenIva = false,
    PedidosSolicitados? Pedidos = null);

/// <summary>JD-A1 (judgment-day): proyección MÍNIMA para selectores fuera de la gestión de
/// catálogo (<c>GET /api/proveedores/opciones</c>, <c>Politicas.OperacionDePos</c>) — nunca
/// <see cref="ProveedorListado.Margen"/>, <see cref="ProveedorListado.Cuit"/> ni ningún otro
/// dato de contacto/negocio; el listado completo sigue exigiendo
/// <c>Politicas.GestionDeCatalogo</c>.</summary>
public record OpcionDeProveedor(int Id, string RazonSocial, string? NombreFantasia);

/// <summary>Un proveedor tal como lo ofrece el selector del editor de compras
/// (<c>GET /api/proveedores/opciones-de-compra</c>). <see cref="Etiqueta"/> es lo que se muestra (fantasía o razón
/// social) y la lista viene ordenada por ella. <see cref="PercibeIva"/>/<see cref="PercibeIibb"/> son los tildes del
/// proveedor; las alícuotas por defecto ya vienen resueltas con la regla de la compra: la de la empresa si el
/// proveedor percibe ese impuesto, vacía (<c>null</c>) si no. <see cref="TieneDatosFiscales"/> dice si tiene razón
/// social y un CUIT válido, lo que exige un comprobante fiscal. No lleva CUIT ni datos de contacto.</summary>
public sealed record OpcionDeProveedorParaCompra(
    int Id,
    string Etiqueta,
    string RazonSocial,
    string? NombreFantasia,
    bool Activo,
    bool PercibeIva,
    bool PercibeIibb,
    bool PreciosIncluyenIva,
    bool TieneDatosFiscales,
    decimal? AlicuotaPercepcionIvaPorDefecto,
    decimal? AlicuotaPercepcionIibbPorDefecto);

/// <summary>Respuesta de <c>GET /api/proveedores/opciones-de-compra?idEmpresa=</c>: todos los proveedores vivos del
/// tenant (activos o no, sin tope de filas) ordenados por etiqueta, y las alícuotas de percepción que la empresa
/// tiene configuradas (<c>null</c> si no tiene).</summary>
public sealed record OpcionesDeProveedorParaCompra(
    IReadOnlyList<OpcionDeProveedorParaCompra> Items,
    decimal? AlicuotaPercepcionIvaDeLaEmpresa,
    decimal? AlicuotaPercepcionIibbDeLaEmpresa);

public record EdicionProveedor(
    string RazonSocial,
    string? NombreFantasia,
    string? Cuit,
    int IdCondicionFiscal,
    string? Domicilio,
    string? Telefono,
    string? Email,
    string? Vendedor,
    string? CelularVendedor,
    string? Supervisor,
    string? CelularSupervisor,
    decimal? Margen,
    string? Observaciones,
    int? IdEmpresa,
    bool Activo,
    bool PercibeIibb = false,
    bool PercibeIva = false,
    bool PreciosIncluyenIva = false,
    PedidosSolicitados? Pedidos = null);
