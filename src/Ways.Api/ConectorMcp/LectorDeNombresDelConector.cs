using Ways.Application.Catalogos;
using Ways.Application.Familias;
using Ways.Application.Proveedores;
using Ways.Domain.Common;

namespace Ways.Api.ConectorMcp;

/// <summary>Id → nombre de lo que las lecturas del conector referencian, leído de los mismos servicios que la web. Las
/// filas dadas de baja no vienen, así que una referencia a ellas se muestra como sin asignar.</summary>
public sealed class LectorDeNombresDelConector(
    ServicioDeAreas areas,
    ServicioDeMarcas marcas,
    ServicioDeGrupos grupos,
    ServicioDeCategorias categorias,
    ServicioDeListasPrecio listas,
    ServicioDeFamilias familias,
    ServicioDeProveedores proveedores)
{
    public async Task<IReadOnlyDictionary<int, string>> AreasAsync(CancellationToken ct) =>
        (await areas.ListarAsync(true, ct)).ToDictionary(a => a.Id, a => a.Nombre);

    public async Task<IReadOnlyDictionary<int, string>> MarcasAsync(CancellationToken ct) =>
        (await marcas.ListarAsync(true, ct)).ToDictionary(m => m.Id, m => m.Nombre);

    public async Task<IReadOnlyDictionary<int, string>> GruposAsync(CancellationToken ct) =>
        (await grupos.ListarAsync(true, ct)).ToDictionary(g => g.Id, g => g.Nombre);

    public async Task<IReadOnlyDictionary<int, string>> CategoriasAsync(CancellationToken ct) =>
        (await categorias.ListarAsync(true, ct)).ToDictionary(c => c.Id, c => c.Nombre);

    public async Task<IReadOnlyDictionary<int, string>> ListasAsync(CancellationToken ct) =>
        (await listas.ListarAsync(true, ct)).ToDictionary(l => l.Id, l => l.Nombre);

    public async Task<IReadOnlyDictionary<int, string>> FamiliasAsync(CancellationToken ct) =>
        (await familias.ListarAsync(ct)).ToDictionary(f => f.Id, f => f.Nombre);

    /// <summary>Solo el nombre del proveedor, que la web muestra a todos los roles.</summary>
    public async Task<string> ProveedorAsync(int? id, CancellationToken ct)
    {
        if (id is not { } valor)
        {
            return "(sin proveedor)";
        }

        try
        {
            var proveedor = await proveedores.ObtenerAsync(valor, ct);
            return proveedor.NombreFantasia is { Length: > 0 } fantasia ? fantasia : proveedor.RazonSocial;
        }
        catch (ErrorDominio error) when (error.EstadoHttp == StatusCodes.Status404NotFound)
        {
            return "(sin proveedor)";
        }
    }
}
