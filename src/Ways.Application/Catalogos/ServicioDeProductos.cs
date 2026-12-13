using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;

namespace Ways.Application.Catalogos;

public class ServicioDeProductos(IWaysDbContext db, IRelojDelSistema reloj, GuardaDeReferencias guarda)
    : ServicioDeCatalogoDeNombre<Producto, ProductoListado, ProductoAlta>(db, reloj, guarda)
{
    protected override DbSet<Producto> Conjunto => Db.Productos;

    protected override string CodigoEnUso => "producto_en_uso";

    protected override string SujetoDeBaja => "el producto";

    protected override Expression<Func<Articulo, bool>> ArticulosQueLoNombran(int id) => a => a.IdProducto == id;

    protected override ProductoListado Proyectar(Producto entidad) =>
        new(entidad.Id, entidad.Nombre, entidad.Activo, entidad.IdEmpresa);

    protected override Producto Instanciar(string nombre, int? idEmpresa, bool activo, DateTimeOffset ahora) =>
        new() { Nombre = nombre, IdEmpresa = idEmpresa, Activo = activo, CreatedAt = ahora, UpdatedAt = ahora };

    protected override void AplicarPropios(Producto entidad, ProductoAlta datos)
    {
    }
}
