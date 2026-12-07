using System.Data;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Listados;
using Ways.Application.Organizacion;
using Ways.Application.Ventas;
using Ways.Domain.Common;
using Ways.Domain.Compras;
using Ways.Domain.Usuarios;

namespace Ways.Application.Compras;

/// <summary>
/// Órdenes de compra: creación ya numerada y pendiente (<see cref="CrearAsync"/>), edición y anulación solo mientras está
/// pendiente, y las lecturas (listado y detalle con cobertura). El estado posterior a la recepción lo escribe únicamente
/// <see cref="EscriturasDeOrdenDeCompra"/>, llamada SOLO desde <see cref="ServicioDeCompras"/>: una sola recepción —una
/// compra confirmada ligada— termina la orden como <c>recibida</c> o <c>parcial</c>.
///
/// OD9 (orquestador, apply de esta slice): los resolvers 404 de proveedor/punto de venta son
/// PRIVADOS y PROPIOS de esta clase — copian la FORMA exacta de
/// <see cref="ServicioDeCompras.ResolverProveedorAsync"/>/<c>ResolverPuntoVentaAsync</c> (ambos
/// <c>private</c> ahí, así que no hay nada que reusar por composición) en vez de promoverlos a un
/// helper compartido: mismo criterio que <c>ServicioDePagos</c> ya aplica frente a
/// <c>ServicioDeCompras</c> para el mismo par de resoluciones.
/// </summary>
public class ServicioDeOrdenesDeCompra(IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto)
{
    // ---- lectura: listado paginado (design decisión 15, task 5.2) ---------------------------------

    /// <summary>design: Interfaces/Contracts — <c>ConstruirQuery</c> (mismo patrón que
    /// <c>ServicioDeCuentaCorrienteDeProveedor.ObtenerEstadoDeCuentaAsync</c>/<c>ServicioDeCompras.
    /// ListarAsync</c>): <c>CountAsync</c> sobre el mismo <see cref="IQueryable{T}"/> que después
    /// pagina. Orden <c>fecha_emision DESC, id_orden_compra DESC</c> (design decisión 15) — el
    /// desempate por <c>Id</c> NO es cosmético: <c>fecha_emision</c> es un solo <c>reloj.Ahora</c>
    /// por operación, así que un fixture entero bajo <c>RelojFijo</c> empata por construcción y la
    /// paginación duplica/saltea filas sin él (mutation target #34b, parte 1).</summary>
    public async Task<PaginaDeOrdenesDeCompra> ListarAsync(
        int? idProveedor = null,
        int? idPuntoVenta = null,
        EstadoOrdenCompra? estado = null,
        DateTimeOffset? desde = null,
        DateTimeOffset? hasta = null,
        int pagina = 1,
        int tamanio = 25,
        string? orden = null,
        string? direccion = null,
        CancellationToken ct = default)
    {
        var ordenPedido = OrdenDeListado.Interpretar(orden, direccion, ClavesDeOrden);

        pagina = Math.Max(pagina, 1);
        tamanio = Math.Clamp(tamanio, 1, 200);

        var query = ConstruirQuery(idProveedor, idPuntoVenta, estado, desde, hasta);

        var total = await query.CountAsync(ct);

        var items = await Ordenar(query, ordenPedido)
            .Skip((pagina - 1) * tamanio)
            .Take(tamanio)
            .Select(o => new OrdenDeCompraListada(
                o.Id, o.IdProveedor, o.IdPuntoVenta, o.Numero, o.FechaEmision, o.FechaEsperada, o.Estado))
            .ToListAsync(ct);

        var proveedores = await ReferenciasDeListado.ProveedoresVisiblesAsync(
            db, contexto, items.Select(o => o.IdProveedor).ToList(), ct);
        var conProveedor = items
            .Select(o => o with { NombreProveedor = proveedores.GetValueOrDefault(o.IdProveedor) })
            .ToList();

        return new PaginaDeOrdenesDeCompra(conProveedor, total, pagina, tamanio);
    }

    /// <summary>Sin orden pedido: <c>FechaEmision</c> e <c>Id</c> descendentes (el orden de siempre). Con orden: la
    /// columna pedida y SIEMPRE <c>Id</c> ascendente como desempate. Un borrador sin número (la pantalla lo rotula
    /// con su id) y una fecha esperada ausente van al final en las dos direcciones; proveedor y punto de venta
    /// ordenan por el texto de la celda y uno dado de baja o con FK colgante llega vacío (<c>db.Proveedores</c> y
    /// <c>db.PuntosVenta</c> ya excluyen las bajas); el estado, por su etiqueta.</summary>
    private IOrderedQueryable<OrdenCompra> Ordenar(
        IQueryable<OrdenCompra> query, OrdenDeListado<ColumnaDeOrdenDeOrdenesDeCompra>? orden)
    {
        if (orden is not { } pedido)
        {
            return query.OrderByDescending(o => o.FechaEmision).ThenByDescending(o => o.Id);
        }

        var desc = pedido.Descendente;
        var ordenado = pedido.Columna switch
        {
            ColumnaDeOrdenDeOrdenesDeCompra.Numero => OrdenarPor.ClaveConVacios(query, o => o.Numero, desc),
            ColumnaDeOrdenDeOrdenesDeCompra.Proveedor => OrdenarPor.ClaveConVacios(
                query,
                o => db.Proveedores.Where(p => p.Id == o.IdProveedor).Select(p => p.RazonSocial).FirstOrDefault(),
                desc),
            ColumnaDeOrdenDeOrdenesDeCompra.PuntoVenta => OrdenarPor.ClaveConVacios(
                query,
                o => db.PuntosVenta.Where(pv => pv.Id == o.IdPuntoVenta).Select(pv => pv.Nombre).FirstOrDefault(),
                desc),
            ColumnaDeOrdenDeOrdenesDeCompra.Estado => OrdenarPor.Clave(
                query, EtiquetaPorCaso.Selector((OrdenCompra o) => o.Estado, EtiquetasDeEstadoDeDocumento.OrdenCompra), desc),
            ColumnaDeOrdenDeOrdenesDeCompra.FechaEmision => OrdenarPor.Clave(query, o => o.FechaEmision, desc),
            ColumnaDeOrdenDeOrdenesDeCompra.FechaEsperada => OrdenarPor.ClaveConVacios(query, o => o.FechaEsperada, desc),
            _ => query.OrderByDescending(o => o.FechaEmision),
        };

        return ordenado.ThenBy(o => o.Id);
    }

    public static readonly IReadOnlyDictionary<string, ColumnaDeOrdenDeOrdenesDeCompra> ClavesDeOrden =
        new Dictionary<string, ColumnaDeOrdenDeOrdenesDeCompra>(StringComparer.Ordinal)
        {
            ["numero"] = ColumnaDeOrdenDeOrdenesDeCompra.Numero,
            ["proveedor"] = ColumnaDeOrdenDeOrdenesDeCompra.Proveedor,
            ["puntoVenta"] = ColumnaDeOrdenDeOrdenesDeCompra.PuntoVenta,
            ["estado"] = ColumnaDeOrdenDeOrdenesDeCompra.Estado,
            ["fechaEmision"] = ColumnaDeOrdenDeOrdenesDeCompra.FechaEmision,
            ["fechaEsperada"] = ColumnaDeOrdenDeOrdenesDeCompra.FechaEsperada,
        };

    /// <summary>Cláusulas bajo prueba (<c>mutation-proof-tests</c>, design.md:194-204, mutation
    /// target #34b), en orden de daño si se pierden:
    ///   <c>Where(o => o.IdProveedor == p)</c> / <c>Where(o => o.Id == id)</c> → una OC filtra las
    ///                                                                          de otra entidad
    ///   <c>ThenByDescending(o => o.Id)</c> → con <c>fecha_emision</c> empatada (<c>RelojFijo</c>)
    ///                                        la paginación duplica y saltea
    ///   cada <c>if (idProveedor/idPuntoVenta/estado/desde/hasta is { } x)</c> → un filtro ignorado
    ///                                                                          devuelve de más, en silencio
    /// </summary>
    private IQueryable<OrdenCompra> ConstruirQuery(
        int? idProveedor, int? idPuntoVenta, EstadoOrdenCompra? estado, DateTimeOffset? desde, DateTimeOffset? hasta)
    {
        var query = db.OrdenesCompra.AsQueryable();

        if (idProveedor is { } p)
        {
            query = query.Where(o => o.IdProveedor == p);
        }

        if (idPuntoVenta is { } pv)
        {
            query = query.Where(o => o.IdPuntoVenta == pv);
        }

        if (estado is { } e)
        {
            query = query.Where(o => o.Estado == e);
        }

        if (desde is { } d)
        {
            query = query.Where(o => o.FechaEmision >= d);
        }

        if (hasta is { } h)
        {
            query = query.Where(o => o.FechaEmision <= h);
        }

        return query;
    }

    // ---- lectura: detalle con cobertura por artículo + desvío informativo (design decisiones 12-14, task 5.3) ----

    /// <summary>design decisión 12: <see cref="OrdenCompra.Estado"/> se LEE de la columna — esta
    /// clase NUNCA re-deriva el estado (lo escribe únicamente <see
    /// cref="EscriturasDeOrdenDeCompra"/>, slices 3/4). <c>mutation-proof-tests</c> regla 12(a) se
    /// prueba literal: un <c>UPDATE</c> crudo que desincroniza <c>estado</c> a un sentinela hace que
    /// este endpoint devuelva el sentinela (task 5.8/5.9).
    ///
    /// La cobertura (design decisión 13) y el desvío (decisión 14) SÍ tienen su propia derivación
    /// LINQ, deliberadamente separada de la derivación raw-ADO de <see
    /// cref="EscriturasDeOrdenDeCompra.ProyectarEstadoAsync"/>: esa clase solo necesita dos
    /// booleanos agregados (<c>completa</c>/<c>algoRecibido</c>) para decidir una transición; esta
    /// lectura necesita las filas per-artículo completas, incluyendo recibido-no-pedido (<c>Pedida
    /// = 0</c>) y los costos, que la derivación de escritura ni calcula. La consistencia entre
    /// ambas la prueba la fixture de "projection fidelity" (design: Testing Strategy, task 5.9):
    /// recomputar <c>ProyectorDeEstadoDeOrden.Proyectar</c> desde los números de ESTA lectura debe
    /// coincidir con la columna — nunca compartir SQL entre escritura y lectura.</summary>
    public async Task<OrdenDeCompraDetalle> ObtenerDetalleAsync(int id, CancellationToken ct = default)
    {
        var orden = await db.OrdenesCompra.AsNoTracking().FirstOrDefaultAsync(o => o.Id == id, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");

        var items = await db.ItemsOrdenCompra.AsNoTracking()
            .Where(i => i.IdOrdenCompra == id)
            .OrderBy(i => i.Orden)
            .Select(i => new ItemDeOrden(i.Orden, i.IdArticulo, i.Descripcion, i.CantidadPedida, i.CostoUnitarioEstimado))
            .ToListAsync(ct);

        var cobertura = await ObtenerCoberturaAsync(id, ct);

        // TotalEstimado: el total estimado de la PORCIÓN COTIZADA, calculado a NIVEL LÍNEA — sum
        // (CostoUnitarioEstimado * CantidadPedida) SOLO sobre los items que tienen costo seteado;
        // null cuando ninguno lo tiene. Judgment-day (juez A, ronda 2): NO puede agregarse desde
        // Cobertura (CostoEstimado por-artículo × Pedida TOTAL del artículo) — CostoEstimado ya es
        // un promedio ponderado que promedia SOLO las líneas cotizadas, mientras que Pedida suma
        // TODAS las líneas del artículo, cotizadas o no; multiplicarlos extrapola en silencio el
        // costo de una línea nunca cotizada (p.ej. 3 unidades a 100 + 4 sin costo del mismo
        // artículo daría 100×7=700 en vez de los 300 reales). La suma línea a línea es inmune: cada
        // línea aporta su propio costo×cantidad, o nada si no está cotizada — cero extrapolación,
        // nulls honestos de verdad.
        var itemsConCostoEstimado = items.Where(i => i.CostoUnitarioEstimado is not null).ToList();
        decimal? totalEstimado = itemsConCostoEstimado.Count > 0
            ? itemsConCostoEstimado.Sum(i => i.CostoUnitarioEstimado!.Value * i.CantidadPedida)
            : null;

        // TotalReal: SÍ puede agregar desde Cobertura, a diferencia de TotalEstimado — verificado
        // en la misma ronda. CostoReal y Recibida por artículo (ObtenerCoberturaAsync,
        // recibidoPorArticulo) derivan SIEMPRE de la MISMA población de itemsRecibido para ese
        // artículo (mismo GroupBy, mismo Cantidad agregado) — no hay línea "recibida sin costo" que
        // desacople a las dos poblaciones como pasa del lado estimado, así que no hay extrapolación
        // posible acá. Sumando SOLO los artículos con ese lado comparable (dto-contract-honesty: un
        // total que mezclara ceros fabricados con datos reales sería deshonesto). null cuando
        // NINGÚN artículo aporta ese lado.
        var conCostoReal = cobertura.Where(c => c.CostoReal is not null).ToList();
        decimal? totalReal = conCostoReal.Count > 0
            ? conCostoReal.Sum(c => c.CostoReal!.Value * c.Recibida)
            : null;

        decimal? desvioTotal = totalEstimado is { } te && te != 0m && totalReal is { } tr
            ? Math.Round((tr - te) / te * 100m, 2, MidpointRounding.AwayFromZero)
            : null;

        var comprobantesLigados = await db.ComprobantesCompra.AsNoTracking()
            .Where(c => c.IdOrdenCompra == id)
            .OrderBy(c => c.Id)
            .Select(c => c.Id)
            .ToListAsync(ct);

        if (!PuedeVerCostos)
        {
            items = items.Select(i => i with { CostoUnitarioEstimado = null }).ToList();
            cobertura = cobertura.Select(c => c with { CostoEstimado = null, CostoReal = null, Desvio = null }).ToList();
            totalEstimado = null;
            totalReal = null;
            desvioTotal = null;
        }

        return new OrdenDeCompraDetalle(
            orden.Id, orden.IdProveedor, orden.IdPuntoVenta, orden.Numero, orden.FechaEmision,
            orden.FechaEsperada, orden.Observaciones, orden.Estado, items, cobertura, totalEstimado, totalReal, desvioTotal, comprobantesLigados);
    }

    /// <summary>Todo el dinero de la orden es del back-office: el vendedor la lee para saber qué se
    /// espera recibir y recibe las cantidades, pero ningún costo ni total.</summary>
    private bool PuedeVerCostos => contexto.Rol is RolConocido.Admin or RolConocido.Supervisor;

    /// <summary>Deriva la cobertura per-artículo (design decisión 13): agrupa <c>items_orden_compra</c>
    /// (pedido) e <c>items_comprobante_compra</c> de comprobantes CONFIRMADOS ligados a esta orden
    /// (recibido) — mismo criterio de "confirmada" que <see
    /// cref="EscriturasDeOrdenDeCompra"/>. Ambos lados se traen materializados (<c>ToListAsync</c>)
    /// porque <see cref="CalculadorDeCompra.CalcularCostoEfectivoDesdeItem"/> es Domain puro en C#,
    /// no traducible a SQL — el promedio ponderado por artículo se calcula en memoria, LINQ-to-
    /// Objects (design decisión 14). La unión de artículos pedidos ∪ recibidos es lo que hace
    /// visible un recibido-no-pedido con <c>Pedida = 0</c> (decisión 13).</summary>
    private async Task<IReadOnlyList<CoberturaDeArticulo>> ObtenerCoberturaAsync(int idOrdenCompra, CancellationToken ct)
    {
        // deleted_at IS NULL explícito en ambos lados — mismo defense-in-depth que la derivación
        // raw-ADO de EscriturasDeOrdenDeCompra.DerivarAsync (design decisión 3). Ninguna entidad de
        // este repo tiene HasQueryFilter global (RLS cubre tenant, nada cubre soft-delete acá), así
        // que sin este filtro explícito una recepción soft-deleted contaría en esta lectura pero NO
        // en la derivación de escritura — exactamente la divergencia que la fixture de "soft-deleted
        // reception" (design: Testing Strategy) y la prueba de projection fidelity (task 5.9) están
        // para atrapar.
        var itemsPedido = await db.ItemsOrdenCompra.AsNoTracking()
            .Where(i => i.IdOrdenCompra == idOrdenCompra && i.DeletedAt == null)
            .Select(i => new { i.IdArticulo, i.CantidadPedida, i.CostoUnitarioEstimado })
            .ToListAsync(ct);

        var itemsRecibido = await (
            from ic in db.ItemsComprobanteCompra.AsNoTracking()
            join c in db.ComprobantesCompra.AsNoTracking() on ic.IdComprobanteCompra equals c.Id
            where c.IdOrdenCompra == idOrdenCompra && c.Estado == EstadoCompra.Confirmada
                  && c.DeletedAt == null && ic.DeletedAt == null && ic.IdArticulo != null
            select new { IdArticulo = ic.IdArticulo!.Value, ic.Cantidad, ic.Total, ic.PorcentajeIva, ic.ImpuestoInterno, c.DiscriminaIva, c.PreciosIncluyenIva })
            .ToListAsync(ct);

        var pedidaPorArticulo = itemsPedido
            .GroupBy(i => i.IdArticulo)
            .ToDictionary(g => g.Key, g => g.Sum(x => x.CantidadPedida));

        // Promedio ponderado por cantidad SOLO sobre las líneas cotizadas (CostoUnitarioEstimado
        // != null) — una línea sin cotizar no aporta ceros al promedio del artículo.
        var costoEstimadoPorArticulo = itemsPedido
            .Where(i => i.CostoUnitarioEstimado is not null)
            .GroupBy(i => i.IdArticulo)
            .ToDictionary(g => g.Key, g =>
            {
                var cantidad = g.Sum(x => x.CantidadPedida);
                return cantidad > 0m
                    ? g.Sum(x => x.CostoUnitarioEstimado!.Value * x.CantidadPedida) / cantidad
                    : (decimal?)null;
            });

        var recibidoPorArticulo = itemsRecibido
            .GroupBy(i => i.IdArticulo)
            .ToDictionary(g => g.Key, g =>
            {
                var cantidad = g.Sum(x => x.Cantidad);
                var totalEfectivo = g.Sum(x =>
                    CalculadorDeCompra.CalcularCostoEfectivoDesdeItem(
                        x.Total, x.Cantidad, x.PorcentajeIva, x.DiscriminaIva, x.PreciosIncluyenIva, x.ImpuestoInterno) * x.Cantidad);
                // Líneas negativas pueden dejar el neto del artículo por debajo de cero: no cuenta como recibido
                // (mismo criterio que la derivación del estado) y nunca agranda lo pendiente más allá de lo pedido.
                return (Cantidad: Math.Max(cantidad, 0m), CostoReal: cantidad > 0m ? (decimal?)(totalEfectivo / cantidad) : null);
            });

        var idsArticulo = pedidaPorArticulo.Keys.Union(recibidoPorArticulo.Keys).OrderBy(x => x);

        var resultado = new List<CoberturaDeArticulo>();
        foreach (var idArticulo in idsArticulo)
        {
            var pedida = pedidaPorArticulo.GetValueOrDefault(idArticulo, 0m);
            var costoEstimado = costoEstimadoPorArticulo.GetValueOrDefault(idArticulo);

            var tieneRecibido = recibidoPorArticulo.TryGetValue(idArticulo, out var recibidoDeArticulo);
            var recibida = tieneRecibido ? recibidoDeArticulo.Cantidad : 0m;
            var costoReal = tieneRecibido ? recibidoDeArticulo.CostoReal : null;

            var pendiente = Math.Max(pedida - recibida, 0m);

            // Desvio null cuando cualquiera de los dos lados no es comparable — JAMÁS 0
            // (mutation target #34b, parte 3; ordenes-de-compra/spec.md: "no comparable, never 0").
            decimal? desvio = costoEstimado is { } ce && ce != 0m && costoReal is { } cr
                ? Math.Round((cr - ce) / ce * 100m, 2, MidpointRounding.AwayFromZero)
                : null;

            resultado.Add(new CoberturaDeArticulo(idArticulo, pedida, recibida, pendiente, costoEstimado, costoReal, desvio));
        }

        return resultado;
    }

    // ---- crear: numerada y pendiente desde el primer momento -----------------------------------------

    /// <summary>La orden nace numerada (serie <c>'OC'</c>) y <see cref="EstadoOrdenCompra.Pendiente"/>: no hay borrador. El
    /// número se asigna y COMITEA en su propia transacción chica ANTES de abrir la que escribe la orden (mismo shape que
    /// <c>ServicioDeVentas.EmitirAsync</c>, que documenta por qué esa transacción va separada: "el número se consume aunque
    /// falle el resto" tiene que ser literal) — <c>AsignadorDeNumeroComprobante.AsignarComprometidoAsync</c> no se toca. Un
    /// fallo posterior deja un hueco en la serie, aceptado.</summary>
    public async Task<OrdenDeCompraEscrita> CrearAsync(SolicitudDeOrdenDeCompra solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        await ResolverProveedorAsync(solicitud.IdProveedor, ct);
        await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);
        await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, solicitud.IdPuntoVenta, ct);
        ExigirItemsPresentes(solicitud.Items);
        await ExigirArticulosExistentesAsync(solicitud.Items, ct);

        var estrategiaNumeracion = db.Database.CreateExecutionStrategy();
        var numero = await estrategiaNumeracion.ExecuteAsync(async () =>
            await AsignadorDeNumeroComprobante.AsignarComprometidoAsync(db, idTenant, solicitud.IdPuntoVenta, "OC", ct));

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarCreacionAsync(idTenant, idEmpleado, solicitud, numero, momento, ct));
    }

    private async Task<OrdenDeCompraEscrita> EjecutarCreacionAsync(
        int idTenant, int idEmpleado, SolicitudDeOrdenDeCompra solicitud, long numero, DateTimeOffset momento,
        CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var orden = new OrdenCompra
        {
            IdTenant = idTenant,
            IdPuntoVenta = solicitud.IdPuntoVenta,
            IdProveedor = solicitud.IdProveedor,
            IdEmpleado = idEmpleado,
            Numero = numero,
            FechaEmision = momento,
            FechaEsperada = solicitud.FechaEsperada,
            Observaciones = NormalizarOpcional(solicitud.Observaciones),
            Estado = EstadoOrdenCompra.Pendiente,
            CreatedAt = momento,
            UpdatedAt = momento
        };
        db.OrdenesCompra.Add(orden);
        await db.SaveChangesAsync(ct);

        var items = MaterializarItems(orden.Id, idTenant, solicitud.Items, momento);
        db.ItemsOrdenCompra.AddRange(items);
        await db.SaveChangesAsync(ct);
        await transaccion.CommitAsync(ct);

        return Proyectar(orden, items);
    }

    // ---- editar: replace-set solo mientras está pendiente --------------------------------------------

    /// <summary>Replace-set completo bajo <c>SELECT … FOR UPDATE</c> (mismo criterio que
    /// <see cref="ServicioDeCompras.ActualizarBorradorAsync"/>). El estado se lee bajo ese lock y lo decide
    /// <see cref="ProyectorDeEstadoDeOrden.AdmiteEdicion"/>: editar una orden con recepción o anulada es imposible. Una
    /// orden inexistente, borrada o de otro tenant responde 404 ANTES de validar el cuerpo (update-404-first).</summary>
    public async Task<OrdenDeCompraEscrita> ActualizarAsync(
        int id, SolicitudDeOrdenDeCompra solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var momento = reloj.Ahora;

        var existe = await db.OrdenesCompra.AsNoTracking().AnyAsync(o => o.Id == id, ct);
        if (!existe)
        {
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");
        }

        await ResolverProveedorAsync(solicitud.IdProveedor, ct);
        await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);
        await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, solicitud.IdPuntoVenta, ct);
        ExigirItemsPresentes(solicitud.Items);
        await ExigirArticulosExistentesAsync(solicitud.Items, ct);

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarActualizacionAsync(id, idTenant, solicitud, momento, ct));
    }

    private async Task<OrdenDeCompraEscrita> EjecutarActualizacionAsync(
        int id, int idTenant, SolicitudDeOrdenDeCompra solicitud, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var bloqueada = await BloquearYLeerEstadoOrdenAsync(conexion, transaccionCruda, id, idTenant, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");

        if (!ProyectorDeEstadoDeOrden.AdmiteEdicion(EscriturasDeOrdenDeCompra.ParsearEstado(bloqueada.Estado)))
        {
            throw new ErrorDominio(
                "orden_compra_no_editable", "Solo una orden de compra pendiente puede editarse.", 409);
        }

        // El número pertenece a la serie del punto de venta de la creación: moverlo podría chocar con un número ya
        // usado en la serie de destino, así que el punto de venta no se edita. Lo que llegó en el cuerpo se usa
        // (para esta comparación) o se rechaza, nunca se descarta en silencio.
        if (solicitud.IdPuntoVenta != bloqueada.IdPuntoVenta)
        {
            throw new ErrorDominio(
                "orden_compra_punto_venta_inmutable",
                "El punto de venta de una orden de compra no se puede cambiar: su número es de la serie de ese punto de venta.",
                400);
        }

        // Una compra ligada (borrador o confirmada) exige el mismo proveedor que la orden: cambiarlo rompería esa
        // invariante, que ExigirOrdenLigableAsync solo verifica al ligar o editar la compra. Se lee bajo el lock de la orden:
        // una compra que liga después espera ese lock y ve el proveedor ya cambiado. Sin ligadas, el cambio es libre.
        if (solicitud.IdProveedor != bloqueada.IdProveedor
            && await TieneComprobanteLigadoVigenteAsync(conexion, transaccionCruda, id, idTenant, ct))
        {
            throw new ErrorDominio(
                "orden_compra_proveedor_con_compras_ligadas",
                "El proveedor de una orden de compra con compras ligadas no se puede cambiar.", 409);
        }

        // El lock de fila crudo de arriba ya serializa cualquier escritor concurrente sobre este header: esta es la ÚNICA
        // lectura de la entidad, nacida después del lock (single-read-under-lock).
        var orden = await db.OrdenesCompra.FirstAsync(o => o.Id == id, ct);

        var itemsExistentes = await db.ItemsOrdenCompra.Where(i => i.IdOrdenCompra == id).ToListAsync(ct);
        db.ItemsOrdenCompra.RemoveRange(itemsExistentes);

        orden.IdProveedor = solicitud.IdProveedor;
        orden.FechaEsperada = solicitud.FechaEsperada;
        orden.Observaciones = NormalizarOpcional(solicitud.Observaciones);
        orden.UpdatedAt = momento;

        var itemsNuevos = MaterializarItems(id, idTenant, solicitud.Items, momento);
        db.ItemsOrdenCompra.AddRange(itemsNuevos);

        await db.SaveChangesAsync(ct);
        await transaccion.CommitAsync(ct);

        return Proyectar(orden, itemsNuevos);
    }

    // ---- anular: solo pendiente ----------------------------------------------------------------------

    /// <summary>Anulación solo mientras la orden está pendiente (<see cref="ProyectorDeEstadoDeOrden.AdmiteAnulacion"/>):
    /// con recepción —parcial o total— es un hecho y no se anula. Statement 1 (<c>SELECT … FOR UPDATE</c>) es el ÚNICO lock
    /// de fila de todo el método; el statement 2 (comprobante ligado todavía en borrador) no toma lock alguno: un
    /// <c>FOR SHARE</c> acá armaría el ciclo confirm-quiere-OC / anular-quiere-comprobante. Todos los guards fallidos
    /// colapsan al mismo código <c>orden_compra_con_recepciones</c>.
    ///
    /// El punto de venta de una orden no cambia después de crearla (su número es de esa serie), así que verificar el guard
    /// de dispositivo contra el punto de venta de la pre-lectura es suficiente: no hay un valor distinto bajo el lock.</summary>
    public async Task<OrdenDeCompraEscrita> AnularAsync(int id, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var momento = reloj.Ahora;

        var idPuntoVenta = await db.OrdenesCompra.AsNoTracking()
            .Where(o => o.Id == id)
            .Select(o => (int?)o.IdPuntoVenta)
            .FirstOrDefaultAsync(ct);
        if (idPuntoVenta is { } pv)
        {
            await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, pv, ct);
        }

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () =>
            await EjecutarAnulacionDeOrdenAsync(id, idTenant, momento, ct));
    }

    private async Task<OrdenDeCompraEscrita> EjecutarAnulacionDeOrdenAsync(
        int id, int idTenant, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // 0 filas ⇒ la orden no existe para este tenant (ADR-8: mismo 404 para "no existe" y "es de otro tenant").
        var bloqueada = await BloquearYLeerEstadoOrdenAsync(conexion, transaccionCruda, id, idTenant, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");

        if (!ProyectorDeEstadoDeOrden.AdmiteAnulacion(EscriturasDeOrdenDeCompra.ParsearEstado(bloqueada.Estado)))
        {
            throw new ErrorDominio(
                "orden_compra_con_recepciones", "Solo una orden de compra pendiente puede anularse.", 409);
        }

        if (await TieneComprobanteLigadoEnBorradorAsync(conexion, transaccionCruda, id, idTenant, ct))
        {
            throw new ErrorDominio(
                "orden_compra_con_recepciones",
                "La orden de compra tiene un comprobante ligado todavía en borrador.", 409);
        }

        // El lock de arriba ya serializa cualquier escritor concurrente sobre esta fila — 0 filas acá sería un invariante
        // roto (nadie más pudo mover el estado entretanto), nunca un ErrorDominio.
        _ = await MarcarOrdenAnuladaAsync(conexion, transaccionCruda, id, idTenant, momento, ct)
            ?? throw new InvalidOperationException(
                $"La anulación de la orden de compra {id} no afectó ninguna fila bajo el lock ya tomado.");

        await transaccion.CommitAsync(ct);

        return await ObtenerParaRespuestaAsync(id, ct);
    }

    // ---- COMPATIBILIDAD_WEB_OC: rutas retiradas que la web anterior todavía llama (se retira en S13-S15) ----------

    /// <summary>COMPATIBILIDAD_WEB_OC: la orden ya nace enviada, así que enviar es un no-op idempotente que devuelve la orden
    /// mientras está pendiente; en cualquier otro estado, 409. Se retira en los slices web S13-S15.</summary>
    public async Task<OrdenDeCompraEscrita> EnviarAsync(int id, CancellationToken ct = default)
    {
        var orden = await ObtenerParaRespuestaOpcionalAsync(id, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");

        if (orden.Estado != EstadoOrdenCompra.Pendiente)
        {
            throw new ErrorDominio(
                "orden_compra_no_enviable", "La orden de compra ya no está pendiente: no hay nada que enviar.", 409);
        }

        return orden;
    }

    /// <summary>COMPATIBILIDAD_WEB_OC: el cierre manual se retiró; responde 409 con un código claro en vez de 404. Se retira en
    /// los slices web S13-S15.</summary>
    public async Task CerrarRetiradoAsync(int id, CancellationToken ct = default)
    {
        if (!await db.OrdenesCompra.AsNoTracking().AnyAsync(o => o.Id == id, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe la orden de compra {id}.");
        }

        throw new ErrorDominio(
            "cierre_manual_retirado",
            "El cierre manual de órdenes de compra ya no existe: el estado lo define la recepción de la compra ligada.", 409);
    }

    private async Task<OrdenDeCompraEscrita?> ObtenerParaRespuestaOpcionalAsync(int id, CancellationToken ct) =>
        await db.OrdenesCompra.AsNoTracking().AnyAsync(o => o.Id == id, ct) ? await ObtenerParaRespuestaAsync(id, ct) : null;

    // ---- statements crudos (sibling raw SQL, mismo criterio que ServicioDeCompras) ----------------

    /// <summary>El ÚNICO <c>FOR UPDATE</c> de los métodos de edición y anulación. <c>null</c> ⇒ la fila no existe para este
    /// tenant. <c>id_punto_venta</c> viaja en el mismo <c>SELECT</c>: la edición lo compara contra el del cuerpo.</summary>
    private static async Task<EstadoOrdenBloqueado?> BloquearYLeerEstadoOrdenAsync(
        DbConnection conexion, DbTransaction? transaccion, int id, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT estado::text, id_punto_venta, id_proveedor FROM ordenes_compra " +
            "WHERE id_orden_compra = $1 AND id_tenant = $2 FOR UPDATE";

        ParametrosDeComando.Agregar(comando, id);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            return null;
        }

        return new EstadoOrdenBloqueado(lector.GetString(0), lector.GetInt32(1), lector.GetInt32(2));
    }

    private readonly record struct EstadoOrdenBloqueado(string Estado, int IdPuntoVenta, int IdProveedor);

    /// <summary>EXISTS de una compra ligada borrador o confirmada (la anulada es historia y no ata el proveedor) — SIN lock de
    /// fila, por la misma razón que <see cref="TieneComprobanteLigadoEnBorradorAsync"/>: el orden de locks de la confirmación
    /// es comprobante primero y orden después.</summary>
    private static async Task<bool> TieneComprobanteLigadoVigenteAsync(
        DbConnection conexion, DbTransaction? transaccion, int idOrdenCompra, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT EXISTS (" +
            "    SELECT 1 FROM comprobantes_compra " +
            "    WHERE id_orden_compra = $1 AND id_tenant = $2 " +
            "      AND estado IN ('borrador'::estado_compra, 'confirmada'::estado_compra) AND deleted_at IS NULL" +
            ")";

        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);

        return (bool)(await comando.ExecuteScalarAsync(ct))!;
    }

    /// <summary>EXISTS de un comprobante ligado todavía en <c>borrador</c> — SIN lock de fila, a propósito: agregar
    /// <c>FOR SHARE</c> acá cierra el ciclo de deadlock contra <c>EjecutarConfirmarAsync</c>, que toma
    /// <c>comprobantes_compra</c> primero y <c>ordenes_compra</c> después — el orden inverso exacto de esta transacción.</summary>
    private static async Task<bool> TieneComprobanteLigadoEnBorradorAsync(
        DbConnection conexion, DbTransaction? transaccion, int idOrdenCompra, int idTenant, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT EXISTS (" +
            "    SELECT 1 FROM comprobantes_compra " +
            "    WHERE id_orden_compra = $1 AND id_tenant = $2 " +
            "      AND estado = 'borrador'::estado_compra AND deleted_at IS NULL" +
            ")";

        ParametrosDeComando.Agregar(comando, idOrdenCompra);
        ParametrosDeComando.Agregar(comando, idTenant);

        return (bool)(await comando.ExecuteScalarAsync(ct))!;
    }

    /// <summary>La ÚNICA autoridad de transición a <c>anulada</c>; el predicado repite que solo sale de <c>pendiente</c>.</summary>
    private static async Task<string?> MarcarOrdenAnuladaAsync(
        DbConnection conexion, DbTransaction? transaccion, int id, int idTenant, DateTimeOffset momento,
        CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE ordenes_compra SET estado = 'anulada'::estado_orden_compra, updated_at = $1 " +
            "WHERE id_orden_compra = $2 AND id_tenant = $3 AND estado = 'pendiente'::estado_orden_compra " +
            "RETURNING estado::text";

        ParametrosDeComando.Agregar(comando, momento);
        ParametrosDeComando.Agregar(comando, id);
        ParametrosDeComando.Agregar(comando, idTenant);

        var resultado = await comando.ExecuteScalarAsync(ct);
        return resultado as string;
    }

    private async Task<DbConnection> ObtenerConexionAbiertaAsync(CancellationToken ct)
    {
        var conexion = db.Database.GetDbConnection();

        if (conexion.State != ConnectionState.Open)
        {
            await db.Database.OpenConnectionAsync(ct);
        }

        return conexion;
    }

    // ---- resolución de contexto (fuera de transacción, resolvers PRIVADOS PROPIOS — OD9) ---------

    private static void ExigirItemsPresentes(IReadOnlyList<LineaDeOrdenSolicitada> items)
    {
        if (items.Count == 0)
        {
            throw new ErrorDominio(
                "orden_compra_sin_items", "La orden de compra necesita al menos una línea.", 400);
        }
    }

    private async Task ExigirArticulosExistentesAsync(IReadOnlyList<LineaDeOrdenSolicitada> items, CancellationToken ct)
    {
        var idsArticulo = items.Select(i => i.IdArticulo).Distinct().ToList();
        if (idsArticulo.Count == 0)
        {
            return;
        }

        var existentes = await db.Articulos.Where(a => idsArticulo.Contains(a.Id)).Select(a => a.Id).ToListAsync(ct);
        var faltantes = idsArticulo.Except(existentes).ToList();
        if (faltantes.Count > 0)
        {
            throw new ErrorDominio("referencia_invalida", $"No existe el artículo {faltantes[0]}.", 400);
        }
    }

    private async Task ResolverProveedorAsync(int idProveedor, CancellationToken ct)
    {
        var existe = await db.Proveedores.AsNoTracking().AnyAsync(p => p.Id == idProveedor, ct);
        if (!existe)
        {
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant".
            throw ErrorDominio.NoEncontrado($"No existe el proveedor {idProveedor}.");
        }
    }

    private async Task ResolverPuntoVentaAsync(int idPuntoVenta, CancellationToken ct)
    {
        var existe = await db.PuntosVenta.AsNoTracking().AnyAsync(pv => pv.Id == idPuntoVenta, ct);
        if (!existe)
        {
            throw ErrorDominio.NoEncontrado($"No existe el punto de venta {idPuntoVenta}.");
        }
    }

    private async Task<OrdenDeCompraEscrita> ObtenerParaRespuestaAsync(int id, CancellationToken ct)
    {
        var orden = await db.OrdenesCompra.AsNoTracking().FirstAsync(o => o.Id == id, ct);
        var items = await db.ItemsOrdenCompra.AsNoTracking()
            .Where(i => i.IdOrdenCompra == id)
            .OrderBy(i => i.Orden)
            .ToListAsync(ct);

        return Proyectar(orden, items);
    }

    private static List<ItemOrdenCompra> MaterializarItems(
        int idOrdenCompra, int idTenant, IReadOnlyList<LineaDeOrdenSolicitada> items, DateTimeOffset momento)
    {
        var resultado = new List<ItemOrdenCompra>(items.Count);
        var orden = 1;

        foreach (var linea in items)
        {
            resultado.Add(new ItemOrdenCompra
            {
                IdTenant = idTenant,
                IdOrdenCompra = idOrdenCompra,
                Orden = orden++,
                IdArticulo = linea.IdArticulo,
                Descripcion = linea.Descripcion,
                CantidadPedida = linea.CantidadPedida,
                CostoUnitarioEstimado = linea.CostoUnitarioEstimado,
                CreatedAt = momento,
                UpdatedAt = momento
            });
        }

        return resultado;
    }

    private static string? NormalizarOpcional(string? valor)
    {
        var limpio = valor?.Trim();
        return string.IsNullOrEmpty(limpio) ? null : limpio;
    }

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            ?? throw new InvalidOperationException(
                "ServicioDeOrdenesDeCompra requiere un actor de tenant; GestionDeCatalogo no admite plataforma.");

    // Sin enmascarado por rol: solo lo usan las respuestas de escritura, que exigen GestionDeCatalogo (admin).
    private static OrdenDeCompraEscrita Proyectar(OrdenCompra orden, IReadOnlyList<ItemOrdenCompra> items) => new(
        orden.Id, orden.IdProveedor, orden.IdPuntoVenta, orden.Numero, orden.FechaEmision,
        orden.FechaEsperada, orden.Observaciones, orden.Estado,
        items
            .OrderBy(i => i.Orden)
            .Select(i => new ItemDeOrden(
                i.Orden, i.IdArticulo, i.Descripcion, i.CantidadPedida, i.CostoUnitarioEstimado))
            .ToList());
}
