using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Ways.Domain.Common;
using Ways.Domain.Pagos;

namespace Ways.Application.Pagos;

public partial class ServicioDePagos
{
    /// <summary>La clave del cliente y la huella de la solicitud que la trae: lo que el pago nuevo guarda.</summary>
    private sealed record Idempotencia(Guid Clave, string Huella);

    /// <summary>Violación de unicidad (23505) cuyo escritor fue el INSERT de un pago: las entidades del fallo la identifican sin
    /// leer el texto del mensaje. Quien la atrapa vuelve a buscar la clave y, si no hay ganador, propaga el error original.</summary>
    private static bool EsChoqueDelInsertDelPago(DbUpdateException ex) =>
        ex.InnerException is DbException { SqlState: "23505" }
        && ex.Entries.Any(e => e.State == EntityState.Added && e.Entity is Pago);

    /// <summary>El índice único de la clave cubre también los pagos dados de baja, así que la búsqueda los ve (el filtro de baja
    /// lógica se ignora; el de tenant sigue activo): <see cref="RepetirPagoAsync"/> decide qué hacer con uno dado de baja.</summary>
    private async Task<Pago?> LeerPagoDeLaClaveAsync(int idTenant, Guid clave, CancellationToken ct) =>
        await db.Pagos.IgnoreQueryFilters(["BajaLogica"]).AsNoTracking()
            .FirstOrDefaultAsync(p => p.IdTenant == idTenant && p.ClaveDeIdempotencia == clave, ct);

    /// <summary>La respuesta de un pago ya creado con esa clave: el mismo pago como está AHORA (si se editó, sus datos actuales), sin
    /// escribir nada. 409 si el pago se eliminó (no se vuelve a crear) o si la huella no es la de esta solicitud.</summary>
    private async Task<PagoRegistrado> RepetirPagoAsync(Pago pago, string huella, CancellationToken ct)
    {
        if (pago.DeletedAt is not null)
        {
            throw ErrorDominio.Conflicto(
                "clave_de_idempotencia_reutilizada",
                "Esa clave de idempotencia pertenece a un pago que ya no existe. Generá una clave nueva para registrar otro.");
        }

        if (!string.Equals(pago.HuellaDeSolicitud, huella, StringComparison.Ordinal))
        {
            throw ErrorDominio.Conflicto(
                "clave_de_idempotencia_reutilizada", "Esa clave de idempotencia ya se usó con otra solicitud.");
        }

        return Proyectar(pago, await MedioDeCompatibilidadAsync(pago.Id, ct)) with { Repetido = true };
    }
}
