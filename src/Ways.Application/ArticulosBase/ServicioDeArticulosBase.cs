using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Articulos;
using Ways.Application.Bajas;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;

namespace Ways.Application.ArticulosBase;

/// <summary>
/// ABM de artículos base (doc 10 §3). Las tres escrituras corren sin reintento (<c>ef-retry-safe-writes</c>, forma (b)).
/// La edición toma <see cref="LockDeNombresDeArticulos"/> exclusivo como primera sentencia —ningún alta ni edición de
/// artículos puede estar a mitad de camino—, bloquea la base, y escribe en la misma transacción la copia de producto,
/// marca y variante de sus artículos y sus nombres automáticos.
/// </summary>
public class ServicioDeArticulosBase(IWaysDbContext db, IRelojDelSistema reloj, GuardaDeReferencias guarda)
{
    private static readonly StringComparer PorNombre =
        StringComparer.Create(CultureInfo.InvariantCulture, ignoreCase: true);

    public async Task<IReadOnlyList<ArticuloBaseListado>> ListarAsync(CancellationToken ct = default)
    {
        var bases = await db.ArticulosBase.AsNoTracking().ToListAsync(ct);
        var listado = await ProyectarAsync(bases, ct);

        return [.. listado.OrderBy(b => b.Nombre, PorNombre).ThenBy(b => b.Id)];
    }

    public async Task<ArticuloBaseDetalle> ObtenerAsync(int id, CancellationToken ct = default)
    {
        var articuloBase = await db.ArticulosBase.AsNoTracking().FirstOrDefaultAsync(b => b.Id == id, ct)
            ?? throw NoExiste(id);
        var b = (await ProyectarAsync([articuloBase], ct))[0];

        var articulos = await db.Articulos
            .Where(a => a.IdArticuloBase == id)
            .OrderBy(a => a.Nombre).ThenBy(a => a.Id)
            .Select(a => new ArticuloDeBase(a.Id, a.Nombre, a.NombrePersonalizado))
            .ToListAsync(ct);

        return new ArticuloBaseDetalle(
            b.Id, b.Nombre, b.IdProducto, b.Producto, b.IdMarca, b.Marca, b.IdVariante, b.Variante,
            articulos.Count, articulos);
    }

    public async Task<ArticuloBaseDetalle> CrearAsync(AltaArticuloBase datos, CancellationToken ct = default)
    {
        ExigirAlgunDato(datos.IdProducto, datos.IdMarca, datos.IdVariante);

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        var id = await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            await ExigirReferenciasAsync(datos.IdProducto, datos.IdMarca, datos.IdVariante, ct);
            await ExigirCombinacionDisponibleAsync(datos.IdProducto, datos.IdMarca, datos.IdVariante, excluirId: null, ct);

            var ahora = reloj.Ahora;
            var articuloBase = new ArticuloBase
            {
                IdProducto = datos.IdProducto,
                IdMarca = datos.IdMarca,
                IdVariante = datos.IdVariante,
                CreatedAt = ahora,
                UpdatedAt = ahora
            };

            db.ArticulosBase.Add(articuloBase);
            await db.SaveChangesAsync(ct);
            await transaccion.CommitAsync(ct);

            return articuloBase.Id;
        });

        return await ObtenerAsync(id, ct);
    }

    public async Task<ArticuloBaseDetalle> ActualizarAsync(
        int id, EdicionArticuloBase datos, CancellationToken ct = default)
    {
        // 404 antes de validar el pedido; de paso da el tenant de la fila, inmutable, que es la clave del lock.
        var idTenant = await db.ArticulosBase.Where(b => b.Id == id).Select(b => (int?)b.IdTenant).FirstOrDefaultAsync(ct)
            ?? throw NoExiste(id);

        ExigirAlgunDato(datos.IdProducto, datos.IdMarca, datos.IdVariante);
        var idsAQuitar = datos.IdsArticulosAQuitar?.ToHashSet() ?? [];

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);
            await LockDeNombresDeArticulos.TomarExclusivoAsync(db, idTenant, ct);
            await guarda.BloquearFilaAsync<ArticuloBase>(id, ct);

            var articuloBase = await db.ArticulosBase.FirstOrDefaultAsync(b => b.Id == id, ct) ?? throw NoExiste(id);

            await ExigirReferenciasAsync(datos.IdProducto, datos.IdMarca, datos.IdVariante, ct);
            await ExigirCombinacionDisponibleAsync(datos.IdProducto, datos.IdMarca, datos.IdVariante, id, ct);

            var ids = await db.Articulos.Where(a => a.IdArticuloBase == id).Select(a => a.Id).ToListAsync(ct);
            var articulos = await NombresAutomaticos.BloquearYLeerAsync(db, ids, ct);

            if (idsAQuitar.Except(articulos.Select(a => a.Id)).Any())
            {
                throw new ErrorDominio(
                    "referencia_invalida", "Alguno de los artículos a quitar no es de este artículo base.", 400);
            }

            var ahora = reloj.Ahora;
            articuloBase.IdProducto = datos.IdProducto;
            articuloBase.IdMarca = datos.IdMarca;
            articuloBase.IdVariante = datos.IdVariante;
            articuloBase.UpdatedAt = ahora;

            List<Articulo> automaticos = [];

            foreach (var articulo in articulos)
            {
                if (idsAQuitar.Contains(articulo.Id))
                {
                    articulo.IdArticuloBase = null;
                    articulo.UpdatedAt = ahora;
                    continue;
                }

                if (articulo.IdProducto != datos.IdProducto || articulo.IdMarca != datos.IdMarca ||
                    articulo.IdVariante != datos.IdVariante)
                {
                    articulo.IdProducto = datos.IdProducto;
                    articulo.IdMarca = datos.IdMarca;
                    articulo.IdVariante = datos.IdVariante;
                    articulo.UpdatedAt = ahora;
                }

                if (!articulo.NombrePersonalizado)
                {
                    automaticos.Add(articulo);
                }
            }

            await NombresAutomaticos.AplicarAsync(db, automaticos, ahora, ct);
            await db.SaveChangesAsync(ct);
            await transaccion.CommitAsync(ct);
        });

        return await ObtenerAsync(id, ct);
    }

    /// <summary>Baja lógica, solo sin artículos vivos (<c>409 articulo_base_en_uso</c>). El lock de la fila se toma antes de
    /// leerla: un alta o edición de artículo que la esté eligiendo espera y la encuentra dada de baja.</summary>
    public async Task EliminarAsync(int id, CancellationToken ct = default)
    {
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            await guarda.BloquearFilaAsync<ArticuloBase>(id, ct);
            var articuloBase = await db.ArticulosBase.FirstOrDefaultAsync(b => b.Id == id, ct) ?? throw NoExiste(id);

            await guarda.ExigirSinReferenciasAsync(articuloBase, "articulo_base_en_uso", "el artículo base", null, ct);

            var ahora = reloj.Ahora;
            articuloBase.DeletedAt = ahora;
            articuloBase.UpdatedAt = ahora;

            await db.SaveChangesAsync(ct);
            await transaccion.CommitAsync(ct);
        });
    }

    private async Task<IReadOnlyList<ArticuloBaseListado>> ProyectarAsync(
        IReadOnlyList<ArticuloBase> bases, CancellationToken ct)
    {
        var idsBase = bases.Select(b => (int?)b.Id).ToList();
        var idsProducto = bases.Select(b => b.IdProducto).OfType<int>().Distinct().ToList();
        var idsMarca = bases.Select(b => b.IdMarca).OfType<int>().Distinct().ToList();
        var idsVariante = bases.Select(b => b.IdVariante).OfType<int>().Distinct().ToList();

        var productos = await db.Productos.Where(x => idsProducto.Contains(x.Id))
            .ToDictionaryAsync(x => x.Id, x => x.Nombre, ct);
        var marcas = await db.Marcas.Where(x => idsMarca.Contains(x.Id)).ToDictionaryAsync(x => x.Id, x => x.Nombre, ct);
        var variantes = await db.Variantes.Where(x => idsVariante.Contains(x.Id))
            .ToDictionaryAsync(x => x.Id, x => x.Nombre, ct);
        var cantidades = await db.Articulos
            .Where(a => idsBase.Contains(a.IdArticuloBase))
            .GroupBy(a => a.IdArticuloBase!.Value)
            .Select(g => new { Id = g.Key, Cantidad = g.Count() })
            .ToDictionaryAsync(x => x.Id, x => x.Cantidad, ct);

        return
        [
            .. bases.Select(b =>
            {
                var (idProducto, producto) = Visible(b.IdProducto, productos);
                var (idMarca, marca) = Visible(b.IdMarca, marcas);
                var (idVariante, variante) = Visible(b.IdVariante, variantes);

                return new ArticuloBaseListado(
                    b.Id, NombreDeArticulo.Componer(producto, marca, variante, null, null, null),
                    idProducto, producto, idMarca, marca, idVariante, variante, cantidades.GetValueOrDefault(b.Id));
            })
        ];
    }

    private static (int? Id, string? Nombre) Visible(int? id, Dictionary<int, string> nombres) =>
        id is { } valor && nombres.TryGetValue(valor, out var nombre) ? (valor, nombre) : (null, null);

    private static void ExigirAlgunDato(int? idProducto, int? idMarca, int? idVariante)
    {
        if (idProducto is null && idMarca is null && idVariante is null)
        {
            throw new ErrorDominio("articulo_base_sin_datos", "El artículo base necesita producto, marca o variante.", 400);
        }
    }

    private async Task ExigirReferenciasAsync(int? idProducto, int? idMarca, int? idVariante, CancellationToken ct)
    {
        if (idProducto is { } producto && !await guarda.BloquearSiEstaVivaAsync<Producto>(producto, ct))
        {
            throw ReferenciaInvalida("El producto indicado no existe.");
        }

        if (idMarca is { } marca && !await guarda.BloquearSiEstaVivaAsync<Marca>(marca, ct))
        {
            throw ReferenciaInvalida("La marca indicada no existe.");
        }

        if (idVariante is { } variante && !await guarda.BloquearSiEstaVivaAsync<Variante>(variante, ct))
        {
            throw ReferenciaInvalida("La variante indicada no existe.");
        }
    }

    /// <summary>Pre-chequeo de cortesía: el contrato es <c>ux_articulos_base_combinacion</c>.</summary>
    private async Task ExigirCombinacionDisponibleAsync(
        int? idProducto, int? idMarca, int? idVariante, int? excluirId, CancellationToken ct)
    {
        if (await db.ArticulosBase.AnyAsync(
                b => b.IdProducto == idProducto && b.IdMarca == idMarca && b.IdVariante == idVariante && b.Id != excluirId,
                ct))
        {
            throw ErrorDominio.Conflicto(
                "articulo_base_duplicado", "Ya existe un artículo base con ese producto, marca y variante.");
        }
    }

    private static ErrorDominio ReferenciaInvalida(string mensaje) => new("referencia_invalida", mensaje, 400);

    private static ErrorDominio NoExiste(int id) => ErrorDominio.NoEncontrado($"No existe el artículo base {id}.");
}
