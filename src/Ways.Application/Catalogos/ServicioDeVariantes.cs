using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;

namespace Ways.Application.Catalogos;

public class ServicioDeVariantes(IWaysDbContext db, IRelojDelSistema reloj, GuardaDeReferencias guarda)
    : ServicioDeCatalogoDeNombre<Variante, VarianteListado, VarianteAlta>(db, reloj, guarda)
{
    protected override DbSet<Variante> Conjunto => Db.Variantes;

    protected override string CodigoEnUso => "variante_en_uso";

    protected override string SujetoDeBaja => "la variante";

    protected override Expression<Func<Articulo, bool>> ArticulosQueLoNombran(int id) => a => a.IdVariante == id;

    protected override VarianteListado Proyectar(Variante entidad) =>
        new(entidad.Id, entidad.Nombre, entidad.Activo, entidad.IdEmpresa);

    protected override Variante Instanciar(string nombre, int? idEmpresa, bool activo, DateTimeOffset ahora) =>
        new() { Nombre = nombre, IdEmpresa = idEmpresa, Activo = activo, CreatedAt = ahora, UpdatedAt = ahora };

    protected override void AplicarPropios(Variante entidad, VarianteAlta datos)
    {
    }
}
