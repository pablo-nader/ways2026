using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Logging;
using Ways.Application.Abstracciones;
using Ways.Application.Compras;
using Ways.Application.Stock;
using Ways.Domain.Articulos;
using Ways.Domain.Common;
using Ways.Domain.Composicion;
using Ways.Domain.Usuarios;
using static Ways.Application.Busqueda.BusquedaSinAcentos;

namespace Ways.Application.Composicion;

/// <summary>
/// Lectura y escritura de la receta de un artículo (doc 10 §3, "Artículos compuestos").
///
/// <para><b>Orden de locks de la escritura:</b> lock de recetas del tenant (las escrituras de recetas se serializan entre
/// sí: las reglas de anidamiento miran las recetas de otros), filas de los componentes <c>FOR SHARE</c> (chocan con quien
/// les cambia el costo, la unidad o los da de baja) y fila del compuesto <c>FOR UPDATE</c> (espera a los documentos de
/// stock en curso y a quien edita o agrupa el artículo). Todo lo que se valida se lee después.</para>
/// </summary>
public class ServicioDeComposicion(
    IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto, ILogger<ServicioDeComposicion>? log = null)
{
    private const int LimiteDeCandidatos = 50;

    /// <summary>"COMP" en ASCII: la mitad alta de la clave <c>bigint</c> del lock de recetas de un tenant.</summary>
    private const long PrefijoDeClave = 0x434F4D50;

    private bool PuedeVerCostos => contexto.Rol is RolConocido.Admin or RolConocido.Supervisor;

    public async Task<ComposicionDeArticulo> ObtenerAsync(int idArticulo, int? idPuntoVenta, CancellationToken ct = default)
    {
        await ExigirArticuloAsync(idArticulo, ct);
        var idSucursal = await ResolverSucursalAsync(idPuntoVenta, ct);

        return await LeerAsync(idArticulo, idSucursal, ct);
    }

    public async Task<IReadOnlyList<CandidatoAComponente>> BuscarCandidatosAsync(
        int idArticulo, string? busqueda, int? idPuntoVenta, int? limite, CancellationToken ct = default)
    {
        var unidadDelCompuesto = await db.Articulos
            .Where(a => a.Id == idArticulo)
            .Select(a => (UnidadVenta?)a.UnidadVenta)
            .FirstOrDefaultAsync(ct)
            ?? throw ArticuloInexistente(idArticulo);

        return await CandidatosAsync(idArticulo, unidadDelCompuesto, busqueda, idPuntoVenta, limite, ct);
    }

    /// <summary>Los candidatos de un artículo que todavía no existe, que se va a vender en <paramref name="unidadDelCompuesto"/>.</summary>
    public Task<IReadOnlyList<CandidatoAComponente>> BuscarCandidatosDeAltaAsync(
        UnidadVenta unidadDelCompuesto, string? busqueda, int? idPuntoVenta, int? limite, CancellationToken ct = default) =>
        CandidatosAsync(null, unidadDelCompuesto, busqueda, idPuntoVenta, limite, ct);

    private async Task<IReadOnlyList<CandidatoAComponente>> CandidatosAsync(
        int? idExcluido, UnidadVenta unidadDelCompuesto, string? busqueda, int? idPuntoVenta, int? limite, CancellationToken ct)
    {
        var idSucursal = await ResolverSucursalAsync(idPuntoVenta, ct);

        var consulta = db.Articulos.Where(a =>
            a.EsProducto && a.UnidadVenta != UnidadVenta.Importe
            && !db.ArticulosComponentes.Any(c => c.IdArticulo == a.Id));

        if (idExcluido is { } excluido)
        {
            consulta = consulta.Where(a => a.Id != excluido);
        }

        if (unidadDelCompuesto == UnidadVenta.Peso)
        {
            consulta = consulta.Where(a => a.UnidadVenta == UnidadVenta.Peso);
        }

        var termino = busqueda?.Trim();
        if (!string.IsNullOrEmpty(termino))
        {
            var patron = PatronDeContiene(termino);
            consulta = consulta.Where(a =>
                Coincide(a.Nombre, patron) ||
                Coincide(a.CodigoInterno, patron) ||
                db.CodigosBarra.Any(c => c.IdArticulo == a.Id && Coincide(c.Codigo, patron)));
        }

        var candidatos = await consulta
            .OrderBy(a => a.Nombre)
            .ThenBy(a => a.Id)
            .Take(Math.Clamp(limite ?? 20, 1, LimiteDeCandidatos))
            .Select(a => new { a.Id, a.CodigoInterno, a.Nombre, a.UnidadVenta, a.Activo, a.CostoNominal })
            .ToListAsync(ct);

        var stock = await LeerStockAsync(idSucursal, [.. candidatos.Select(c => c.Id)], ct);

        return
        [
            .. candidatos.Select(c => new CandidatoAComponente(
                c.Id, c.CodigoInterno, c.Nombre, c.UnidadVenta, c.Activo, PuedeVerCostos ? c.CostoNominal : null,
                idSucursal is null ? null : stock.GetValueOrDefault(c.Id)))
        ];
    }

    public async Task<ComposicionDeArticulo> GuardarAsync(
        int idArticulo, GuardadoDeComposicion datos, int? idPuntoVenta, CancellationToken ct = default)
    {
        await ExigirArticuloAsync(idArticulo, ct);
        var idTenant = contexto.IdTenant
            ?? throw new InvalidOperationException("ServicioDeComposicion requiere un actor de tenant.");
        var idSucursal = await ResolverSucursalAsync(idPuntoVenta, ct);

        // Sin ninguna de las dos listas (cuerpo vacío o campos mal escritos) no se interpreta como "quitar la receta".
        if (datos.Componentes is null && datos.Conceptos is null)
        {
            throw new ErrorDominio("solicitud_invalida", "La receta tiene que indicar componentes o conceptos.", 400);
        }

        var componentes = datos.Componentes ?? [];
        var conceptos = datos.Conceptos ?? [];
        if (componentes.Any(c => c is null) || conceptos.Any(c => c is null))
        {
            throw new ErrorDominio("solicitud_invalida", "La receta tiene un renglón vacío.", 400);
        }

        var momento = reloj.Ahora;
        var escribio = false;

        await FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db).ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            await BloquearAsync(idTenant, idArticulo, componentes, ct);

            var articulo = await db.Articulos.FirstOrDefaultAsync(a => a.Id == idArticulo, ct)
                ?? throw ArticuloInexistente(idArticulo);
            var recetaActual = await db.ArticulosComponentes.Where(c => c.IdArticulo == idArticulo).ToListAsync(ct);

            if (componentes.Count == 0 && conceptos.Count == 0)
            {
                if (recetaActual.Count > 0)
                {
                    await QuitarRecetaAsync(articulo, recetaActual, momento, ct);
                    escribio = true;
                }
            }
            else
            {
                await ReemplazarRecetaAsync(articulo, recetaActual, componentes, conceptos, idTenant, momento, ct);
                escribio = true;
            }

            await transaccion.CommitAsync(ct);
        });

        if (escribio)
        {
            await PropagadorDeCostoAOrdenesDeCompra.PropagarSinFallarAsync(db, idTenant, [idArticulo], momento, log, ct);
        }

        return await LeerAsync(idArticulo, idSucursal, ct);
    }

    private async Task BloquearAsync(
        int idTenant, int idArticulo, IReadOnlyList<ComponenteSolicitado> componentes, CancellationToken ct)
    {
        var conexion = db.Database.GetDbConnection();
        var transaccion = db.Database.CurrentTransaction!.GetDbTransaction();

        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText = "SELECT pg_advisory_xact_lock($1)";
        ParametrosDeComando.Agregar(comando, (PrefijoDeClave << 32) | unchecked((uint)idTenant));
        await comando.ExecuteNonQueryAsync(ct);

        await using var deComponentes = conexion.CreateCommand();
        deComponentes.Transaction = transaccion;
        deComponentes.CommandText =
            "SELECT id_articulo FROM articulos WHERE id_articulo = ANY($1) ORDER BY id_articulo FOR SHARE";
        ParametrosDeComando.Agregar(deComponentes, componentes.Select(c => c.IdArticulo).Distinct().ToArray());
        await deComponentes.ExecuteNonQueryAsync(ct);

        await using var delCompuesto = conexion.CreateCommand();
        delCompuesto.Transaction = transaccion;
        delCompuesto.CommandText = "SELECT id_articulo FROM articulos WHERE id_articulo = $1 FOR UPDATE";
        ParametrosDeComando.Agregar(delCompuesto, idArticulo);
        await delCompuesto.ExecuteNonQueryAsync(ct);
    }

    private async Task ReemplazarRecetaAsync(
        Articulo articulo, IReadOnlyList<ArticuloComponente> recetaActual, IReadOnlyList<ComponenteSolicitado> componentes,
        IReadOnlyList<ConceptoSolicitado> conceptos, int idTenant, DateTimeOffset momento, CancellationToken ct)
    {
        var ids = componentes.Select(c => c.IdArticulo).Distinct().ToList();
        var articulos = await db.Articulos.Where(a => ids.Contains(a.Id)).ToDictionaryAsync(a => a.Id, ct);

        var faltantes = ids.Where(id => !articulos.ContainsKey(id)).ToList();
        if (faltantes.Count > 0)
        {
            throw new ErrorDominio("referencia_invalida", $"No existe el artículo {faltantes[0]}.", 400);
        }

        var compuestos = await ConsultasDeComposicion.CompuestosEntreAsync(db, ids, ct);
        var esComponente = await db.ArticulosComponentes.AnyAsync(c => c.IdComponente == articulo.Id, ct);

        ReglaDeComposicion.ExigirAtributosDeCompuesto(articulo.UnidadVenta, articulo.ControlaLote);
        ReglaDeComposicion.ValidarReceta(
            articulo.Id, articulo.UnidadVenta, esComponente,
            [.. componentes.Select(c => new ComponenteDeReceta(
                c.IdArticulo, articulos[c.IdArticulo].UnidadVenta, articulos[c.IdArticulo].EsProducto,
                compuestos.Contains(c.IdArticulo), c.Cantidad))],
            [.. conceptos.Select(c => new ConceptoDeReceta(c.Nombre, c.Cantidad, c.CostoUnitario))]);
        ReglaDeComposicion.ExigirCostoRepresentable(
        [
            .. componentes.Select(c => (c.Cantidad, articulos[c.IdArticulo].CostoNominal)),
            .. conceptos.Select(c => (c.Cantidad, (decimal?)c.CostoUnitario))
        ]);

        if (recetaActual.Count == 0)
        {
            await ExigirConvertibleAsync(articulo, ct);

            // El costo pasa a ser calculado: lo cargado a mano deja de existir.
            articulo.CostoLista = null;
            articulo.DescuentoProveedor = 0m;
            articulo.ImpuestoInterno = 0m;
            articulo.UpdatedAt = momento;
        }

        db.ArticulosComponentes.RemoveRange(recetaActual);
        await db.SaveChangesAsync(ct);

        db.ArticulosComponentes.AddRange(componentes.Select(c => new ArticuloComponente
        {
            IdTenant = idTenant, IdArticulo = articulo.Id, IdComponente = c.IdArticulo, Cantidad = c.Cantidad
        }));
        db.ArticulosComponentes.AddRange(conceptos.Select(c => new ArticuloComponente
        {
            IdTenant = idTenant, IdArticulo = articulo.Id, Concepto = c.Nombre!.Trim(), CostoUnitario = c.CostoUnitario,
            Cantidad = c.Cantidad
        }));
        await db.SaveChangesAsync(ct);

        await EscritorDeStock.LimpiarUmbralesAsync(
            db.Database.GetDbConnection(), db.Database.CurrentTransaction!.GetDbTransaction(), idTenant, articulo.Id, ct);

        await RecalculadorDeCostoDeCompuestos.RecalcularCompuestosAsync(db, idTenant, [articulo.Id], momento, ct);
    }

    private async Task ExigirConvertibleAsync(Articulo articulo, CancellationToken ct)
    {
        if (articulo.IdFamilia is not null)
        {
            throw ErrorDominio.Conflicto(
                ConsultasDeComposicion.CodigoCompuestoEnFamilia,
                "Un artículo de una familia no puede ser compuesto.");
        }

        if (await db.Stock.AnyAsync(s => s.IdArticulo == articulo.Id && s.Cantidad != 0m, ct)
            || await db.StockLotes.AnyAsync(s => s.IdArticulo == articulo.Id && s.Cantidad != 0m, ct))
        {
            throw ErrorDominio.Conflicto(
                "compuesto_con_stock",
                "El artículo tiene stock: dejalo en cero antes de convertirlo en compuesto.");
        }
    }

    /// <summary>El último costo calculado queda como costo de lista, por unidad y con IVA incluido.</summary>
    private async Task QuitarRecetaAsync(
        Articulo articulo, IReadOnlyList<ArticuloComponente> receta, DateTimeOffset momento, CancellationToken ct)
    {
        articulo.CostoLista = articulo.CostoNominal;
        articulo.CostoListaPor = CostoListaPor.Unidad;
        articulo.CostoListaIncluyeIva = true;
        articulo.DescuentoProveedor = 0m;
        articulo.ImpuestoInterno = 0m;
        articulo.UpdatedAt = momento;

        db.ArticulosComponentes.RemoveRange(receta);
        await db.SaveChangesAsync(ct);
        await RecalculadorDeCostoDeCompuestos.RecalcularCompuestosAsync(db, articulo.IdTenant, [articulo.Id], momento, ct);
    }

    private async Task<ComposicionDeArticulo> LeerAsync(int idArticulo, int? idSucursal, CancellationToken ct)
    {
        var renglones = await db.ArticulosComponentes
            .AsNoTracking()
            .Where(c => c.IdArticulo == idArticulo)
            .OrderBy(c => c.Id)
            .ToListAsync(ct);
        var ids = renglones.Where(r => r.IdComponente is not null).Select(r => r.IdComponente!.Value).ToList();
        var articulos = await db.Articulos.AsNoTracking().Where(a => ids.Contains(a.Id)).ToDictionaryAsync(a => a.Id, ct);
        var stock = await LeerStockAsync(idSucursal, ids, ct);
        var verCostos = PuedeVerCostos;

        var componentes = new List<ComponenteDeComposicion>();
        var conceptos = new List<ConceptoDeComposicion>();
        var costos = new List<(decimal, decimal?)>();
        var disponibles = new List<(decimal, decimal)>();

        foreach (var renglon in renglones)
        {
            var articulo = renglon.IdComponente is { } idComponente ? articulos[idComponente] : null;
            var costoUnitario = articulo is null ? renglon.CostoUnitario : articulo.CostoNominal;
            var costo = costoUnitario is { } unitario
                ? Math.Round(renglon.Cantidad * unitario, 2, MidpointRounding.AwayFromZero)
                : (decimal?)null;
            costos.Add((renglon.Cantidad, costoUnitario));

            if (articulo is null)
            {
                conceptos.Add(new ConceptoDeComposicion(
                    renglon.Concepto!, renglon.Cantidad, verCostos ? costoUnitario : null, verCostos ? costo : null));
                continue;
            }

            decimal? delComponente = idSucursal is null ? null : stock.GetValueOrDefault(articulo.Id);
            if (delComponente is { } cantidadEnStock)
            {
                disponibles.Add((renglon.Cantidad, cantidadEnStock));
            }

            componentes.Add(new ComponenteDeComposicion(
                articulo.Id, articulo.CodigoInterno, articulo.Nombre, articulo.UnidadVenta, articulo.Activo, renglon.Cantidad,
                verCostos ? costoUnitario : null, verCostos ? costo : null, delComponente,
                delComponente is { } s ? ReglaDeComposicion.AlcanzaPara([(renglon.Cantidad, s)]) : null));
        }

        return new ComposicionDeArticulo(
            idArticulo, renglones.Count > 0, componentes, conceptos,
            verCostos ? ReglaDeComposicion.CostoCalculado(costos) : null,
            idSucursal is null || componentes.Count == 0 ? null : ReglaDeComposicion.AlcanzaPara(disponibles));
    }

    private async Task<Dictionary<int, decimal>> LeerStockAsync(int? idSucursal, List<int> ids, CancellationToken ct) =>
        idSucursal is not { } sucursal || ids.Count == 0
            ? []
            : await db.Stock
                .Where(s => s.IdSucursal == sucursal && ids.Contains(s.IdArticulo))
                .ToDictionaryAsync(s => s.IdArticulo, s => s.Cantidad, ct);

    private async Task<int?> ResolverSucursalAsync(int? idPuntoVenta, CancellationToken ct) =>
        idPuntoVenta is not { } id
            ? null
            : await db.PuntosVenta.Where(pv => pv.Id == id).Select(pv => (int?)pv.IdSucursal).FirstOrDefaultAsync(ct)
                ?? throw new ErrorDominio("referencia_invalida", $"No existe el punto de venta {id}.", 400);

    private async Task ExigirArticuloAsync(int idArticulo, CancellationToken ct)
    {
        if (!await db.Articulos.AnyAsync(a => a.Id == idArticulo, ct))
        {
            throw ArticuloInexistente(idArticulo);
        }
    }

    private static ErrorDominio ArticuloInexistente(int idArticulo) =>
        ErrorDominio.NoEncontrado($"No existe el artículo {idArticulo}.");
}
