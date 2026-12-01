using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Domain.Articulos;
using Ways.Domain.Common;
using Ways.Domain.Ventas;

namespace Ways.Application.Ventas;

/// <summary>Respuesta de <c>GET /api/articulos/escaneo</c> (design: API Surface) — identidad y
/// campos de snapshot únicamente, nunca precio ni oferta (design decisión 7: la resolución de
/// precio queda en el único camino existente, <c>POST /api/ofertas/resolver</c>).
/// <see cref="CodigoBarra"/> es <c>null</c> cuando la entrada resolvió por
/// <c>codigo_interno</c> — el llamador (carrito del POS) usa <see cref="Cantidad"/> tal cual la
/// devolvió <see cref="Ways.Domain.Ventas.ParserDeEscaneo"/>. <see cref="UnidadVenta"/> le dice al
/// carrito si la línea admite fracciones (<see cref="ReglaDeCantidadDeVenta"/>). <see cref="TeclaAtajo"/> es la tecla
/// de función asignada a un artículo por importe, tal como está guardada (<c>null</c> = sin atajo).
///
/// <para>Un artículo por importe responde siempre <see cref="Cantidad"/> 1; <see cref="Importe"/> es el monto que el cajero
/// escribió antes del <c>*</c> (<c>150*500</c>) y se omite del JSON cuando no escribió ninguno: con el código solo, el
/// cliente es quien lo pide. Para cualquier otro artículo <see cref="Importe"/> es siempre <c>null</c> y la respuesta es
/// la de siempre.</para></summary>
public record ArticuloEscaneado(
    int IdArticulo,
    string CodigoInterno,
    string Nombre,
    string? CodigoBarra,
    decimal Cantidad,
    bool AcumulaEnVenta,
    UnidadVenta UnidadVenta,
    TeclaAtajo? TeclaAtajo = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    decimal? Importe = null);

/// <summary>Una tecla de función del POS (F5 a F8) y el artículo por importe que la tiene asignada: lo mínimo para armar la
/// barra de atajos sin la instantánea del punto de venta.</summary>
public record AtajoDeImporte(TeclaAtajo TeclaAtajo, int IdArticulo, string CodigoInterno, string Nombre);

/// <summary>
/// Resolución de escaneo del POS (design decisiones 7 y 10) — servicio de Application dedicado,
/// distinto de <see cref="Articulos.ServicioDeArticulos"/> (ABM): acá no hay autorización de
/// catálogo ni ciclo de vida de escritura, solo una lectura identity-only. Parsea con
/// <see cref="ParserDeEscaneo"/> (pure) y corre UNA query contra <c>articulos</c>/
/// <c>codigos_barra</c>, ambas ya filtradas por tenant (EF query filter); el artículo no se
/// resuelve si está dado de baja (404 <c>articulo_dado_de_baja</c>, con o sin <c>incluirNoVendibles</c>, para que el
/// cajero sepa que el código existe) ni si es de uso interno (<c>disponible_venta = false</c>, 404 <c>no_encontrado</c>)
/// — el código de barra no tiene baja lógica propia, su ciclo de vida es el soft-delete global.
/// Con <c>incluirNoVendibles</c> el artículo de uso interno también se resuelve: es la salida de la devolución, que
/// <c>ServicioDeVentas.EmitirAsync</c> exime de la regla de venta y que el back-office necesita para una nota de crédito.
/// </summary>
public class ServicioDeEscaneo(IWaysDbContext db)
{
    public async Task<ArticuloEscaneado> ResolverAsync(string entrada, bool incluirNoVendibles, CancellationToken ct = default)
    {
        var parseado = ParserDeEscaneo.Parsear(entrada);

        var articulo = parseado.Objetivo switch
        {
            ObjetivoDeEscaneo.CodigoInterno => await db.Articulos
                .Where(a => a.CodigoInterno == parseado.Codigo)
                .FirstOrDefaultAsync(ct),

            ObjetivoDeEscaneo.CodigoBarra => await (
                from a in db.Articulos
                join c in db.CodigosBarra on a.Id equals c.IdArticulo
                where c.Codigo == parseado.Codigo
                select a).FirstOrDefaultAsync(ct),

            _ => null
        };

        if (articulo is not null && !articulo.Activo)
        {
            throw new ErrorDominio(
                "articulo_dado_de_baja",
                $"El artículo {articulo.Nombre} ({articulo.CodigoInterno}) está dado de baja.",
                404);
        }

        if (articulo is null || (!articulo.DisponibleVenta && !incluirNoVendibles))
        {
            throw ErrorDominio.NoEncontrado($"No se encontró un artículo vendible para el código {parseado.Codigo}.");
        }

        var (cantidad, importe) = articulo.UnidadVenta == UnidadVenta.Importe
            ? (1m, LeerImporte(parseado.Prefijo))
            : (parseado.Cantidad, null);

        return new ArticuloEscaneado(
            articulo.Id,
            articulo.CodigoInterno,
            articulo.Nombre,
            parseado.Objetivo == ObjetivoDeEscaneo.CodigoBarra ? parseado.Codigo : null,
            cantidad,
            articulo.AcumulaEnVenta,
            articulo.UnidadVenta,
            articulo.TeclaAtajo,
            importe);
    }

    /// <summary>Los artículos por importe que tienen tecla, con el mismo alcance que el escaneo (vivos y disponibles a la venta, del
    /// tenant de la sesión), ordenados por tecla. Es la lectura de los atajos del POS cuando no hay instantánea: la instantánea
    /// exige un dispositivo y la sesión de un navegador no lo es.</summary>
    public async Task<IReadOnlyList<AtajoDeImporte>> ListarAtajosDeImporteAsync(CancellationToken ct = default) =>
        await db.Articulos
            .Where(a => a.Activo && a.DisponibleVenta && a.UnidadVenta == UnidadVenta.Importe && a.TeclaAtajo != null)
            .OrderBy(a => a.TeclaAtajo)
            .Select(a => new AtajoDeImporte(a.TeclaAtajo!.Value, a.Id, a.CodigoInterno, a.Nombre))
            .ToListAsync(ct);

    /// <summary>Para un artículo por importe el prefijo no es una cantidad sino el monto, y un prefijo que no es un importe
    /// válido NO cae a "cantidad 1 sin importe" como en los demás artículos: se rechaza (400 <c>importe_invalido</c>),
    /// porque el cliente cobraría un monto distinto del que se tipeó. Sin <c>*</c> no hay importe y el cliente lo pide.</summary>
    private static decimal? LeerImporte(string? prefijo)
    {
        if (prefijo is null)
        {
            return null;
        }

        if (!ReglaDeImporteDeVenta.TryParsear(prefijo, out var importe))
        {
            throw new ErrorDominio(
                "importe_invalido",
                "El importe antes del * tiene que ser un número mayor a cero, con punto decimal y hasta 2 decimales.",
                400);
        }

        return importe;
    }
}
