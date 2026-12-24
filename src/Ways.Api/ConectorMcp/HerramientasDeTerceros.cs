using System.ComponentModel;
using System.Globalization;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Ways.Api.Exportacion;
using Ways.Api.Seguridad;
using Ways.Application.Catalogos;
using Ways.Application.Clientes;
using Ways.Application.Compras;
using Ways.Application.CuentaCorriente;
using Ways.Application.Pagos;
using Ways.Application.Proveedores;
using Ways.Domain.Common;
using Ways.Domain.CuentaCorriente;
using static Ways.Api.ConectorMcp.TextosDeConsulta;

namespace Ways.Api.ConectorMcp;

/// <summary>Lecturas de proveedores y clientes del conector MCP. Más estricto que la web a propósito: el saldo y la
/// cuenta corriente de un proveedor muestran importes de compra, así que exigen <see cref="Politicas.LecturaDeCostos"/>.
/// </summary>
[McpServerToolType]
public sealed class HerramientasDeTerceros
{
    public const int TopeDeClientes = 30;
    public const int TopeDeMovimientos = 50;
    public const int TopeDeProveedoresCandidatos = 10;

    /// <summary>El tope que aplican los servicios de notas de crédito y pagos disponibles: con esa cantidad puede haber
    /// más.</summary>
    private const int TopeDelServicioDeDisponibles = 200;

    private const string Ficha = "ficha";
    private const string NotasDeCredito = "notas_de_credito";
    private const string PagosDisponibles = "pagos_disponibles";
    private const string Saldo = "saldo";
    private const string CuentaCorriente = "cuenta_corriente";
    private const string VentasPendientes = "ventas_pendientes";
    private const string Recibos = "recibos";
    private const string Reliquidacion = "reliquidacion";

    private static readonly (string, string)[] SeccionesDeProveedor =
    [
        (Ficha, Politicas.GestionDeCatalogo),
        (NotasDeCredito, Politicas.GestionDeCatalogo),
        (PagosDisponibles, Politicas.GestionDeCatalogo),
        (Saldo, Politicas.LecturaDeCostos),
        (CuentaCorriente, Politicas.LecturaDeCostos)
    ];

    private static readonly (string, string)[] SeccionesDeCliente =
    [
        (Ficha, Politicas.OperacionDePos),
        (CuentaCorriente, Politicas.OperacionDePos),
        (VentasPendientes, Politicas.OperacionDePos),
        (Recibos, Politicas.OperacionDePos),
        (Reliquidacion, Politicas.SupervisionDeCuentaCorriente)
    ];

    private static DateTimeOffset Local(DateTimeOffset momento) =>
        TimeZoneInfo.ConvertTime(momento, TimeZoneInfo.FindSystemTimeZoneById(AlcanceDeListadoHttp.ZonaPorDefecto));

    private static string Zona => $"Fechas y horas en {AlcanceDeListadoHttp.ZonaPorDefecto}.";

    private static void TablaDeDisponibles(List<string> lineas, string titulo, string[] encabezado, IReadOnlyList<string[]> filas)
    {
        if (filas.Count < TopeDelServicioDeDisponibles)
        {
            Tabla(lineas, titulo, encabezado, filas, TopeDeMovimientos);
            return;
        }

        Tabla(lineas, titulo, encabezado, filas.Take(TopeDeMovimientos).ToList(), TopeDeMovimientos);
        lineas.Add($"Recortado: se muestran {TopeDeMovimientos} de al menos {filas.Count}.");
    }

    private static async Task<int> ResolverProveedorAsync(
        ServicioDeProveedores proveedores, int? idProveedor, string? nombre, CancellationToken ct)
    {
        if (idProveedor is null == string.IsNullOrWhiteSpace(nombre))
        {
            throw new ErrorDeHerramienta("Indicá idProveedor o nombre, uno solo de los dos.");
        }

        if (idProveedor is { } id)
        {
            return id;
        }

        var texto = nombre!.Trim();
        bool Coincide(string? candidato) => candidato is not null && CultureInfo.InvariantCulture.CompareInfo.IndexOf(
            candidato, texto, CompareOptions.IgnoreCase | CompareOptions.IgnoreNonSpace) >= 0;

        var candidatos = (await proveedores.ListarOpcionesAsync(ct))
            .Where(p => Coincide(p.RazonSocial) || Coincide(p.NombreFantasia)).ToList();

        return candidatos.Count switch
        {
            1 => candidatos[0].Id,
            0 => throw new ErrorDeHerramienta($"Ningún proveedor activo coincide con '{texto}'."),
            _ => throw new ErrorDeHerramienta(
                $"'{texto}' coincide con {candidatos.Count} proveedores; repetí la llamada con idProveedor: " +
                string.Join("; ", candidatos.Take(TopeDeProveedoresCandidatos).Select(p => $"{p.Id} {p.NombreFantasia ?? p.RazonSocial}")) +
                (candidatos.Count > TopeDeProveedoresCandidatos ? "; y más." : "."))
        };
    }

    /// <summary>Una actualización de precios guarda como detalle el JSON de los consumos que cubrió.</summary>
    private static string DetalleDeMovimiento(TipoMovimientoCc tipo, string? detalle)
    {
        if (tipo != TipoMovimientoCc.ActualizacionPrecios)
        {
            return Texto(detalle);
        }

        try
        {
            using var json = JsonDocument.Parse(detalle ?? string.Empty);
            if (json.RootElement.ValueKind == JsonValueKind.Array)
            {
                return $"actualización de precios de {json.RootElement.GetArrayLength()} consumos";
            }
        }
        catch (JsonException)
        {
            // Un detalle ilegible no impide mostrar el movimiento.
        }

        return "actualización de precios";
    }

    [McpServerTool(
        Name = "proveedor_info", Title = "Información de un proveedor",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "Datos de un proveedor, por secciones: ficha, notas_de_credito (disponibles para aplicar) y pagos_disponibles, solo " +
        "para administradores; saldo (con el estado de pago de cada compra) y cuenta_corriente, para Supervisor y Admin. El " +
        "Vendedor no accede a ninguna porque muestran importes de compra. Se indica el proveedor con idProveedor o con nombre; " +
        "si el nombre coincide con varios, lista hasta 10 para elegir. La cuenta corriente muestra el último mes, o todo " +
        "con historico, de a páginas. Cada tabla muestra hasta 50 filas y avisa si recorta.")]
    public static Task<CallToolResult> ProveedorInfoAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeProveedores proveedores,
        ServicioDeAplicacionesDeNotasDeCredito notas,
        ServicioDePagos pagos,
        ServicioDeSaldoDeProveedor saldos,
        ServicioDeCuentaCorrienteDeProveedor cuenta,
        ServicioDeCatalogosFiscales fiscales,
        ILogger<HerramientasDeTerceros> log,
        [Description("Secciones: ficha, notas_de_credito, pagos_disponibles, saldo o cuenta_corriente.")] string[] secciones,
        [Description("Id del proveedor. Va este o nombre.")] int? idProveedor = null,
        [Description("Parte del nombre o la razón social de un proveedor activo. Va este o idProveedor.")] string? nombre = null,
        [Description("Cuenta corriente: todos los movimientos en lugar del último mes.")] bool historico = false,
        [Description("Cuenta corriente: número de página, desde 1 y hasta 10000.")] int pagina = 1,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            var pedidas = await ExigirSeccionesAsync(autorizacion, http, secciones, null, SeccionesDeProveedor);

            pagina = Pagina(pagina);
            var id = await ResolverProveedorAsync(proveedores, idProveedor, nombre, ct);
            var p = await proveedores.ObtenerAsync(id, ct);
            var lineas = new List<string> { $"Proveedor {p.NombreFantasia ?? p.RazonSocial} (id {p.Id})", Zona };
            foreach (var seccion in pedidas)
            {
                switch (seccion)
                {
                    case Ficha:
                        var condicion = (await fiscales.ListarCondicionesFiscalesAsync(ct))
                            .FirstOrDefault(c => c.Id == p.IdCondicionFiscal);
                        lineas.Add(string.Empty);
                        lineas.Add($"Razón social: {p.RazonSocial} | fantasía: {Texto(p.NombreFantasia)} | CUIT: {Texto(p.Cuit)}");
                        lineas.Add($"Condición fiscal: {condicion?.Nombre ?? "(no activa)"} | activo: {SiNo(p.Activo)}");
                        lineas.Add($"Domicilio: {Texto(p.Domicilio)} | teléfono: {Texto(p.Telefono)} | email: {Texto(p.Email)}");
                        lineas.Add($"Vendedor: {Texto(p.Vendedor)} {Texto(p.CelularVendedor)} | supervisor: {Texto(p.Supervisor)} {Texto(p.CelularSupervisor)}");
                        lineas.Add(
                            $"Margen: {Cantidad(p.Margen)}% | percibe IIBB: {SiNo(p.PercibeIibb)} | percibe IVA: {SiNo(p.PercibeIva)} | " +
                            $"precios con IVA: {SiNo(p.PreciosIncluyenIva)} | saldo: {Dinero(p.Saldo)}");
                        lineas.Add($"Observaciones: {Texto(p.Observaciones)}");
                        break;

                    case NotasDeCredito:
                        var disponibles = await notas.ListarDisponiblesDelProveedorAsync(id, ct);
                        TablaDeDisponibles(
                            lineas, "Notas de crédito disponibles (las más antiguas primero)", ["id", "número", "fecha", "total", "disponible"],
                            disponibles.Notas.Select(n => new[]
                            {
                                $"{n.IdNotaDeCredito}", Texto(n.NumeroExterno), Fecha(n.FechaComprobante), Dinero(n.Total),
                                Dinero(n.Disponible)
                            }).ToList());
                        break;

                    case PagosDisponibles:
                        var aplicables = await pagos.ListarPagosDisponiblesDelProveedorAsync(id, ct);
                        TablaDeDisponibles(
                            lineas, "Pagos con disponible (los más antiguos primero)", ["id", "fecha", "concepto", "importe", "disponible"],
                            aplicables.Pagos.Select(x => new[]
                            {
                                $"{x.IdPago}", Momento(Local(x.Fecha)), x.Concepto, Dinero(x.Importe), Dinero(x.Disponible)
                            }).ToList());
                        break;

                    case Saldo:
                        var saldo = await saldos.ObtenerAsync(id, ct);
                        lineas.Add(string.Empty);
                        lineas.Add($"Saldo: {Dinero(saldo.Saldo)}");
                        Tabla(
                            lineas, "Compras confirmadas", ["id de compra", "número", "total", "pagado", "estado"],
                            saldo.Compras.OrderByDescending(c => c.IdComprobanteCompra).Select(c => new[]
                            {
                                $"{c.IdComprobanteCompra}", Texto(c.NumeroExterno), Dinero(c.Total), Dinero(c.Pagado), $"{c.EstadoPago}"
                            }).ToList(),
                            TopeDeMovimientos);
                        break;

                    case CuentaCorriente:
                        var estado = await cuenta.ObtenerEstadoDeCuentaAsync(
                            id, null, null, historico, pagina, TopeDeMovimientos, ct: ct);
                        lineas.Add(string.Empty);
                        lineas.Add(
                            $"Cuenta corriente ({(historico ? "histórico" : "último mes")}): saldo {Dinero(estado.Header.Saldo)} | " +
                            $"a favor {Dinero(estado.Header.SaldoAFavor)} | disponible en pagos {Dinero(estado.Header.DisponibleEnPagos)} | " +
                            $"{estado.Total} movimientos, página {estado.Pagina}");
                        TablaPaginada(
                            lineas, "Movimientos", ["fecha", "tipo", "comprobante", "detalle", "importe", "saldo"],
                            estado.Items.Select(m => new[]
                            {
                                Momento(Local(m.Fecha)), $"{m.Tipo}", Texto(m.Comprobante), Texto(m.Detalle), Dinero(m.Importe),
                                Dinero(m.SaldoResultante)
                            }).ToList(),
                            TopeDeMovimientos, estado.Total, estado.Pagina);
                        break;
                }
            }

            return string.Join(Environment.NewLine, lineas);
        }, log);

    [McpServerTool(
        Name = "buscar_clientes", Title = "Buscar clientes",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "Busca clientes por texto, nombre, documento o número, de a páginas de 30 clientes, con su saldo de cuenta " +
        "corriente, e informa el total y si hay más páginas. Todos los roles.")]
    public static Task<CallToolResult> BuscarClientesAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeClientes clientes,
        ILogger<HerramientasDeTerceros> log,
        [Description("Texto libre de búsqueda.")] string? busqueda = null,
        [Description("Texto del nombre.")] string? nombre = null,
        [Description("Texto del número de documento.")] string? documento = null,
        [Description("Número de cliente, exacto.")] int? numero = null,
        [Description("true solo activos, false solo inactivos.")] bool? activo = null,
        [Description("Número de página, desde 1 y hasta 10000.")] int pagina = 1,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(autorizacion, http, Politicas.OperacionDePos, SinPermiso("los clientes"));

            var resultado = await clientes.ListarAsync(
                busqueda, false, Pagina(pagina), TopeDeClientes,
                new FiltrosDeClientes(numero, nombre, documento, null, null, activo), null, null, ct);

            var lineas = new List<string> { $"Clientes: {resultado.Total} en total, página {resultado.Pagina}." };
            TablaPaginada(
                lineas, "Clientes", ["id", "número", "nombre", "documento", "teléfono", "saldo", "activo"],
                resultado.Items.Select(c => new[]
                {
                    $"{c.Id}", $"{c.Numero}", NombreDeCliente(c), Texto(c.NumeroDocumento), Texto(c.Telefono ?? c.Celular),
                    Dinero(c.Saldo), SiNo(c.Activo)
                }).ToList(),
                TopeDeClientes, resultado.Total, resultado.Pagina);

            return string.Join(Environment.NewLine, lineas);
        }, log);

    private static string NombreDeCliente(ClienteListado c) =>
        c.RazonSocial is { Length: > 0 } razon ? razon : $"{c.Nombre} {c.Apellido}".Trim();

    [McpServerTool(
        Name = "cliente_info", Title = "Información de un cliente",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "Datos de un cliente, por secciones: ficha (por defecto), cuenta_corriente (último mes, o todo con historico), " +
        "ventas_pendientes de cobro, recibos y reliquidacion (la vista previa de reliquidar a precio del día, solo para " +
        "Supervisor y Admin). Cada tabla muestra hasta 50 filas, las más nuevas primero, y avisa si recorta. Todos los roles.")]
    public static Task<CallToolResult> ClienteInfoAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeClientes clientes,
        ServicioDeCuentaCorriente cuenta,
        ServicioDeCobros cobros,
        ServicioDeReliquidacion reliquidaciones,
        ServicioDeCatalogosFiscales fiscales,
        LectorDeNombresDelConector nombres,
        ILogger<HerramientasDeTerceros> log,
        [Description("Id del cliente (el de buscar_clientes).")] int idCliente,
        [Description("Secciones a mostrar. Si se omite, solo ficha.")] string[]? secciones = null,
        [Description("Cuenta corriente: todos los movimientos en lugar del último mes.")] bool historico = false,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            await PermisoDelConector.ExigirAsync(autorizacion, http, Politicas.OperacionDePos, SinPermiso("los clientes"));
            var pedidas = await ExigirSeccionesAsync(autorizacion, http, secciones, Ficha, SeccionesDeCliente);

            var c = await clientes.ObtenerAsync(idCliente, ct);
            var lineas = new List<string> { $"Cliente {NombreDeCliente(c)} (id {c.Id}, número {c.Numero})", Zona };
            foreach (var seccion in pedidas)
            {
                switch (seccion)
                {
                    case Ficha:
                        var condicion = (await fiscales.ListarCondicionesFiscalesAsync(ct))
                            .FirstOrDefault(x => x.Id == c.IdCondicionFiscal);
                        lineas.Add(string.Empty);
                        lineas.Add($"Documento: {c.TipoDocumento} {Texto(c.NumeroDocumento)} | condición fiscal: {condicion?.Nombre ?? "(no activa)"}");
                        lineas.Add($"Domicilio: {Texto(c.Domicilio)} | teléfono: {Texto(c.Telefono)} | celular: {Texto(c.Celular)} | email: {Texto(c.Email)}");
                        lineas.Add(
                            $"Lista de precios: {Nombre(await nombres.ListasAsync(ct), c.IdListaPrecio, "(sin lista)")} | " +
                            $"límite de crédito: {(c.CreditoIlimitado ? "ilimitado" : Dinero(c.LimiteCredito))} | saldo: {Dinero(c.Saldo)} | activo: {SiNo(c.Activo)}");
                        lineas.Add($"Observaciones: {Texto(c.Observaciones)}");
                        break;

                    case CuentaCorriente:
                        var estado = await cuenta.ObtenerEstadoDeCuentaAsync(idCliente, null, null, historico, ct);
                        lineas.Add(string.Empty);
                        lineas.Add(
                            $"Cuenta corriente ({(historico ? "histórico" : "último mes")}): saldo {Dinero(estado.Header.Saldo)} | " +
                            $"disponibilidad {(estado.Header.CreditoIlimitado ? "ilimitada" : Dinero(estado.Header.Disponibilidad))}");
                        Tabla(
                            lineas, "Movimientos", ["fecha", "tipo", "detalle", "importe", "saldo"],
                            estado.Movimientos.Select(m => new[]
                            {
                                Momento(Local(m.Fecha)), $"{m.Tipo}", DetalleDeMovimiento(m.Tipo, m.Detalle), Dinero(m.Importe), Dinero(m.SaldoResultante)
                            }).ToList(),
                            TopeDeMovimientos);
                        break;

                    case VentasPendientes:
                        var pendientes = await cobros.ListarVentasPendientesAsync(idCliente, ct);
                        Tabla(
                            lineas, "Ventas pendientes de cobro", ["id", "comprobante", "fecha", "en cuenta corriente", "cobrado", "saldo pendiente"],
                            pendientes.Select(v => new[]
                            {
                                $"{v.Id}", $"{v.CodigoTipo} {v.NumeroVisible}", Momento(Local(v.Fecha)),
                                Dinero(v.ParteEnCuentaCorriente), Dinero(v.Cobrado), Dinero(v.SaldoPendiente)
                            }).ToList(),
                            TopeDeMovimientos);
                        break;

                    case Recibos:
                        var recibos = await cobros.ListarRecibosAsync(idCliente, false, ct);
                        Tabla(
                            lineas, "Recibos", ["id", "número", "fecha", "cobrado", "aplicado", "disponible", "aplicado a"],
                            recibos.Select(r => new[]
                            {
                                $"{r.Id}", r.NumeroVisible, Momento(Local(r.Fecha)), Dinero(r.NetoCobrado), Dinero(r.Aplicado),
                                Dinero(r.Disponible),
                                Texto(string.Join("; ", r.Aplicaciones.Select(a => $"{a.NumeroVisibleDeVenta}: {Dinero(a.Importe)}")))
                            }).ToList(),
                            TopeDeMovimientos);
                        break;

                    case Reliquidacion:
                        var vista = await reliquidaciones.PreviewAsync(idCliente, ct);
                        lineas.Add(string.Empty);
                        lineas.Add(
                            $"Reliquidación (vista previa, no aplica nada): diferencia {Dinero(vista.Delta)}" +
                            (vista.HayMas ? " (hay más consumos que los calculados en esta corrida)" : string.Empty));
                        Tabla(
                            lineas, "Consumos", ["id de venta", "diferencia", "líneas", "líneas sin precio"],
                            // El servicio los entrega del más viejo al más nuevo.
                            vista.Detalle.Reverse().Select(d => new[]
                            {
                                $"{d.IdComprobanteVenta}", Dinero(d.Delta), $"{d.Lineas.Count}",
                                $"{d.Lineas.Count(l => l.Motivo is not null)}"
                            }).ToList(),
                            TopeDeMovimientos);
                        break;
                }
            }

            return string.Join(Environment.NewLine, lineas);
        }, log);
}
