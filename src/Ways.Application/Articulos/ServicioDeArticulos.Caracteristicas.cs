using Microsoft.EntityFrameworkCore;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;

namespace Ways.Application.Articulos;

public partial class ServicioDeArticulos
{
    /// <summary>El mayor valor que entra en <c>numeric(12,3)</c>.</summary>
    private const decimal TamanoMaximo = 999_999_999.999m;

    /// <summary>Las características con las que queda el artículo, ya resueltas contra su base, y su nombre final.</summary>
    private sealed record CaracteristicasResueltas(
        int? IdArticuloBase, int? IdProducto, int? IdMarca, int? IdVariante, int? IdPresentacion, decimal? Tamano,
        int? IdUnidadMedida, bool NombrePersonalizado, string Nombre)
    {
        public void AplicarA(Articulo articulo)
        {
            articulo.IdArticuloBase = IdArticuloBase;
            articulo.IdProducto = IdProducto;
            articulo.IdMarca = IdMarca;
            articulo.IdVariante = IdVariante;
            articulo.IdPresentacion = IdPresentacion;
            articulo.Tamano = Tamano;
            articulo.IdUnidadMedida = IdUnidadMedida;
            articulo.NombrePersonalizado = NombrePersonalizado;
            articulo.Nombre = Nombre;
        }
    }

    /// <summary>El nombre que el pedido aporta: obligatorio, salvo con nombre automático, donde no se admite
    /// (<c>400 nombre_con_automatico</c>) y queda vacío hasta que se compone bajo los locks.</summary>
    private static string NombreDelPedido(string? nombre, CaracteristicasDeArticulo? caracteristicas)
    {
        if (caracteristicas is not { NombrePersonalizado: false })
        {
            return NormalizarRequerido(nombre, "nombre", NombresAutomaticos.LargoMaximo);
        }

        if (!string.IsNullOrWhiteSpace(nombre))
        {
            throw new ErrorDominio(
                "nombre_con_automatico", "Con el nombre automático no se envía un nombre: lo compone el sistema.", 400);
        }

        return string.Empty;
    }

    private static void ExigirTamanoValido(decimal? tamano)
    {
        if (tamano is { } valor && (valor <= 0 || valor > TamanoMaximo || decimal.Round(valor, 3) != valor))
        {
            throw new ErrorDominio(
                "tamano_invalido", "El tamaño tiene que ser mayor que cero y tener hasta tres decimales.", 400);
        }
    }

    private Task<CaracteristicasResueltas> ResolverCaracteristicasDelAltaAsync(AltaPreparada alta, CancellationToken ct) =>
        ResolverCaracteristicasAsync(
            alta.Datos.Caracteristicas ?? new CaracteristicasDeArticulo(), alta.Datos.IdMarca, alta.Nombre,
            exigirReferencias: true, ct);

    /// <summary>
    /// Sin <see cref="EdicionArticulo.Caracteristicas"/> se conservan las guardadas, leídas bajo los locks: un nombre
    /// automático sigue siéndolo —y se recompone— si el pedido repite el guardado, y pasa a personalizado si manda otro.
    /// </summary>
    private Task<CaracteristicasResueltas> ResolverCaracteristicasDeLaEdicionAsync(
        EdicionPreparada edicion, Articulo guardado, CancellationToken ct)
    {
        var pedidas = edicion.Datos.Caracteristicas;
        var caracteristicas = pedidas ?? new CaracteristicasDeArticulo(
            guardado.IdArticuloBase, guardado.IdProducto, guardado.IdVariante, guardado.IdPresentacion, guardado.Tamano,
            guardado.IdUnidadMedida, guardado.NombrePersonalizado || edicion.Nombre != guardado.Nombre);

        return ResolverCaracteristicasAsync(
            caracteristicas, edicion.Datos.IdMarca, edicion.Nombre, exigirReferencias: pedidas is not null, ct);
    }

    /// <summary>
    /// Valida dentro de la transacción las referencias que el pedido trae, copia de la base producto, marca y variante
    /// (<c>400 campos_del_articulo_base</c> si el pedido manda otros) y compone el nombre automático. No escribe nada.
    /// Quien llama sostiene <see cref="LockDeNombresDeArticulos"/>, así que la base y los catálogos no pueden cambiar de
    /// nombre antes del commit.
    /// </summary>
    private async Task<CaracteristicasResueltas> ResolverCaracteristicasAsync(
        CaracteristicasDeArticulo pedidas, int? idMarcaPedida, string nombre, bool exigirReferencias, CancellationToken ct)
    {
        var (idProducto, idMarca, idVariante) = (pedidas.IdProducto, idMarcaPedida, pedidas.IdVariante);

        if (pedidas.IdArticuloBase is { } idBase)
        {
            if (exigirReferencias && !await guarda.BloquearSiEstaVivaAsync<ArticuloBase>(idBase, ct))
            {
                throw new ErrorDominio("referencia_invalida", "El artículo base indicado no existe.", 400);
            }

            var articuloBase = await db.ArticulosBase.AsNoTracking().FirstOrDefaultAsync(b => b.Id == idBase, ct)
                ?? throw new ErrorDominio("referencia_invalida", "El artículo base indicado no existe.", 400);

            if (Difiere(idProducto, articuloBase.IdProducto) || Difiere(idMarca, articuloBase.IdMarca)
                || Difiere(idVariante, articuloBase.IdVariante))
            {
                throw new ErrorDominio(
                    "campos_del_articulo_base",
                    "El producto, la marca y la variante de un artículo con artículo base son los de la base.", 400);
            }

            (idProducto, idMarca, idVariante) = (articuloBase.IdProducto, articuloBase.IdMarca, articuloBase.IdVariante);
        }

        if (exigirReferencias)
        {
            await ExigirReferenciaVivaAsync<Producto>(pedidas.IdProducto, "El producto indicado no existe.", ct);
            await ExigirReferenciaVivaAsync<Variante>(pedidas.IdVariante, "La variante indicada no existe.", ct);
            await ExigirReferenciaVivaAsync<Presentacion>(pedidas.IdPresentacion, "La presentación indicada no existe.", ct);
            await ExigirReferenciaVivaAsync<UnidadMedida>(
                pedidas.IdUnidadMedida, "La unidad de medida indicada no existe.", ct);
        }

        if (!pedidas.NombrePersonalizado)
        {
            nombre = await NombresAutomaticos.ComponerAsync(
                db,
                new PartesDeNombre(
                    idProducto, idMarca, idVariante, pedidas.IdPresentacion, pedidas.Tamano, pedidas.IdUnidadMedida),
                ct);
        }

        return new CaracteristicasResueltas(
            pedidas.IdArticuloBase, idProducto, idMarca, idVariante, pedidas.IdPresentacion, pedidas.Tamano,
            pedidas.IdUnidadMedida, pedidas.NombrePersonalizado, nombre);
    }

    private static bool Difiere(int? pedido, int? deLaBase) => pedido is not null && pedido != deLaBase;

    private async Task ExigirReferenciaVivaAsync<T>(int? id, string mensaje, CancellationToken ct)
        where T : class
    {
        if (id is { } valor && !await guarda.BloquearSiEstaVivaAsync<T>(valor, ct))
        {
            throw new ErrorDominio("referencia_invalida", mensaje, 400);
        }
    }
}
