using System.Data.Common;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Articulos;
using Ways.Application.Parametros;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Faltantes;
using Ways.Domain.Reportes;

namespace Ways.Application.Faltantes;

/// <summary>
/// Faltantes (doc 10 §6): el POS los carga y los lee desde su dispositivo, de la empresa de su punto de venta; el back office
/// los agrupa y los marca como repuestos.
/// </summary>
public class ServicioDeFaltantes(
    IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto, ServicioDeParametros parametros)
{
    private const int MaximoDeRenglonesDelPos = 500;

    /// <summary>
    /// Alta idempotente por <c>idLocal</c>. La clave se busca antes de validar el artículo, para que el reenvío de un
    /// faltante ya registrado no dependa de cómo esté el catálogo ahora. Sin transacción propia: es un solo INSERT y el
    /// arbitraje es <c>ux_faltantes_id_local</c>; un reintento de EF sobre un commit ambiguo choca contra el índice y
    /// devuelve la fila ya escrita.
    /// </summary>
    public async Task<FaltanteRegistrado> RegistrarAsync(SolicitudDeFaltante solicitud, CancellationToken ct = default)
    {
        var (idDispositivo, idPuntoVenta, idEmpresa) = await ResolverDispositivoAsync(ct);
        var pedido = ReglaDeFaltantes.Validar(
            solicitud.IdLocal, solicitud.IdArticulo, solicitud.Texto, solicitud.Observacion);
        var idTenant = ExigirTenantDeLaSesion();

        if (await LeerPorIdLocalAsync(idTenant, pedido.IdLocal, ct) is { } existente)
        {
            return await RepetirAsync(existente, pedido, ct);
        }

        var descripcion = pedido.IdArticulo is { } idArticulo
            ? await LeerNombreDelArticuloAsync(idArticulo, idEmpresa, ct)
            : pedido.Texto!;
        var idUsuario = await ResolverUsuarioAsync(solicitud.IdUsuario, ct);

        var momento = reloj.Ahora;
        var faltante = new Faltante
        {
            IdTenant = idTenant,
            IdEmpresa = idEmpresa,
            IdPuntoVenta = idPuntoVenta,
            IdDispositivo = idDispositivo,
            IdUsuario = idUsuario,
            IdArticulo = pedido.IdArticulo,
            Descripcion = descripcion,
            Observacion = pedido.Observacion,
            Fecha = ReglaDeFaltantes.FechaDeCarga(solicitud.Fecha, momento),
            IdLocal = pedido.IdLocal,
            CreatedAt = momento,
            UpdatedAt = momento
        };
        db.Faltantes.Add(faltante);

        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (ex.InnerException is DbException { SqlState: "23505" })
        {
            db.ChangeTracker.Clear();

            if (await LeerPorIdLocalAsync(idTenant, pedido.IdLocal, ct) is not { } ganador)
            {
                throw;
            }

            return await RepetirAsync(ganador, pedido, ct);
        }

        return new FaltanteRegistrado((await ProyectarAsync([faltante], ct))[0], Repetido: false);
    }

    public async Task<ListadoDeFaltantesDePos> ListarDelDispositivoAsync(
        string? estado, CancellationToken ct = default)
    {
        var (_, _, idEmpresa) = await ResolverDispositivoAsync(ct);
        var filtro = ReglaDeFaltantes.LeerEstado(estado);

        var deLaEmpresa = db.Faltantes.AsNoTracking().Where(f => f.IdEmpresa == idEmpresa);

        var renglones = await ConEstado(deLaEmpresa, filtro)
            .OrderByDescending(f => f.Fecha)
            .ThenByDescending(f => f.Id)
            .Take(MaximoDeRenglonesDelPos)
            .ToListAsync(ct);

        return new ListadoDeFaltantesDePos(
            await ProyectarAsync(renglones, ct),
            await ConEstado(deLaEmpresa, EstadoDeFaltante.Pendientes).CountAsync(ct),
            await ConEstado(deLaEmpresa, EstadoDeFaltante.Repuestos).CountAsync(ct));
    }

    /// <summary><paramref name="desde"/> y <paramref name="hasta"/> son días de calendario, inclusivos, en la zona horaria
    /// de cada empresa.</summary>
    public async Task<ListadoDeFaltantes> ListarAsync(
        DateOnly? desde,
        DateOnly? hasta,
        int? idPuntoVenta,
        string? estado,
        string? buscar,
        CancellationToken ct = default)
    {
        var consulta = ConEstado(db.Faltantes.AsNoTracking(), ReglaDeFaltantes.LeerEstado(estado));

        if (idPuntoVenta is { } id)
        {
            consulta = consulta.Where(f => f.IdPuntoVenta == id);
        }

        var faltantes = desde is null && hasta is null
            ? await consulta.ToListAsync(ct)
            : await LeerDelRangoAsync(consulta, desde, hasta, idPuntoVenta, ct);

        var articulos = await LeerArticulosVigentesAsync(faltantes, ct);
        var idsPuntoVenta = faltantes.Select(f => f.IdPuntoVenta).Distinct().ToList();
        var puntosDeVenta = await db.PuntosVenta
            .Where(pv => idsPuntoVenta.Contains(pv.Id))
            .ToDictionaryAsync(pv => pv.Id, pv => pv.Nombre, ct);

        var renglones = faltantes
            .Select(f => new RenglonDeFaltante(
                f.Id,
                f.IdEmpresa,
                f.IdArticulo is { } idArticulo ? articulos.GetValueOrDefault(idArticulo) : null,
                f.Descripcion,
                f.Observacion,
                f.Fecha,
                puntosDeVenta.GetValueOrDefault(f.IdPuntoVenta),
                f.FechaRepuesto is not null))
            .Where(r => AgrupadorDeFaltantes.Coincide(r, buscar));

        return new ListadoDeFaltantes(AgrupadorDeFaltantes.Agrupar(renglones));
    }

    /// <summary>
    /// Marca todos los pendientes del grupo, sin importar los filtros del listado. El <c>UPDATE</c> vuelve a exigir
    /// <c>fecha_repuesto IS NULL</c>: dos marcas simultáneas no se pisan y cada una cuenta solo lo que escribió.
    /// </summary>
    public async Task<ResultadoDeRepuesto> MarcarRepuestoAsync(
        SolicitudDeRepuesto solicitud, CancellationToken ct = default)
    {
        ReglaDeFaltantes.ExigirArticuloOTexto(solicitud.IdArticulo, solicitud.Texto);

        var (pendientes, existeElGrupo) = solicitud.IdArticulo is { } idArticulo
            ? await LeerGrupoDeArticuloAsync(solicitud.IdEmpresa, idArticulo, ct)
            : await LeerGrupoDeTextoAsync(solicitud.IdEmpresa, solicitud.Texto!, ct);

        if (pendientes.Count == 0 && !await existeElGrupo())
        {
            throw ErrorDominio.NoEncontrado("No hay faltantes de ese artículo o texto en la empresa.");
        }

        var momento = reloj.Ahora;
        var idUsuario = contexto.UsuarioId;

        var marcados = await db.Faltantes
            .Where(f => pendientes.Contains(f.Id) && f.FechaRepuesto == null)
            .ExecuteUpdateAsync(
                s => s.SetProperty(f => f.FechaRepuesto, momento)
                    .SetProperty(f => f.IdUsuarioRepuso, idUsuario)
                    .SetProperty(f => f.UpdatedAt, momento),
                ct);

        return new ResultadoDeRepuesto(marcados);
    }

    /// <summary>Los ids pendientes de un grupo y, para cuando no hay ninguno, si el grupo tiene alguna fila.</summary>
    private async Task<(List<int> Pendientes, Func<Task<bool>> Existe)> LeerGrupoDeArticuloAsync(
        int idEmpresa, int idArticulo, CancellationToken ct)
    {
        var grupo = db.Faltantes.Where(f => f.IdEmpresa == idEmpresa
            && f.IdArticulo == idArticulo
            && db.Articulos.Any(a => a.Id == idArticulo));

        var pendientes = await ConEstado(grupo, EstadoDeFaltante.Pendientes).Select(f => f.Id).ToListAsync(ct);

        return (pendientes, () => grupo.AnyAsync(ct));
    }

    private async Task<(List<int> Pendientes, Func<Task<bool>> Existe)> LeerGrupoDeTextoAsync(
        int idEmpresa, string texto, CancellationToken ct)
    {
        var buscado = ReglaDeFaltantes.NormalizarTexto(texto);
        var libres = db.Faltantes.Where(f => f.IdEmpresa == idEmpresa
            && (f.IdArticulo == null || !db.Articulos.Any(a => a.Id == f.IdArticulo)));

        var candidatos = await ConEstado(libres, EstadoDeFaltante.Pendientes)
            .Select(f => new { f.Id, f.Descripcion })
            .ToListAsync(ct);
        var pendientes = candidatos
            .Where(f => ReglaDeFaltantes.NormalizarTexto(f.Descripcion) == buscado)
            .Select(f => f.Id)
            .ToList();

        return (pendientes, async () =>
        {
            // La normalización no se traduce a SQL: se recorren las descripciones distintas hasta la primera coincidencia.
            await foreach (var descripcion in libres.Select(f => f.Descripcion).Distinct().AsAsyncEnumerable()
                .WithCancellation(ct))
            {
                if (ReglaDeFaltantes.NormalizarTexto(descripcion) == buscado)
                {
                    return true;
                }
            }

            return false;
        });
    }

    private async Task<List<Faltante>> LeerDelRangoAsync(
        IQueryable<Faltante> consulta, DateOnly? desde, DateOnly? hasta, int? idPuntoVenta, CancellationToken ct)
    {
        // Con un solo límite, el rango de un día valida y convierte igual; el otro extremo no se aplica.
        var primero = desde ?? hasta!.Value;
        var ultimo = hasta ?? desde!.Value;
        RangoDeReporte.Crear(primero, ultimo, Granularidad.Dia, TimeZoneInfo.Utc);

        // Los extremos del calendario no tienen medianoche siguiente ni, según la zona, instante UTC.
        if (primero == DateOnly.MinValue || ultimo == DateOnly.MaxValue)
        {
            throw new ErrorDominio("rango_invalido", "Las fechas del rango están fuera del calendario admitido.", 400);
        }

        var empresas = await consulta.Select(f => f.IdEmpresa).Distinct().ToListAsync(ct);
        var faltantes = new List<Faltante>();

        foreach (var idEmpresa in empresas)
        {
            var resuelto = await parametros.ResolverAsync(
                ParametroConocido.ZonaHoraria.Clave, idEmpresa, idPuntoVenta, ct);
            var zona = TimeZoneInfo.FindSystemTimeZoneById(JsonSerializer.Deserialize<string>(resuelto.Valor)!);
            var rango = RangoDeReporte.Crear(primero, ultimo, Granularidad.Dia, zona);
            var delRango = consulta.Where(f => f.IdEmpresa == idEmpresa);

            if (desde is not null)
            {
                var inicio = rango.DesdeUtc;
                delRango = delRango.Where(f => f.Fecha >= inicio);
            }

            if (hasta is not null)
            {
                var fin = rango.HastaUtcExclusivo;
                delRango = delRango.Where(f => f.Fecha < fin);
            }

            faltantes.AddRange(await delRango.ToListAsync(ct));
        }

        return faltantes;
    }

    private static IQueryable<Faltante> ConEstado(IQueryable<Faltante> consulta, EstadoDeFaltante estado) =>
        estado switch
        {
            EstadoDeFaltante.Pendientes => consulta.Where(f => f.FechaRepuesto == null),
            EstadoDeFaltante.Repuestos => consulta.Where(f => f.FechaRepuesto != null),
            _ => consulta
        };

    /// <summary>El dispositivo, su punto de venta y su empresa. Un dispositivo revocado es invisible por la baja lógica y
    /// responde el mismo 403 que la falta de claim (mismo criterio que <c>ServicioDeRendicionDeCola</c>).</summary>
    private async Task<(int IdDispositivo, int IdPuntoVenta, int IdEmpresa)> ResolverDispositivoAsync(
        CancellationToken ct)
    {
        var idDispositivo = contexto.IdDispositivo
            ?? throw new ErrorDominio("prohibido", "Esta operación requiere un dispositivo autenticado.", 403);

        var idPuntoVenta = await db.Dispositivos
            .Where(d => d.Id == idDispositivo)
            .Select(d => (int?)d.IdPuntoVenta)
            .FirstOrDefaultAsync(ct)
            ?? throw new ErrorDominio("prohibido", "Este dispositivo ya no está vigente.", 403);

        var idEmpresa = await db.PuntosVenta
            .Where(pv => pv.Id == idPuntoVenta)
            .Select(pv => (int?)pv.IdEmpresa)
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {idPuntoVenta}.");

        return (idDispositivo, idPuntoVenta, idEmpresa);
    }

    /// <summary>Un usuario del mismo tenant, aunque esté dado de baja o inactivo: lo anotado sin conexión no se puede
    /// perder. El de la sesión no se vuelve a comprobar.</summary>
    private async Task<int> ResolverUsuarioAsync(int? declarado, CancellationToken ct)
    {
        if (declarado is not { } idUsuario || idUsuario == contexto.UsuarioId)
        {
            return contexto.UsuarioId;
        }

        // Se ignora solo la baja lógica: el filtro de tenant deja afuera a los usuarios de otro tenant y de plataforma.
        var esDelTenant = await db.Usuarios
            .IgnoreQueryFilters(["BajaLogica"])
            .AnyAsync(u => u.Id == idUsuario, ct);

        return esDelTenant
            ? idUsuario
            : throw new ErrorDominio("referencia_invalida", "El usuario indicado no existe.", 400);
    }

    /// <summary>Un artículo dado de baja se acepta: lo anotado sin conexión no se puede perder.</summary>
    private async Task<string> LeerNombreDelArticuloAsync(int idArticulo, int idEmpresa, CancellationToken ct) =>
        await db.Articulos
            .IgnoreQueryFilters(["BajaLogica"])
            .DisponibleEnEmpresa(db, idEmpresa)
            .Where(a => a.Id == idArticulo)
            .Select(a => a.Nombre)
            .FirstOrDefaultAsync(ct)
        ?? throw new ErrorDominio("referencia_invalida", "El artículo indicado no existe.", 400);

    private async Task<Faltante?> LeerPorIdLocalAsync(int idTenant, Guid idLocal, CancellationToken ct) =>
        await db.Faltantes
            .IgnoreQueryFilters(["BajaLogica"])
            .AsNoTracking()
            .FirstOrDefaultAsync(f => f.IdTenant == idTenant && f.IdLocal == idLocal, ct);

    private async Task<FaltanteRegistrado> RepetirAsync(
        Faltante existente, PedidoDeFaltante pedido, CancellationToken ct)
    {
        var mismosDatos = existente.IdArticulo == pedido.IdArticulo
            && (pedido.IdArticulo is not null || existente.Descripcion == pedido.Texto)
            && existente.Observacion == pedido.Observacion;

        if (!mismosDatos)
        {
            throw ErrorDominio.Conflicto(
                "clave_de_idempotencia_reutilizada", "Ese idLocal ya se usó para otro faltante.");
        }

        return new FaltanteRegistrado((await ProyectarAsync([existente], ct))[0], Repetido: true);
    }

    private async Task<Dictionary<int, ArticuloDeFaltante>> LeerArticulosVigentesAsync(
        IReadOnlyCollection<Faltante> faltantes, CancellationToken ct)
    {
        var ids = faltantes.Select(f => f.IdArticulo).OfType<int>().Distinct().ToList();

        return await db.Articulos
            .Where(a => ids.Contains(a.Id))
            .Select(a => new ArticuloDeFaltante(a.Id, a.CodigoInterno, a.Nombre))
            .ToDictionaryAsync(a => a.Id, ct);
    }

    private async Task<IReadOnlyList<FaltanteDePos>> ProyectarAsync(
        IReadOnlyCollection<Faltante> faltantes, CancellationToken ct)
    {
        var articulos = await LeerArticulosVigentesAsync(faltantes, ct);
        var idsUsuario = faltantes.Select(f => f.IdUsuario).Distinct().ToList();
        var usuarios = await db.Usuarios
            .Where(u => idsUsuario.Contains(u.Id))
            .ToDictionaryAsync(u => u.Id, u => u.NombreUsuario, ct);

        return faltantes
            .Select(f =>
            {
                var articulo = f.IdArticulo is { } id ? articulos.GetValueOrDefault(id) : null;

                return new FaltanteDePos(
                    f.Id,
                    f.IdLocal,
                    f.Fecha,
                    articulo?.Id,
                    articulo?.Codigo,
                    articulo?.Nombre ?? f.Descripcion,
                    f.Observacion,
                    usuarios.GetValueOrDefault(f.IdUsuario),
                    f.FechaRepuesto is not null);
            })
            .ToList();
    }

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            ?? throw new InvalidOperationException(
                "ServicioDeFaltantes requiere un actor de tenant; las policies de sus rutas no admiten plataforma.");
}
