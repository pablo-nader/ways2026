namespace Ways.Application.Proveedores;

/// <summary>Un día de pedido y su día de entrega, ISO (1 = lunes … 7 = domingo). La entrega es la próxima ocurrencia de
/// ese día de la semana después del día del pedido; el mismo día significa entrega el mismo día.</summary>
public sealed record DiaDePedido(int DiaPedido, int DiaEntrega);

/// <summary>Pedidos y entregas de un proveedor. Con <see cref="CualquierDia"/> se le pide cualquier día, entrega a
/// <see cref="DemoraDias"/> días (0, 1, 2, 3, 5 o 7) y <see cref="Dias"/> va vacío; sin <see cref="CualquierDia"/>,
/// <see cref="Dias"/> trae al menos un renglón y la demora no se usa. Es a la vez el cuerpo opcional del alta y la
/// edición (<c>pedidos</c>) y lo que devuelve el listado.</summary>
public sealed record PedidosDeProveedor(bool CualquierDia, int DemoraDias, IReadOnlyList<DiaDePedido>? Dias);

/// <summary>Cuerpo de <c>pedidos</c> en el alta y la edición. <see cref="DemoraDias"/> omitida vale
/// <see cref="Ways.Domain.Proveedores.ReglaDePedidos.DemoraPorDefecto"/> (1), no 0; un 0 explícito es entrega el mismo
/// día. Un renglón nulo de <see cref="Dias"/> se rechaza como <c>dia_invalido</c>.</summary>
public sealed record PedidosSolicitados(bool CualquierDia, int? DemoraDias, IReadOnlyList<DiaDePedido?>? Dias);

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

/// <summary>Página de <c>GET /api/proveedores</c>. Los totales cubren todas las filas filtradas, no solo la
/// página: <see cref="TotalDebo"/> suma los saldos positivos y <see cref="TotalAFavor"/> la magnitud de los
/// negativos (siempre &gt;= 0).</summary>
public sealed record PaginaDeProveedores(
    IReadOnlyList<ProveedorListado> Items, int Total, int Pagina, int Tamanio, decimal TotalDebo, decimal TotalAFavor);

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
