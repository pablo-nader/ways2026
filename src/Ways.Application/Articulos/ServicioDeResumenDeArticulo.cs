using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Reportes;
using Ways.Domain.Common;
using Ways.Domain.Usuarios;

namespace Ways.Application.Articulos;

/// <summary>
/// Resumen de la cabecera del editor de un artículo: stock por sucursal y última compra. Los costos son del
/// back-office (admin y supervisor), la misma regla que el detalle y la grilla: al vendedor no se le consulta la compra.
/// </summary>
public class ServicioDeResumenDeArticulo(IWaysDbContext db, IContextoDeUsuario contexto, ServicioDeFichaDeArticulo ficha)
{
    public async Task<ResumenDeArticulo> ObtenerAsync(int idArticulo, int? idEmpresa, CancellationToken ct = default)
    {
        if (!await db.Articulos.AnyAsync(a => a.Id == idArticulo, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe el artículo {idArticulo}.");
        }

        return await ficha.ResumirAsync(idArticulo, idEmpresa, contexto.Rol is RolConocido.Admin or RolConocido.Supervisor, ct);
    }
}
