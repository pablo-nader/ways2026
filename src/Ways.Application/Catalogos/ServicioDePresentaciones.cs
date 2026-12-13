using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;

namespace Ways.Application.Catalogos;

/// <summary>Las respuestas de lectura y de edición agregan cuántos artículos sin baja lógica usan cada presentación, con una
/// sola consulta agrupada por pedido.</summary>
public class ServicioDePresentaciones(IWaysDbContext db, IRelojDelSistema reloj, GuardaDeReferencias guarda)
    : ServicioDeCatalogoDeNombre<Presentacion, PresentacionListado, PresentacionAlta>(db, reloj, guarda)
{
    protected override DbSet<Presentacion> Conjunto => Db.Presentaciones;

    protected override string CodigoEnUso => "presentacion_en_uso";

    protected override string SujetoDeBaja => "la presentación";

    protected override Expression<Func<Articulo, bool>> ArticulosQueLoNombran(int id) => a => a.IdPresentacion == id;

    protected override PresentacionListado Proyectar(Presentacion entidad) =>
        new(entidad.Id, entidad.Nombre, entidad.Activo, entidad.IdEmpresa, entidad.Abreviatura);

    protected override Presentacion Instanciar(string nombre, int? idEmpresa, bool activo, DateTimeOffset ahora) =>
        new() { Nombre = nombre, IdEmpresa = idEmpresa, Activo = activo, CreatedAt = ahora, UpdatedAt = ahora };

    protected override void AplicarPropios(Presentacion entidad, PresentacionAlta datos) =>
        entidad.Abreviatura = AbreviaturaDeCatalogo.Normalizar(datos.Abreviatura);

    public override async Task<IReadOnlyList<PresentacionListado>> ListarAsync(
        bool incluirInactivos = false, CancellationToken ct = default) =>
        await ConArticulosAsync(await base.ListarAsync(incluirInactivos, ct), ct);

    public override async Task<PresentacionListado> ObtenerAsync(int id, CancellationToken ct = default) =>
        (await ConArticulosAsync([await base.ObtenerAsync(id, ct)], ct))[0];

    public override async Task<PresentacionListado> ActualizarAsync(
        int id, PresentacionAlta datos, CancellationToken ct = default) =>
        (await ConArticulosAsync([await base.ActualizarAsync(id, datos, ct)], ct))[0];

    private async Task<IReadOnlyList<PresentacionListado>> ConArticulosAsync(
        IReadOnlyList<PresentacionListado> listado, CancellationToken ct)
    {
        var ids = listado.Select(p => (int?)p.Id).ToList();
        var cantidades = await Db.Articulos
            .Where(a => ids.Contains(a.IdPresentacion))
            .GroupBy(a => a.IdPresentacion!.Value)
            .Select(g => new { Id = g.Key, Cantidad = g.Count() })
            .ToDictionaryAsync(x => x.Id, x => x.Cantidad, ct);

        return [.. listado.Select(p => p with { Articulos = cantidades.GetValueOrDefault(p.Id) })];
    }
}
