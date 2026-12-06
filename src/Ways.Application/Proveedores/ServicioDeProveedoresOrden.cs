using Microsoft.EntityFrameworkCore;
using Ways.Application.Busqueda;
using Ways.Application.Listados;
using Ways.Domain.Common;
using Ways.Domain.Proveedores;

namespace Ways.Application.Proveedores;

/// <summary>Columnas de datos de la grilla de proveedores: una por cada columna que la pantalla muestra, menos
/// Acciones.</summary>
public enum ColumnaDeOrdenDeProveedores
{
    RazonSocial,
    Cuit,
    Telefono,
    Email,
    Margen,
    Estado,
    Saldo,
}

/// <summary>Filtros por columna de <c>GET /api/proveedores</c>. Los de texto contienen el valor, sin mayúsculas ni
/// acentos; el margen es un rango inclusivo y <see cref="Activo"/> es exacto. Todos se combinan con Y. El CUIT
/// exacto por dígitos es otro parámetro (<c>cuit</c>): este contiene el texto tal como lo muestra la celda.
/// <see cref="Saldo"/> es <c>debo</c> (saldo &gt; 0), <c>a_favor</c> (&lt; 0) o <c>en_cero</c>.</summary>
public sealed record FiltrosDeProveedores(
    string? RazonSocial = null,
    string? CuitContiene = null,
    string? Telefono = null,
    string? Email = null,
    decimal? MargenDesde = null,
    decimal? MargenHasta = null,
    bool? Activo = null,
    string? Saldo = null);

public static class OrdenDeProveedores
{
    /// <summary>Lista cerrada de claves de <c>orden</c>: cada una ordena por lo que la columna muestra.</summary>
    public static readonly IReadOnlyDictionary<string, ColumnaDeOrdenDeProveedores> Claves =
        new Dictionary<string, ColumnaDeOrdenDeProveedores>(StringComparer.Ordinal)
        {
            ["razonSocial"] = ColumnaDeOrdenDeProveedores.RazonSocial,
            ["cuit"] = ColumnaDeOrdenDeProveedores.Cuit,
            ["telefono"] = ColumnaDeOrdenDeProveedores.Telefono,
            ["email"] = ColumnaDeOrdenDeProveedores.Email,
            ["margen"] = ColumnaDeOrdenDeProveedores.Margen,
            ["estado"] = ColumnaDeOrdenDeProveedores.Estado,
            ["saldo"] = ColumnaDeOrdenDeProveedores.Saldo,
        };

    public const string SaldoDebo = "debo";
    public const string SaldoAFavor = "a_favor";
    public const string SaldoEnCero = "en_cero";

    /// <summary>Valida el filtro de saldo (<c>null</c> o en blanco = sin filtro) y devuelve su valor canónico.</summary>
    public static string? InterpretarSaldo(string? saldo)
    {
        if (string.IsNullOrWhiteSpace(saldo))
        {
            return null;
        }

        return saldo switch
        {
            SaldoDebo or SaldoAFavor or SaldoEnCero => saldo,
            _ => throw new ErrorDominio(
                "saldo_invalido", "El filtro de saldo tiene que ser debo, a_favor o en_cero.", 400),
        };
    }

    /// <summary>Suma de saldos positivos y magnitud de los negativos sobre las filas ya filtradas.</summary>
    public static async Task<(decimal Debo, decimal AFavor)> TotalizarAsync(
        IQueryable<Proveedor> query, CancellationToken ct)
    {
        var debo = await query.Where(p => p.Saldo > 0).SumAsync(p => p.Saldo, ct);
        var aFavor = -await query.Where(p => p.Saldo < 0).SumAsync(p => p.Saldo, ct);
        return (debo, aFavor);
    }

    public static OrdenDeListado<ColumnaDeOrdenDeProveedores>? Interpretar(string? orden, string? direccion) =>
        OrdenDeListado.Interpretar(orden, direccion, Claves);

    public static IQueryable<Proveedor> Filtrar(IQueryable<Proveedor> query, FiltrosDeProveedores filtros)
    {
        if (FiltrosDeListado.PatronONulo(filtros.RazonSocial) is { } razonSocial)
        {
            // La celda muestra la razón social y, debajo, el nombre de fantasía: el filtro mira las dos.
            query = query.Where(p =>
                BusquedaSinAcentos.Coincide(p.RazonSocial, razonSocial) ||
                BusquedaSinAcentos.Coincide(p.NombreFantasia, razonSocial));
        }

        if (FiltrosDeListado.PatronONulo(filtros.CuitContiene) is { } cuit)
        {
            query = query.Where(p => BusquedaSinAcentos.Coincide(p.Cuit, cuit));
        }

        if (FiltrosDeListado.PatronONulo(filtros.Telefono) is { } telefono)
        {
            query = query.Where(p => BusquedaSinAcentos.Coincide(p.Telefono, telefono));
        }

        if (FiltrosDeListado.PatronONulo(filtros.Email) is { } email)
        {
            query = query.Where(p => BusquedaSinAcentos.Coincide(p.Email, email));
        }

        if (filtros.MargenDesde is decimal desde)
        {
            query = query.Where(p => p.Margen != null && p.Margen >= desde);
        }

        if (filtros.MargenHasta is decimal hasta)
        {
            query = query.Where(p => p.Margen != null && p.Margen <= hasta);
        }

        if (filtros.Activo is bool activo)
        {
            query = query.Where(p => p.Activo == activo);
        }

        query = InterpretarSaldo(filtros.Saldo) switch
        {
            SaldoDebo => query.Where(p => p.Saldo > 0),
            SaldoAFavor => query.Where(p => p.Saldo < 0),
            SaldoEnCero => query.Where(p => p.Saldo == 0),
            _ => query,
        };

        return query;
    }

    /// <summary>Orden de SQL, aplicado antes de paginar. Sin orden pedido: razón social. Una celda vacía va al final
    /// en las dos direcciones. "Estado" ordena por su etiqueta: Activo antes que Inactivo en ascendente.</summary>
    public static IOrderedQueryable<Proveedor> Ordenar(
        IQueryable<Proveedor> query, OrdenDeListado<ColumnaDeOrdenDeProveedores>? orden)
    {
        if (orden is null)
        {
            return query.OrderBy(p => p.RazonSocial).ThenBy(p => p.Id);
        }

        var desc = orden.Value.Descendente;
        var ordenado = orden.Value.Columna switch
        {
            ColumnaDeOrdenDeProveedores.RazonSocial => desc
                ? query.OrderByDescending(p => p.RazonSocial)
                : query.OrderBy(p => p.RazonSocial),
            ColumnaDeOrdenDeProveedores.Cuit => desc
                ? query.OrderBy(p => p.Cuit == null).ThenByDescending(p => p.Cuit)
                : query.OrderBy(p => p.Cuit == null).ThenBy(p => p.Cuit),
            ColumnaDeOrdenDeProveedores.Telefono => desc
                ? query.OrderBy(p => p.Telefono == null).ThenByDescending(p => p.Telefono)
                : query.OrderBy(p => p.Telefono == null).ThenBy(p => p.Telefono),
            ColumnaDeOrdenDeProveedores.Email => desc
                ? query.OrderBy(p => p.Email == null).ThenByDescending(p => p.Email)
                : query.OrderBy(p => p.Email == null).ThenBy(p => p.Email),
            ColumnaDeOrdenDeProveedores.Margen => desc
                ? query.OrderBy(p => p.Margen == null).ThenByDescending(p => p.Margen)
                : query.OrderBy(p => p.Margen == null).ThenBy(p => p.Margen),
            ColumnaDeOrdenDeProveedores.Saldo => desc
                ? query.OrderByDescending(p => p.Saldo)
                : query.OrderBy(p => p.Saldo),
            ColumnaDeOrdenDeProveedores.Estado => desc
                ? query.OrderBy(p => p.Activo)
                : query.OrderByDescending(p => p.Activo),
            _ => query.OrderBy(p => p.RazonSocial),
        };

        return ordenado.ThenBy(p => p.Id);
    }
}
