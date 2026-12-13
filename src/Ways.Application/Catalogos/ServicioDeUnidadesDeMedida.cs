using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;

namespace Ways.Application.Catalogos;

public class ServicioDeUnidadesDeMedida(IWaysDbContext db, IRelojDelSistema reloj, GuardaDeReferencias guarda)
    : ServicioDeCatalogoDeNombre<UnidadMedida, UnidadMedidaListado, UnidadMedidaAlta>(db, reloj, guarda)
{
    protected override DbSet<UnidadMedida> Conjunto => Db.UnidadesMedida;

    protected override string CodigoEnUso => "unidad_medida_en_uso";

    protected override string SujetoDeBaja => "la unidad de medida";

    protected override Expression<Func<Articulo, bool>> ArticulosQueLoNombran(int id) => a => a.IdUnidadMedida == id;

    protected override UnidadMedidaListado Proyectar(UnidadMedida entidad) =>
        new(entidad.Id, entidad.Nombre, entidad.Activo, entidad.IdEmpresa, entidad.Abreviatura);

    protected override UnidadMedida Instanciar(string nombre, int? idEmpresa, bool activo, DateTimeOffset ahora) =>
        new() { Nombre = nombre, IdEmpresa = idEmpresa, Activo = activo, CreatedAt = ahora, UpdatedAt = ahora };

    protected override void AplicarPropios(UnidadMedida entidad, UnidadMedidaAlta datos) =>
        entidad.Abreviatura = AbreviaturaDeCatalogo.Normalizar(datos.Abreviatura)
            ?? throw new ErrorDominio("abreviatura_requerida", "La abreviatura es obligatoria.", 400);
}
