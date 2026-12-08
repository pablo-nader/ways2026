using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Organizacion;
using Ways.Domain.Common;
using Ways.Domain.Compras;
using Ways.Domain.Proveedores;

namespace Ways.Application.Compras;

/// <summary>
/// Marca "sin pedido" de un día de pedido de un proveedor en un punto de venta. Es idempotente: marcar un día ya marcado devuelve la marca vigente
/// (<c>Repetido</c>) y dos marcas simultáneas terminan en una sola fila, porque el perdedor del índice único relee la del
/// ganador. La marca es de un punto de venta, igual que las órdenes. Desmarcar es una baja lógica de un solo <c>UPDATE</c> condicionado a que la marca esté viva: 404 si no lo está.
/// No hay lectura-modificación-escritura de una entidad ni transacción propia, así que no hay lock que tomar.
/// </summary>
public partial class ServicioDeOrdenesDeCompra
{
    public async Task<SinPedidoMarcado> MarcarSinPedidoAsync(SolicitudDeSinPedido solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();

        var proveedor = await db.Proveedores.AsNoTracking()
            .Where(p => p.Id == solicitud.IdProveedor)
            .Select(p => new { p.Activo })
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el proveedor {solicitud.IdProveedor}.");

        if (!proveedor.Activo)
        {
            throw new ErrorDominio("proveedor_inactivo", "El proveedor está inactivo.", 409);
        }

        await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);
        await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, solicitud.IdPuntoVenta, ct);
        CalendarioDePedidos.InicioDeSemana(solicitud.Fecha);

        if (await LeerMarcaVigenteAsync(solicitud, ct) is { } vigente)
        {
            return vigente with { Repetido = true };
        }

        var ahora = reloj.Ahora;
        db.ProveedoresDiasSinPedido.Add(new ProveedorDiaSinPedido
        {
            IdTenant = idTenant,
            IdProveedor = solicitud.IdProveedor,
            IdPuntoVenta = solicitud.IdPuntoVenta,
            Fecha = solicitud.Fecha,
            IdUsuario = contexto.UsuarioId,
            CreatedAt = ahora,
            UpdatedAt = ahora
        });

        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (EsChoqueDeLaMarca(ex))
        {
            // Otra marca del mismo día ganó la carrera entre la lectura y el INSERT: se devuelve la suya.
            foreach (var entrada in ex.Entries)
            {
                entrada.State = EntityState.Detached;
            }

            if (await LeerMarcaVigenteAsync(solicitud, ct) is not { } ganadora)
            {
                throw;
            }

            return ganadora with { Repetido = true };
        }

        return new SinPedidoMarcado(
            solicitud.IdProveedor, solicitud.IdPuntoVenta, solicitud.Fecha, contexto.NombreUsuario, ahora, Repetido: false);
    }

    /// <summary>Quita la marca vigente: 404 si el día no está marcado (también para un proveedor inexistente o de otro tenant).</summary>
    public async Task DesmarcarSinPedidoAsync(
        int idProveedor, int idPuntoVenta, DateOnly fecha, CancellationToken ct = default)
    {
        await PoliticaDeModoDePuntoVenta.ExigirPuntoVentaPropioDelDispositivoAsync(db, contexto, idPuntoVenta, ct);
        var ahora = reloj.Ahora;

        var afectadas = await db.ProveedoresDiasSinPedido
            .Where(m => m.IdProveedor == idProveedor && m.IdPuntoVenta == idPuntoVenta && m.Fecha == fecha && m.DeletedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(m => m.DeletedAt, ahora).SetProperty(m => m.UpdatedAt, ahora), ct);

        if (afectadas == 0)
        {
            throw ErrorDominio.NoEncontrado($"El proveedor {idProveedor} no está marcado sin pedido el {fecha:yyyy-MM-dd} en el punto de venta {idPuntoVenta}.");
        }
    }

    private async Task<SinPedidoMarcado?> LeerMarcaVigenteAsync(SolicitudDeSinPedido solicitud, CancellationToken ct)
    {
        var marca = await db.ProveedoresDiasSinPedido.AsNoTracking()
            .Where(m => m.IdProveedor == solicitud.IdProveedor && m.IdPuntoVenta == solicitud.IdPuntoVenta && m.Fecha == solicitud.Fecha)
            .Select(m => new { m.IdUsuario, m.CreatedAt })
            .FirstOrDefaultAsync(ct);

        if (marca is null)
        {
            return null;
        }

        var nombres = await LeerNombresDeUsuariosAsync([marca.IdUsuario], ct);

        return new SinPedidoMarcado(
            solicitud.IdProveedor, solicitud.IdPuntoVenta, solicitud.Fecha, nombres.GetValueOrDefault(marca.IdUsuario), marca.CreatedAt, Repetido: false);
    }

    private async Task<List<MarcaSinPedido>> LeerMarcasDeSinPedidoAsync(
        IReadOnlyList<int> idsProveedor, int? idPuntoVenta, DateOnly desde, DateOnly hasta, CancellationToken ct) =>
        await db.ProveedoresDiasSinPedido.AsNoTracking()
            .Where(m => idsProveedor.Contains(m.IdProveedor) && m.Fecha >= desde && m.Fecha <= hasta
                && (idPuntoVenta == null || m.IdPuntoVenta == idPuntoVenta))
            .Select(m => new MarcaSinPedido(m.IdProveedor, m.Fecha, m.IdUsuario, m.CreatedAt))
            .ToListAsync(ct);

    private async Task<Dictionary<int, string>> LeerNombresDeUsuariosAsync(IReadOnlyList<int> idsUsuario, CancellationToken ct) =>
        idsUsuario.Count == 0
            ? []
            : await db.Usuarios.AsNoTracking()
                .Where(u => idsUsuario.Contains(u.Id))
                .ToDictionaryAsync(u => u.Id, u => u.NombreUsuario, ct);

    private static bool EsChoqueDeLaMarca(DbUpdateException ex) =>
        ex.InnerException is DbException { SqlState: "23505" }
        && ex.Entries.Any(e => e.State == EntityState.Added && e.Entity is ProveedorDiaSinPedido);
}
