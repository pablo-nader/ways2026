using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Ways.Application.Abstracciones;
using Ways.Application.Auditoria;
using Ways.Application.Busqueda;
using Ways.Application.Listados;
using Ways.Domain.Asistente;
using Ways.Domain.Auditoria;
using Ways.Domain.Common;

namespace Ways.Application.Asistente;

/// <summary>
/// Propuestas del asistente: una escritura riesgosa que el conector deja pendiente y una persona confirma en la web con el
/// mismo servicio que ya usa la web, bajo su sesión y su política. La autorización por tipo (<see
/// cref="IEjecutorDePropuesta.Politica"/>) la evalúa la capa de API: este servicio recibe qué tipos puede ver quien llama.
///
/// <para>Confirmar es reclamar, ejecutar y cerrar: el UPDATE condicional (<c>estado = 'pendiente'</c> y plazo vigente) es el
/// árbitro de la carrera entre dos confirmaciones, así que ejecuta una sola; si la ejecución falla la fila vuelve a
/// <c>pendiente</c> y el error sube tal cual, pero solo ante un rechazo determinístico: ante un fallo transitorio (resultado
/// incierto) queda <c>confirmada</c> y el error sube para que la API responda 503. El ejecutor abre sus propias transacciones, por eso la confirmación no
/// envuelve la ejecución en una. Si el proceso cae entre el reclamo y la ejecución la propuesta queda <c>confirmada</c> sin
/// efecto: lo detecta la auditoría de la acción ejecutada (riesgo aceptado, ver el feature doc).</para>
/// </summary>
public sealed class ServicioDePropuestasAsistente(
    IWaysDbContext db,
    IRelojDelSistema reloj,
    IContextoDeUsuario contexto,
    ServicioDeAuditoria auditoria,
    IEnumerable<IEjecutorDePropuesta> ejecutores,
    ILogger<ServicioDePropuestasAsistente> log)
{
    public const int LimiteMaximo = 100;
    public const int LimitePorDefecto = 25;

    public enum ColumnaDeOrden { Id, Tipo, Resumen, Autor, Estado, Creada, Vence }

    public static readonly IReadOnlyDictionary<string, ColumnaDeOrden> ColumnasDeOrden =
        new Dictionary<string, ColumnaDeOrden>(StringComparer.Ordinal)
        {
            ["id"] = ColumnaDeOrden.Id,
            ["tipo"] = ColumnaDeOrden.Tipo,
            ["resumen"] = ColumnaDeOrden.Resumen,
            ["autor"] = ColumnaDeOrden.Autor,
            ["estado"] = ColumnaDeOrden.Estado,
            ["creada"] = ColumnaDeOrden.Creada,
            ["vence"] = ColumnaDeOrden.Vence
        };

    private readonly Dictionary<string, IEjecutorDePropuesta> _ejecutores =
        ejecutores.ToDictionary(e => e.Tipo, StringComparer.Ordinal);

    public IReadOnlyList<TipoDePropuesta> TiposDisponibles() =>
        [.. _ejecutores.Values.OrderBy(e => e.Tipo, StringComparer.Ordinal).Select(e => new TipoDePropuesta(e.Tipo, e.Politica))];

    // ---- alta ---------------------------------------------------------------------------------

    public async Task<PropuestaDeAsistente> CrearAsync(string tipo, JsonElement payload, CancellationToken ct = default)
    {
        var idTenant = contexto.IdTenant
            ?? throw new InvalidOperationException("Las propuestas del asistente requieren un actor de tenant.");
        var ejecutor = ExigirEjecutor(tipo);
        var validada = await ejecutor.ValidarAsync(payload, ct);

        var ahora = reloj.Ahora;
        var propuesta = PropuestaAsistente.Crear(
            idTenant, ejecutor.Tipo, validada.Payload, validada.Resumen, contexto.UsuarioId, ahora);

        // Sin reintento: el alta no tiene clave de idempotencia y la fila de auditoría de un intento fallido se duplicaría.
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            db.PropuestasAsistente.Add(propuesta);
            await db.SaveChangesAsync(ct);

            var (anterior, nuevo) = PayloadDeAuditoria.AltaDePropuesta(propuesta.Tipo, propuesta.VenceEl);
            auditoria.Registrar(new RegistroDeAuditoria(
                idTenant, idPuntoVenta: null, AccionAuditada.PropuestaCreada, propuesta.Id, anterior, nuevo));
            await db.SaveChangesAsync(ct);

            await transaccion.CommitAsync(ct);
        });

        return await ObtenerAsync(propuesta.Id, ct);
    }

    // ---- lecturas -----------------------------------------------------------------------------

    public async Task<PropuestaDeAsistente> ObtenerAsync(int id, CancellationToken ct = default) =>
        await ObtenerONuloAsync(id, ct) ?? throw ErrorDominio.NoEncontrado($"No existe la propuesta {id}.");

    public async Task<PropuestaDeAsistente?> ObtenerONuloAsync(int id, CancellationToken ct = default)
    {
        var fila = await db.PropuestasAsistente.AsNoTracking().Where(p => p.Id == id).Select(Proyeccion()).FirstOrDefaultAsync(ct);
        return fila is null ? null : Armar(fila, reloj.Ahora);
    }

    /// <summary>La grilla de la bandeja. <paramref name="tiposVisibles"/> son los tipos cuya política cumple quien consulta;
    /// los demás no aparecen, ni siquiera en el total.</summary>
    public async Task<PaginaDePropuestas> ListarAsync(
        FiltroDePropuestas filtro,
        IReadOnlyCollection<string> tiposVisibles,
        OrdenDeListado<ColumnaDeOrden>? orden,
        int pagina,
        int limite,
        CancellationToken ct = default)
    {
        if (pagina < 1)
        {
            throw new ErrorDominio("pagina_invalida", "pagina tiene que ser 1 o mayor.", 400);
        }

        limite = ExigirLimite(limite);
        var ahora = reloj.Ahora;
        var consulta = FiltrarPorEstado(
            db.PropuestasAsistente.AsNoTracking().Where(p => tiposVisibles.Contains(p.Tipo)), filtro.Estado, ahora);

        if (!string.IsNullOrWhiteSpace(filtro.Tipo))
        {
            var tipo = filtro.Tipo.Trim();
            consulta = consulta.Where(p => p.Tipo == tipo);
        }

        if (FiltrosDeListado.PatronONulo(filtro.Resumen) is { } patron)
        {
            consulta = consulta.Where(p => BusquedaSinAcentos.Coincide(p.Resumen, patron));
        }

        var total = await consulta.CountAsync(ct);
        var filas = await Ordenar(consulta, orden)
            .ThenByDescending(p => p.Id)
            .Select(Proyeccion())
            .Skip((pagina - 1) * limite)
            .Take(limite)
            .ToListAsync(ct);

        return new PaginaDePropuestas([.. filas.Select(f => Armar(f, ahora))], total, pagina, limite);
    }

    /// <summary>Una propuesta por id, solo si la armó quien llama; una ajena o inexistente es nula.</summary>
    public async Task<PropuestaDeAsistente?> ObtenerPropiaONuloAsync(int id, CancellationToken ct = default)
    {
        var idUsuario = contexto.UsuarioId;
        var fila = await db.PropuestasAsistente.AsNoTracking()
            .Where(p => p.Id == id && p.IdUsuarioAutor == idUsuario)
            .Select(Proyeccion())
            .FirstOrDefaultAsync(ct);
        return fila is null ? null : Armar(fila, reloj.Ahora);
    }

    /// <summary>Las propuestas que armó quien llama, para el conector. Más nuevas primero.</summary>
    public async Task<IReadOnlyList<PropuestaDeAsistente>> ListarPropiasAsync(
        string? estado, int limite, CancellationToken ct = default)
    {
        limite = ExigirLimite(limite);
        var idUsuario = contexto.UsuarioId;
        var ahora = reloj.Ahora;
        var filas = await FiltrarPorEstado(db.PropuestasAsistente.AsNoTracking().Where(p => p.IdUsuarioAutor == idUsuario), estado, ahora)
            .OrderByDescending(p => p.CreatedAt).ThenByDescending(p => p.Id)
            .Select(Proyeccion())
            .Take(limite)
            .ToListAsync(ct);

        return [.. filas.Select(f => Armar(f, ahora))];
    }

    // ---- resolución ---------------------------------------------------------------------------

    public async Task<PropuestaDeAsistente> ConfirmarAsync(int id, CancellationToken ct = default)
    {
        var ahora = reloj.Ahora;
        var idUsuario = contexto.UsuarioId;
        var previa = await LeerPuraAsync(id, ct);
        var ejecutor = ExigirEjecutor(previa.Tipo);

        await ValidarTransicionAsync(previa, p => p.Confirmar(idUsuario, ahora), ahora, ct);

        // Sin reintento: ante un commit ambiguo del reclamo, reintentar encontraría la fila ya confirmada por este mismo
        // intento y respondería un 409 falso, sin ejecutar nunca la propuesta.
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        var reclamadas = await estrategia.ExecuteAsync(async () => await db.PropuestasAsistente
            .Where(p => p.Id == id && p.Estado == EstadosDePropuesta.Pendiente && p.VenceEl > ahora)
            .ExecuteUpdateAsync(
                s => s.SetProperty(p => p.Estado, EstadosDePropuesta.Confirmada)
                    .SetProperty(p => p.IdUsuarioResolvio, idUsuario)
                    .SetProperty(p => p.ResueltaEl, ahora)
                    .SetProperty(p => p.UpdatedAt, ahora),
                ct));

        if (reclamadas == 0)
        {
            throw YaResuelta();
        }

        int? idEntidad;
        try
        {
            using var documento = JsonDocument.Parse(previa.Payload);
            idEntidad = await ejecutor.EjecutarAsync(documento.RootElement.Clone(), ct);
        }
        catch (Exception error) when (SeRechazoAntesDeTenerEfecto(error))
        {
            await RevertirAsync(id, idUsuario);
            throw;
        }

        // Única lectura con seguimiento: después del reclamo, que es quien arbitra la carrera.
        var fila = await db.PropuestasAsistente.FirstAsync(p => p.Id == id, ct);
        fila.AsentarResultado(idEntidad);
        fila.UpdatedAt = ahora;

        var (anterior, nuevo) = PayloadDeAuditoria.ConfirmacionDePropuesta(fila.Tipo, idEntidad);
        auditoria.Registrar(new RegistroDeAuditoria(
            fila.IdTenant, idPuntoVenta: null, AccionAuditada.PropuestaConfirmada, fila.Id, anterior, nuevo));
        await db.SaveChangesAsync(ct);

        return await ObtenerAsync(id, ct);
    }

    public async Task<PropuestaDeAsistente> DescartarAsync(int id, CancellationToken ct = default) =>
        await ResolverDescarteAsync(id, soloPropia: false, ct);

    /// <summary>El descarte del conector: solo las propias. Una ajena responde como si no existiera.</summary>
    public async Task<PropuestaDeAsistente> DescartarPropiaAsync(int id, CancellationToken ct = default) =>
        await ResolverDescarteAsync(id, soloPropia: true, ct);

    private async Task<PropuestaDeAsistente> ResolverDescarteAsync(int id, bool soloPropia, CancellationToken ct)
    {
        var ahora = reloj.Ahora;
        var idUsuario = contexto.UsuarioId;
        var previa = await LeerPuraAsync(id, ct);

        if (soloPropia && previa.IdUsuarioAutor != idUsuario)
        {
            throw ErrorDominio.NoEncontrado($"No existe la propuesta {id}.");
        }

        await ValidarTransicionAsync(previa, p => p.Descartar(idUsuario, ahora), ahora, ct);

        // Sin reintento: el UPDATE y la fila de auditoría van juntos y un intento fallido duplicaría la auditoría.
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            var descartadas = await db.PropuestasAsistente
                .Where(p => p.Id == id && p.Estado == EstadosDePropuesta.Pendiente && p.VenceEl > ahora)
                .ExecuteUpdateAsync(
                    s => s.SetProperty(p => p.Estado, EstadosDePropuesta.Descartada)
                        .SetProperty(p => p.IdUsuarioResolvio, idUsuario)
                        .SetProperty(p => p.ResueltaEl, ahora)
                        .SetProperty(p => p.UpdatedAt, ahora),
                    ct);

            if (descartadas == 0)
            {
                throw YaResuelta();
            }

            var (anterior, nuevo) = PayloadDeAuditoria.DescarteDePropuesta(previa.Tipo);
            auditoria.Registrar(new RegistroDeAuditoria(
                previa.IdTenant, idPuntoVenta: null, AccionAuditada.PropuestaDescartada, id, anterior, nuevo));
            await db.SaveChangesAsync(ct);

            await transaccion.CommitAsync(ct);
        });

        return await ObtenerAsync(id, ct);
    }

    // ---- soporte ------------------------------------------------------------------------------

    private IEjecutorDePropuesta ExigirEjecutor(string tipo) =>
        _ejecutores.TryGetValue(tipo ?? string.Empty, out var ejecutor)
            ? ejecutor
            : throw new ErrorDominio(
                "tipo_de_propuesta_desconocido",
                $"El tipo de propuesta '{tipo}' no existe; los válidos son: {string.Join(", ", _ejecutores.Keys.Order(StringComparer.Ordinal))}.",
                400);

    private static ErrorDominio YaResuelta() =>
        ErrorDominio.Conflicto("propuesta_no_pendiente", "La propuesta ya fue resuelta por otra persona.");

    private static int ExigirLimite(int limite) =>
        limite is >= 1 and <= LimiteMaximo
            ? limite
            : throw new ErrorDominio("limite_invalido", $"limite tiene que estar entre 1 y {LimiteMaximo}.", 400);

    /// <summary>La entidad sin seguimiento: la transición de dominio se aplica sobre esta copia y solo valida; quien persiste
    /// es el UPDATE condicional.</summary>
    private async Task<PropuestaAsistente> LeerPuraAsync(int id, CancellationToken ct) =>
        await db.PropuestasAsistente.AsNoTracking().FirstOrDefaultAsync(p => p.Id == id, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe la propuesta {id}.");

    /// <summary>Aplica la transición a la copia. Si la propuesta venció, deja el estado <c>vencida</c> en la base antes de
    /// rechazar: el rechazo no se pierde con la excepción.</summary>
    private async Task ValidarTransicionAsync(
        PropuestaAsistente previa, Action<PropuestaAsistente> transicion, DateTimeOffset ahora, CancellationToken ct)
    {
        try
        {
            transicion(previa);
        }
        catch (ErrorDominio error) when (error.Codigo == "propuesta_vencida")
        {
            await db.PropuestasAsistente
                .Where(p => p.Id == previa.Id && p.Estado == EstadosDePropuesta.Pendiente && p.VenceEl <= ahora)
                .ExecuteUpdateAsync(
                    s => s.SetProperty(p => p.Estado, EstadosDePropuesta.Vencida)
                        .SetProperty(p => p.ResueltaEl, ahora)
                        .SetProperty(p => p.UpdatedAt, ahora),
                    ct);
            throw;
        }
    }

    /// <summary>Solo un rechazo determinístico del ejecutor permite devolver la fila a pendiente: una regla de negocio (4xx)
    /// o un error de la base que no es transitorio (una restricción), o sea que la operación se rechazó sin dejar efecto.
    /// Un fallo transitorio (el que el manejador central responde como <c>503 resultado_incierto</c>), una cancelación o
    /// cualquier otro error pudo llegar después del commit del ejecutor: devolverla a pendiente permitiría aplicar dos
    /// veces la operación, así que la fila queda <c>confirmada</c> y el error sube.</summary>
    private static bool SeRechazoAntesDeTenerEfecto(Exception error)
    {
        if (FallosTransitorios.EsTransitorioEnLaCadena(error))
        {
            return false;
        }

        if (error is ErrorDominio dominio)
        {
            return dominio.EstadoHttp < 500;
        }

        for (var actual = error; actual is not null; actual = actual.InnerException)
        {
            if (actual is System.Data.Common.DbException { SqlState: not null })
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>El ejecutor rechazó la operación: la fila vuelve a pendiente para que se pueda reintentar. Con <see
    /// cref="CancellationToken.None"/> a propósito: una cancelación de la request no puede dejarla confirmada sin efecto.
    /// Sin reintento, como el reclamo: no es idempotente respecto del estado que otro confirmante pudo haber tomado.</summary>
    private async Task RevertirAsync(int id, int idUsuario)
    {
        try
        {
            var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
            await estrategia.ExecuteAsync(async () => await db.PropuestasAsistente
                .Where(p => p.Id == id && p.Estado == EstadosDePropuesta.Confirmada && p.IdUsuarioResolvio == idUsuario)
                .ExecuteUpdateAsync(
                    s => s.SetProperty(p => p.Estado, EstadosDePropuesta.Pendiente)
                        .SetProperty(p => p.IdUsuarioResolvio, (int?)null)
                        .SetProperty(p => p.ResueltaEl, (DateTimeOffset?)null)
                        .SetProperty(p => p.UpdatedAt, reloj.Ahora),
                    CancellationToken.None));
        }
        catch (Exception error)
        {
            log.LogError(
                error, "No se pudo devolver a pendiente la propuesta {IdPropuesta} después de una ejecución fallida.", id);
        }
    }

    private static IQueryable<PropuestaAsistente> FiltrarPorEstado(
        IQueryable<PropuestaAsistente> consulta, string? estado, DateTimeOffset ahora)
    {
        if (string.IsNullOrWhiteSpace(estado))
        {
            return consulta;
        }

        return estado.Trim() switch
        {
            EstadosDePropuesta.Pendiente => consulta.Where(p => p.Estado == EstadosDePropuesta.Pendiente && p.VenceEl > ahora),
            EstadosDePropuesta.Vencida => consulta.Where(
                p => p.Estado == EstadosDePropuesta.Vencida
                    || (p.Estado == EstadosDePropuesta.Pendiente && p.VenceEl <= ahora)),
            EstadosDePropuesta.Confirmada => consulta.Where(p => p.Estado == EstadosDePropuesta.Confirmada),
            EstadosDePropuesta.Descartada => consulta.Where(p => p.Estado == EstadosDePropuesta.Descartada),
            var otro => throw new ErrorDominio(
                "estado_invalido",
                $"estado '{otro}' no es válido; valores posibles: {string.Join(", ", EstadosDePropuesta.Todos)}.",
                400)
        };
    }

    private IOrderedQueryable<PropuestaAsistente> Ordenar(
        IQueryable<PropuestaAsistente> consulta, OrdenDeListado<ColumnaDeOrden>? orden)
    {
        if (orden is not { } pedido)
        {
            return consulta.OrderByDescending(p => p.CreatedAt);
        }

        return pedido.Columna switch
        {
            ColumnaDeOrden.Id => OrdenarPor.Clave(consulta, p => p.Id, pedido.Descendente),
            ColumnaDeOrden.Tipo => OrdenarPor.Clave(consulta, p => p.Tipo, pedido.Descendente),
            ColumnaDeOrden.Resumen => OrdenarPor.Clave(consulta, p => p.Resumen, pedido.Descendente),
            ColumnaDeOrden.Autor => OrdenarPor.ClaveConVacios(
                consulta, p => db.Usuarios.Where(u => u.Id == p.IdUsuarioAutor).Select(u => u.NombreUsuario).FirstOrDefault(),
                pedido.Descendente),
            ColumnaDeOrden.Estado => OrdenarPor.Clave(consulta, p => p.Estado, pedido.Descendente),
            ColumnaDeOrden.Creada => OrdenarPor.Clave(consulta, p => p.CreatedAt, pedido.Descendente),
            _ => OrdenarPor.Clave(consulta, p => p.VenceEl, pedido.Descendente)
        };
    }

    private sealed record Fila(
        int Id, int IdTenant, string Tipo, string Payload, string Resumen, string Estado, int IdUsuarioAutor,
        string? NombreAutor, DateTimeOffset CreatedAt, DateTimeOffset VenceEl, int? IdUsuarioResolvio,
        DateTimeOffset? ResueltaEl, int? IdEntidadResultante);

    private System.Linq.Expressions.Expression<Func<PropuestaAsistente, Fila>> Proyeccion() =>
        p => new Fila(
            p.Id, p.IdTenant, p.Tipo, p.Payload, p.Resumen, p.Estado, p.IdUsuarioAutor,
            db.Usuarios.Where(u => u.Id == p.IdUsuarioAutor).Select(u => u.NombreUsuario).FirstOrDefault(),
            p.CreatedAt, p.VenceEl, p.IdUsuarioResolvio, p.ResueltaEl, p.IdEntidadResultante);

    private static PropuestaDeAsistente Armar(Fila f, DateTimeOffset ahora)
    {
        var estado = f.Estado == EstadosDePropuesta.Pendiente && f.VenceEl <= ahora ? EstadosDePropuesta.Vencida : f.Estado;
        using var payload = JsonDocument.Parse(f.Payload);

        return new PropuestaDeAsistente(
            f.Id, f.Tipo, f.Resumen, estado, f.IdUsuarioAutor, f.NombreAutor, f.CreatedAt, f.VenceEl,
            f.IdUsuarioResolvio, f.ResueltaEl, f.IdEntidadResultante, payload.RootElement.Clone());
    }
}
