using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Stock;
using Ways.Application.Ventas;
using Ways.Domain.Composicion;
using Ways.Domain.Stock;
using Ways.Domain.Ventas;

namespace Ways.Application.Composicion;

/// <summary>Una línea de un documento que mueve stock. <see cref="Cantidad"/> es la de la línea.</summary>
public readonly record struct LineaConArticulo(int Indice, int IdArticulo, decimal Cantidad);

/// <summary>Lo que una línea de un compuesto consume o repone de un componente, siempre en positivo.</summary>
public readonly record struct ConsumoDeLinea(int Indice, int IdArticulo, int? IdLote, decimal Cantidad);

/// <summary>Una línea de una nota de crédito con el item de la venta del que salen sus unidades (positivas).</summary>
public readonly record struct LineaQueDevuelve(int Indice, int IdItemDeOrigen, decimal Unidades, decimal UnidadesVendidas);

public sealed record ConsumosDelDocumento(int IdSucursal, IReadOnlyList<ConsumoDeLinea> Consumos)
{
    /// <summary>Las líneas que mueven sus componentes en lugar de su propio artículo.</summary>
    public IReadOnlySet<int> LineasCompuestas { get; } = Consumos.Select(c => c.Indice).ToHashSet();

    /// <summary>El consumo del documento sumado por artículo y lote: una fila de stock se escribe una vez.</summary>
    public IEnumerable<(int IdArticulo, int? IdLote, decimal Cantidad)> Sumados() =>
        Consumos
            .GroupBy(c => (c.IdArticulo, c.IdLote))
            .Select(g => (g.Key.IdArticulo, g.Key.IdLote, g.Sum(c => c.Cantidad)))
            .Where(s => s.Item3 != 0m);
}

/// <summary>
/// El stock que mueven las líneas de un artículo compuesto, para los documentos que venden (ventas y remitos). Todo corre
/// en la transacción del llamador; la receta se lee en un statement posterior a un lock <c>FOR KEY SHARE</c> (o más
/// fuerte) sobre la fila de cada artículo de las líneas, que choca con el <c>FOR UPDATE</c> de quien escribe una receta.
/// Ese lock lo toma la FK al insertar las líneas; quien no las inserta usa <see cref="BloquearArticulosAsync"/>.
/// </summary>
public static class ConsumoDeCompuestos
{
    private readonly record struct Componente(int IdArticulo, decimal Cantidad, bool ControlaLote);

    public static async Task BloquearArticulosAsync(
        DbConnection conexion, DbTransaction? transaccion, IReadOnlyCollection<int> idsArticulo, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT id_articulo FROM articulos WHERE id_articulo = ANY($1) ORDER BY id_articulo FOR KEY SHARE";
        ParametrosDeComando.Agregar(comando, idsArticulo.Distinct().ToArray());
        await comando.ExecuteNonQueryAsync(ct);
    }

    /// <summary>La sucursal de la caja (con el mismo <c>FOR SHARE</c> que
    /// <see cref="EscritorDeStock.ResolverSucursalAsync"/>) y, en el mismo statement, lo que consumen las líneas de
    /// artículos compuestos según la receta vigente. <paramref name="lotesHabilitado"/> solo se pregunta si algún
    /// componente controla lote.</summary>
    public static async Task<ConsumosDelDocumento> ConsumirAsync(
        ServicioDeLotes servicioDeLotes, DbConnection conexion, DbTransaction? transaccion, int idTenant, int idPuntoVenta,
        IReadOnlyList<LineaConArticulo> lineas, Func<Task<bool>> lotesHabilitado, DateTimeOffset momento,
        CancellationToken ct)
    {
        var (idSucursal, recetas) = await LeerSucursalYRecetasAsync(
            conexion, transaccion, idPuntoVenta, [.. lineas.Select(l => l.IdArticulo).Distinct()], ct);

        if (recetas.Count == 0)
        {
            return new ConsumosDelDocumento(idSucursal, []);
        }

        var lotes = await ElegirLotesAsync(
            servicioDeLotes, conexion, transaccion, idTenant, idPuntoVenta,
            [.. recetas.Values.SelectMany(r => r).Where(c => c.ControlaLote).Select(c => c.IdArticulo).Distinct().Order()],
            lotesHabilitado, momento, ct);

        var consumos = new List<ConsumoDeLinea>();

        foreach (var linea in lineas)
        {
            if (!recetas.TryGetValue(linea.IdArticulo, out var receta))
            {
                continue;
            }

            consumos.AddRange(receta.Select(componente => new ConsumoDeLinea(
                linea.Indice, componente.IdArticulo,
                lotes.TryGetValue(componente.IdArticulo, out var idLote) ? idLote : null,
                ReglaDeConsumo.DeLaLinea(componente.Cantidad, linea.Cantidad))));
        }

        return new ConsumosDelDocumento(idSucursal, consumos);
    }

    /// <summary>La sucursal de la caja y lo que repone una nota de crédito de las líneas cuyo item de origen consumió
    /// componentes: sale de lo que ese item consumió, nunca de la receta vigente. Exige el ticket de origen bloqueado, que
    /// deja estable lo que repusieron las notas anteriores.</summary>
    public static async Task<ConsumosDelDocumento> ReponerAsync(
        IWaysDbContext db, DbConnection conexion, DbTransaction? transaccion, int idTenant, int idPuntoVenta, int idTicket,
        int idNotaDeCredito, IReadOnlyList<LineaQueDevuelve> lineas, DateTimeOffset momento, CancellationToken ct)
    {
        var idsOrigen = lineas.Select(l => l.IdItemDeOrigen).Distinct().ToArray();
        var (idSucursal, consumidos) = await LeerSucursalYConsumosAsync(conexion, transaccion, idPuntoVenta, idsOrigen, ct);

        if (consumidos.Count == 0)
        {
            return new ConsumosDelDocumento(idSucursal, []);
        }

        var anteriores = await (
                from i in db.ItemsComprobanteVenta
                join c in db.ComprobantesVenta.SinEspejosFiscales() on i.IdComprobanteVenta equals c.Id
                where c.IdComprobanteAsociado == idTicket && c.Id != idNotaDeCredito
                    && c.Estado == EstadoComprobante.Emitido && i.Cantidad < 0m
                    && i.IdItemComprobanteVentaOrigen != null && idsOrigen.Contains(i.IdItemComprobanteVentaOrigen.Value)
                select new { i.Id, IdOrigen = i.IdItemComprobanteVentaOrigen!.Value, i.Cantidad })
            .ToListAsync(ct);

        var idsAnteriores = anteriores.Select(a => a.Id).ToList();
        var repuestos = idsAnteriores.Count == 0
            ? []
            : await db.ItemsComprobanteVentaConsumos
                .Where(c => idsAnteriores.Contains(c.IdItemComprobanteVenta))
                .Select(c => new { c.IdItemComprobanteVenta, c.IdArticulo, c.Cantidad })
                .ToListAsync(ct);

        var origenDeItem = anteriores.ToDictionary(a => a.Id, a => a.IdOrigen);
        var devueltas = anteriores.GroupBy(a => a.IdOrigen).ToDictionary(g => g.Key, g => -g.Sum(a => a.Cantidad));
        var repuesto = repuestos
            .GroupBy(r => (IdOrigen: origenDeItem[r.IdItemComprobanteVenta], r.IdArticulo))
            .ToDictionary(g => g.Key, g => g.Sum(r => r.Cantidad));

        var lotesVivos = await LeerLotesVivosAsync(db, [.. consumidos.Where(c => c.IdLote is not null).Select(c => c.IdLote!.Value)], ct);
        var porOrigen = consumidos.ToLookup(c => c.IdItem);
        var consumos = new List<ConsumoDeLinea>();

        foreach (var linea in lineas)
        {
            var devueltasAntes = devueltas.GetValueOrDefault(linea.IdItemDeOrigen);

            foreach (var consumido in porOrigen[linea.IdItemDeOrigen])
            {
                var clave = (linea.IdItemDeOrigen, consumido.IdArticulo);
                var cantidad = ReglaDeConsumo.AReponer(
                    consumido.Cantidad, linea.UnidadesVendidas, devueltasAntes, linea.Unidades,
                    repuesto.GetValueOrDefault(clave));
                repuesto[clave] = repuesto.GetValueOrDefault(clave) + cantidad;

                var idLote = consumido.IdLote;
                if (idLote is { } deOrigen && !lotesVivos.Contains(deOrigen))
                {
                    // El lote se dio de baja después de la venta: la mercadería vuelve al lote sin identificar.
                    idLote = await ServicioDeLotes.ResolverSinIdentificarAsync(
                        conexion, transaccion, idTenant, consumido.IdArticulo, momento, ct);
                }

                consumos.Add(new ConsumoDeLinea(linea.Indice, consumido.IdArticulo, idLote, cantidad));
            }

            devueltas[linea.IdItemDeOrigen] = devueltasAntes + linea.Unidades;
        }

        return new ConsumosDelDocumento(idSucursal, consumos);
    }

    private static async Task<HashSet<int>> LeerLotesVivosAsync(IWaysDbContext db, List<int> idsLote, CancellationToken ct) =>
        idsLote.Count == 0
            ? []
            : [.. await db.Lotes.Where(l => idsLote.Contains(l.Id)).Select(l => l.Id).ToListAsync(ct)];

    /// <summary>Un lote por componente para todo el documento, el primero por vencer con saldo; sin ninguno, el lote sin
    /// identificar. Los componentes llegan ascendentes: dos documentos crean esos lotes en el mismo orden.</summary>
    private static async Task<IReadOnlyDictionary<int, int>> ElegirLotesAsync(
        ServicioDeLotes servicioDeLotes, DbConnection conexion, DbTransaction? transaccion, int idTenant, int idPuntoVenta,
        IReadOnlyList<int> idsArticulo, Func<Task<bool>> lotesHabilitado, DateTimeOffset momento, CancellationToken ct)
    {
        var elegidos = new Dictionary<int, int>();

        if (idsArticulo.Count == 0 || !ReglaDeLotes.ControlEfectivo(true, await lotesHabilitado()))
        {
            return elegidos;
        }

        var saldos = (await servicioDeLotes.LeerSaldosAsync(idPuntoVenta, idsArticulo, [], ct)).ToLookup(s => s.IdArticulo);
        var hoy = DateOnly.FromDateTime(momento.UtcDateTime);

        foreach (var idArticulo in idsArticulo)
        {
            elegidos[idArticulo] = ReglaDeLotes.ElegirFefo([.. saldos[idArticulo]], hoy) is { } elegido
                ? elegido.IdLote
                : await ServicioDeLotes.ResolverSinIdentificarAsync(
                    conexion, transaccion, idTenant, idArticulo, momento, ct);
        }

        return elegidos;
    }

    private static async Task<(int IdSucursal, Dictionary<int, List<Componente>> Recetas)> LeerSucursalYRecetasAsync(
        DbConnection conexion, DbTransaction? transaccion, int idPuntoVenta, int[] idsArticulo, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT pv.id_sucursal, c.id_articulo, c.id_componente, c.cantidad, a.controla_lote " +
            "FROM puntos_venta pv " +
            "LEFT JOIN articulos_componentes c " +
            "  ON c.id_tenant = pv.id_tenant AND c.id_articulo = ANY($2) AND c.id_componente IS NOT NULL " +
            "LEFT JOIN articulos a ON a.id_articulo = c.id_componente AND a.id_tenant = c.id_tenant " +
            "WHERE pv.id_punto_venta = $1 " +
            "ORDER BY c.id_articulo, c.id_componente " +
            "FOR SHARE OF pv";
        ParametrosDeComando.Agregar(comando, idPuntoVenta);
        ParametrosDeComando.Agregar(comando, idsArticulo);

        int? idSucursal = null;
        var recetas = new Dictionary<int, List<Componente>>();

        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            idSucursal = lector.GetInt32(0);

            if (await lector.IsDBNullAsync(1, ct))
            {
                continue;
            }

            var idCompuesto = lector.GetInt32(1);
            if (!recetas.TryGetValue(idCompuesto, out var receta))
            {
                recetas[idCompuesto] = receta = [];
            }

            receta.Add(new Componente(lector.GetInt32(2), lector.GetDecimal(3), lector.GetBoolean(4)));
        }

        return (idSucursal ?? throw PuntoDeVentaInvisible(idPuntoVenta), recetas);
    }

    private static async Task<(int IdSucursal, List<(int IdItem, int IdArticulo, int? IdLote, decimal Cantidad)> Consumos)>
        LeerSucursalYConsumosAsync(
            DbConnection conexion, DbTransaction? transaccion, int idPuntoVenta, int[] idsItem, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT pv.id_sucursal, c.id_item_comprobante_venta, c.id_articulo, c.id_lote, c.cantidad " +
            "FROM puntos_venta pv " +
            "LEFT JOIN items_comprobante_venta_consumos c " +
            "  ON c.id_tenant = pv.id_tenant AND c.id_item_comprobante_venta = ANY($2) " +
            "WHERE pv.id_punto_venta = $1 " +
            "ORDER BY c.id_item_comprobante_venta, c.id_articulo " +
            "FOR SHARE OF pv";
        ParametrosDeComando.Agregar(comando, idPuntoVenta);
        ParametrosDeComando.Agregar(comando, idsItem);

        int? idSucursal = null;
        var consumos = new List<(int, int, int?, decimal)>();

        await using var lector = await comando.ExecuteReaderAsync(ct);
        while (await lector.ReadAsync(ct))
        {
            idSucursal = lector.GetInt32(0);

            if (await lector.IsDBNullAsync(1, ct))
            {
                continue;
            }

            consumos.Add((
                lector.GetInt32(1), lector.GetInt32(2),
                await lector.IsDBNullAsync(3, ct) ? null : lector.GetInt32(3), lector.GetDecimal(4)));
        }

        return (idSucursal ?? throw PuntoDeVentaInvisible(idPuntoVenta), consumos);
    }

    private static InvalidOperationException PuntoDeVentaInvisible(int idPuntoVenta) =>
        new($"El punto de venta {idPuntoVenta} no existe o no es visible.");
}
