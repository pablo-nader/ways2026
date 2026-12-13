using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Articulos;
using Ways.Application.Bajas;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;

namespace Ways.Application.Catalogos;

/// <summary>
/// Catálogo cuyo dato entra en el nombre automático de los artículos: la edición recompone los que lo usan en la misma
/// transacción, bajo <see cref="LockDeNombresDeArticulos"/> exclusivo tomado antes de leer la fila. Sin reintento, como la
/// edición de artículos: el lambda lee y escribe lo que un intento anterior pudo haber confirmado.
/// </summary>
public abstract class ServicioDeCatalogoDeNombre<T, TListado, TAlta>(
    IWaysDbContext db, IRelojDelSistema reloj, GuardaDeReferencias guarda)
    : ServicioDeCatalogo<T, TListado, TAlta>(db, reloj, guarda)
    where T : CatalogoSimple
    where TListado : ListadoDeCatalogo
    where TAlta : AltaDeCatalogo
{
    /// <summary>Los artículos en cuyo nombre participa la fila <paramref name="id"/>.</summary>
    protected abstract Expression<Func<Articulo, bool>> ArticulosQueLoNombran(int id);

    public override async Task<TListado> ActualizarAsync(int id, TAlta datos, CancellationToken ct = default)
    {
        // 404 antes de validar el pedido; de paso da el tenant de la fila, inmutable, que es la clave del lock.
        var idTenant = await Conjunto.Where(e => e.Id == id).Select(e => (int?)e.IdTenant).FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el recurso {id}.");

        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(Db);

        return await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await Db.Database.BeginTransactionAsync(ct);
            await LockDeNombresDeArticulos.TomarExclusivoAsync(Db, idTenant, ct);

            var listado = await base.ActualizarAsync(id, datos, ct);

            await NombresAutomaticos.RecomponerAsync(Db, ArticulosQueLoNombran(id), Reloj.Ahora, ct);
            await Db.SaveChangesAsync(ct);
            await transaccion.CommitAsync(ct);

            return listado;
        });
    }
}
