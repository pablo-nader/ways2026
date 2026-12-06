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
    Pedido,
}

/// <summary>Filtros por columna de <c>GET /api/proveedores</c>. Los de texto contienen el valor, sin mayúsculas ni
/// acentos; el margen es un rango inclusivo y <see cref="Activo"/> es exacto. Todos se combinan con Y. El CUIT
/// exacto por dígitos es otro parámetro (<c>cuit</c>): este contiene el texto tal como lo muestra la celda.
/// <see cref="Saldo"/> es <c>debo</c> (saldo &gt; 0), <c>a_favor</c> (&lt; 0) o <c>en_cero</c>. <see cref="DiaPedido"/> es
/// <c>hoy</c> o un día ISO del <c>1</c> al <c>7</c>: deja los proveedores a los que se les puede pedir ese día.</summary>
public sealed record FiltrosDeProveedores(
    string? RazonSocial = null,
    string? CuitContiene = null,
    string? Telefono = null,
    string? Email = null,
    decimal? MargenDesde = null,
    decimal? MargenHasta = null,
    bool? Activo = null,
    string? Saldo = null,
    string? DiaPedido = null);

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
            ["pedido"] = ColumnaDeOrdenDeProveedores.Pedido,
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

    public const string DiaPedidoHoy = "hoy";

    /// <summary>Valida el filtro de día de pedido (<c>null</c> o en blanco = sin filtro): <c>hoy</c> o un día ISO del 1 al
    /// 7. Devuelve el valor canónico.</summary>
    public static string? InterpretarDiaPedido(string? diaPedido)
    {
        if (string.IsNullOrWhiteSpace(diaPedido))
        {
            return null;
        }

        return diaPedido is DiaPedidoHoy or "1" or "2" or "3" or "4" or "5" or "6" or "7"
            ? diaPedido
            : throw new ErrorDominio(
                "dia_pedido_invalido", "El filtro de día de pedido tiene que ser hoy o un día del 1 (lunes) al 7 (domingo).", 400);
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

    /// <summary><paramref name="diaDePedido"/> es el día ISO ya resuelto del filtro <c>diaPedido</c> (<c>hoy</c> lo
    /// resuelve el servicio en la zona de la empresa). Un proveedor coincide con el día D si se le pide cualquier día o
    /// tiene una fila viva con ese día de pedido.</summary>
    public static IQueryable<Proveedor> Filtrar(
        IQueryable<Proveedor> query, FiltrosDeProveedores filtros, IQueryable<ProveedorDiaPedido> dias, int? diaDePedido)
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

        if (diaDePedido is int dia)
        {
            query = query.Where(p => p.SePideCualquierDia || dias.Any(d => d.IdProveedor == p.Id && d.DiaPedido == dia));
        }

        return query;
    }

    /// <summary>Orden de SQL, aplicado antes de paginar. Sin orden pedido: razón social. Una celda vacía va al final
    /// en las dos direcciones. "Estado" ordena por su etiqueta: Activo antes que Inactivo en ascendente. "Pedido" ordena por el
    /// primer día de pedido: en ascendente primero los que se piden cualquier día y después por el día de pedido más
    /// temprano de la semana; el desempate es la razón social.</summary>
    public static IOrderedQueryable<Proveedor> Ordenar(
        IQueryable<Proveedor> query, OrdenDeListado<ColumnaDeOrdenDeProveedores>? orden, IQueryable<ProveedorDiaPedido> dias)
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
            ColumnaDeOrdenDeProveedores.Pedido => desc
                ? query.OrderBy(p => p.SePideCualquierDia)
                    .ThenByDescending(p => dias.Where(d => d.IdProveedor == p.Id).Min(d => (int?)d.DiaPedido))
                    .ThenBy(p => p.RazonSocial)
                : query.OrderByDescending(p => p.SePideCualquierDia)
                    .ThenBy(p => dias.Where(d => d.IdProveedor == p.Id).Min(d => (int?)d.DiaPedido))
                    .ThenBy(p => p.RazonSocial),
            _ => query.OrderBy(p => p.RazonSocial),
        };

        return ordenado.ThenBy(p => p.Id);
    }
}
