using System.Data;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Combos;
using Ways.Application.Precios;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Ofertas;
using Ways.Domain.Precios;
using Ways.Domain.Ventas;

namespace Ways.Application.Ofertas;

/// <summary>
/// ABM de ofertas + targeting de listas vía <c>ofertas_listas</c> (design decision 6: entidad/
/// servicio dedicados, <c>Oferta</c> NO extiende <c>ServicioDeCatalogo&lt;T,TListado,TAlta&gt;</c>
/// — <c>nombre</c> es una etiqueta de ticket deliberadamente no única, y las dos CHECKs de
/// exclusividad más la junction son la misma clase de divergencia que ya tomaron
/// <see cref="Articulos.ServicioDeArticulos"/>/<see cref="Precios.ServicioDePrecios"/>).
/// Autorización: <c>Politicas.GestionDeCatalogo</c> aplicada en la capa de API.
///
/// Todo camino de escritura pasa por las cinco guardas de <see cref="ReglaDeOfertas"/> (pura,
/// sin DB) ANTES de tocar la fila (design: Protection Rules) — las cuatro CHECKs de esquema
/// quedan como defensa en profundidad, alcanzable solo por una escritura cruda/fuera de banda.
///
/// El alta abre transacción explícita (mismo patrón que
/// <see cref="Articulos.ServicioDeArticulos.CrearAsync"/>): necesita el <c>Id</c> autogenerado
/// de la oferta antes de poder insertar las filas de <see cref="OfertaLista"/> que la referencian,
/// así que hacen falta dos <c>SaveChangesAsync</c> atómicos entre sí.
///
/// (judgment-day, item 1) <see cref="ActualizarAsync"/> TAMBIÉN abre transacción explícita —
/// contrario a lo que decía este comentario antes del fix: el "un solo SaveChangesAsync ya es
/// atómico" solo protegía el replace-set CONTRA SÍ MISMO, no contra otro PUT concurrente
/// leyendo <c>filasActuales</c> ANTES de que el primero comiteara. Dos PUT concurrentes con
/// targets DISTINTOS (p.ej. A → [1], B → [2]) pasaban las dos por un <c>filasActuales</c> vacío,
/// y el orden de commit determinaba cuál sobrevivía — sin lock, ninguna elegía "la última en
/// escribir gana" de forma confiable, y en el peor caso (B comitea, A comitea después con un
/// DELETE que ya no afecta ninguna fila) el DELETE de A no fallaba pero tampoco revertía el
/// INSERT de B, dejando la UNIÓN de ambos targets persistida — lost update silencioso. Mismo
/// mecanismo que <see cref="Precios.ServicioDePrecios.AbrirNuevoPrecioAsync"/> lo resuelve acá:
/// <see cref="TomarLockDeOfertaAsync"/> toma un <c>pg_advisory_xact_lock</c> determinístico por
/// <c>(idTenant, idOferta)</c> ANTES de releer <c>filasActuales</c> — el segundo llamador espera
/// a que el primero comitee, y al retomar el lock ve el estado YA COMITEADO, así que hace un
/// reemplazo limpio en vez de competir a ciegas ("último committer gana", nunca una unión, nunca
/// un DELETE de 0 filas). Esto mueve <see cref="ActualizarAsync"/> completo fuera del proveedor
/// InMemory (mismo "transaction-blocked-provider caveat" que <see cref="CrearAsync"/>/
/// <c>ServicioDeArticulosTests</c>) — las pruebas de <c>ServicioDeOfertasTests</c> que cubrían el
/// replace-set persistido se movieron a <c>OfertasEndpointsTests</c> (Postgres real).
///
/// (judgment-day ronda 2, item 1 — CRITICAL) El lock de <see cref="ActualizarAsync"/> serializaba
/// PUT contra PUT, pero no PUT contra <see cref="EliminarAsync"/>: ese último ni abría transacción
/// ni tomaba el lock, así que un PUT podía leer la oferta viva, un DELETE concurrente comiteaba
/// primero (fuera de cualquier lock), y el PUT — que nunca volvía a chequear <c>DeletedAt</c> —
/// terminaba pisando los campos editables sobre una fila YA ELIMINADA (ghost edit: 200 del PUT +
/// <c>deleted_at</c> seteado, sin que ninguno de los dos escritores fallara). Ahora
/// <see cref="EliminarAsync"/> abre la MISMA transacción explícita y toma el MISMO
/// <see cref="TomarLockDeOfertaAsync"/> ANTES de leer la fila, y <see cref="ActualizarAsync"/>
/// hace lo mismo — cualquiera de los dos que pierda la carrera del lock ve el estado YA COMITEADO
/// por el otro.
///
/// Ese último fix llegó primero como un <c>EXISTS</c> plano después del lock, y con él quedó
/// abierta la mitad silenciosa del problema: el <c>EXISTS</c> cerraba el ghost edit, pero la
/// entidad que se MUTABA seguía siendo la trackeada desde ANTES de la transacción, o sea la foto
/// que EF usa como valor ORIGINAL para detectar cambios. Un campo cuyo valor pedido coincidía con
/// esa foto vieja quedaba FUERA del <c>UPDATE</c>, así que dos PUT serializados por el lock
/// terminaban con el campo del ganador intacto y un 200 mintiéndole al perdedor. Hoy las dos
/// escrituras tienen UNA sola lectura de la fila, nacida adentro de la transacción y después del
/// lock: una relectura extra no alcanzaría, porque resuelve contra el identity map y devuelve la
/// misma instancia vieja.</summary>
public class ServicioDeOfertas(
    IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto, ServicioDePrecios servicioDePrecios)
{
    /// <summary>Sin filtro de <c>Activo</c> (a diferencia de <c>ServicioDeCatalogo</c>) —
    /// mismo criterio que <c>ArticuloListado</c>: el filtro global de baja lógica ya deja
    /// afuera las eliminadas, y una oferta inactiva sigue siendo administrable desde el
    /// listado. <see cref="OfertaListado.IdsListas"/> vacío por fila (evita el N+1 de una
    /// query por oferta listada, mismo criterio que <c>ArticuloListado.IdsEmpresas</c>).
    /// Con <paramref name="idArticulo"/> lista solo las ofertas que tocan a ese artículo: las de alcance
    /// artículo propias y, si el artículo tiene familia, las de alcance esa familia. Un artículo inexistente, dado de baja
    /// o de otro tenant rinde la lista vacía (no un 404: el filtro no distingue "sin ofertas" de "sin artículo").</summary>
    public async Task<IReadOnlyList<OfertaListado>> ListarAsync(
        bool incluirEliminados = false, int? idArticulo = null, CancellationToken ct = default)
    {
        var query = db.Ofertas.AsQueryable();

        if (incluirEliminados)
        {
            query = query.IgnoreQueryFilters(["BajaLogica"]);
        }

        if (idArticulo is { } idPedido)
        {
            var articulo = await db.Articulos
                .Where(a => a.Id == idPedido)
                .Select(a => new { a.IdFamilia })
                .FirstOrDefaultAsync(ct);

            if (articulo is null)
            {
                return [];
            }

            var idFamilia = articulo.IdFamilia;
            query = query.Where(o => o.IdArticulo == idPedido || (idFamilia != null && o.IdFamilia == idFamilia));
        }

        var items = await query.OrderBy(o => o.Nombre).ToListAsync(ct);

        var idsArticulo = items.Where(o => o.IdArticulo is not null).Select(o => o.IdArticulo!.Value).Distinct().ToList();
        var nombresDeArticulo = idsArticulo.Count == 0
            ? new Dictionary<int, string>()
            : await db.Articulos
                .Where(a => idsArticulo.Contains(a.Id))
                .ToDictionaryAsync(a => a.Id, a => a.Nombre, ct);

        return items
            .Select(o => Proyectar(o, Array.Empty<int>()) with
            {
                NombreArticulo = o.IdArticulo is { } idArticuloDeOferta && nombresDeArticulo.TryGetValue(idArticuloDeOferta, out var nombre)
                    ? nombre
                    : null
            })
            .ToList();
    }

    private const int MaximoDeArticulosVigentes = 200;

    /// <summary>
    /// Las ofertas vivas de cada artículo pedido por cualquier alcance (artículo, grupo, categoría con sus ancestros,
    /// familia), SIN mirar la cantidad: las ofertas por volumen salen con su <c>cantidad_minima</c> para que el POS las
    /// muestre. Mismo filtro que la resolución —activa, empresa, lista objetivo, día, fechas y horas en la hora local del
    /// servidor— porque comparte <see cref="CargarAlcancesAsync"/>, <see cref="CargarCandidatasAsync"/> y
    /// <see cref="ResolvedorDeOfertas.CoincideSinCantidad"/>. Query-only: 4 consultas fijas, sin importar la cantidad de
    /// artículos. Los artículos inexistentes y los que no tienen ofertas no aparecen.
    /// </summary>
    public async Task<IReadOnlyList<OfertasVigentesDeArticulo>> ListarVigentesAsync(
        SolicitudDeVigentes? solicitud, CancellationToken ct = default)
    {
        var ids = solicitud?.IdsArticulos;
        if (ids is null || ids.Count == 0)
        {
            throw new ErrorDominio("ids_articulos_requeridos", "El campo 'idsArticulos' es obligatorio.", 400);
        }

        if (ids.Count > MaximoDeArticulosVigentes)
        {
            throw new ErrorDominio(
                "ids_articulos_excedidos",
                $"Se pueden consultar hasta {MaximoDeArticulosVigentes} artículos por pedido.",
                400);
        }

        if (ids.Any(id => id <= 0) || ids.Distinct().Count() != ids.Count)
        {
            throw new ErrorDominio(
                "ids_articulos_invalidos", "Los ids de artículo tienen que ser positivos y no repetirse.", 400);
        }

        if (solicitud!.IdEmpresa <= 0)
        {
            throw new ErrorDominio("empresa_requerida", "El campo 'idEmpresa' es obligatorio.", 400);
        }

        var alcances = await CargarAlcancesAsync(ids, exigirTodos: false, ct);
        var candidatas = await CargarCandidatasAsync(ids, alcances, [solicitud.IdEmpresa], ct);
        var (fecha, hora, diaSemana) = DescomponerHoraLocal(solicitud.Momento ?? reloj.Ahora);
        var idListaPrecio = solicitud.IdListaPrecio;

        // La consulta de candidatas ya dejó solo las de todo el tenant y las de esta empresa.
        var delEmpresa = candidatas.Select(c => c.Candidata).ToList();

        var resultado = new List<OfertasVigentesDeArticulo>();
        foreach (var idArticulo in ids)
        {
            if (!alcances.PorArticulo.TryGetValue(idArticulo, out var alcance))
            {
                continue;
            }

            // Sin cantidad ni precio que resolver: la línea solo lleva el alcance y el momento.
            var linea = new LineaAResolver(
                idArticulo, alcance.IdGrupo, alcance.IdsCategorias, idListaPrecio ?? 0, 1m, 0m,
                fecha, hora, diaSemana, alcance.IdFamilia, 1m);

            var ofertas = delEmpresa
                .Where(c => ResolvedorDeOfertas.CoincideSinCantidad(linea, c, considerarLista: idListaPrecio is not null))
                .OrderByDescending(c => c.Prioridad)
                .ThenBy(c => c.Id)
                .Select(ProyectarVigente)
                .ToList();

            if (ofertas.Count > 0)
            {
                resultado.Add(new OfertasVigentesDeArticulo(idArticulo, ofertas));
            }
        }

        return resultado;
    }

    private static OfertaVigenteDto ProyectarVigente(OfertaCandidata c) => new(
        c.Id, c.Nombre, NombreDeAlcance(c.Alcance), c.CantidadMinima, c.SoloMultiplos,
        c.Beneficio.Porcentaje, c.Beneficio.PrecioUnitario, c.Beneficio.ImporteFijo, c.FechaHasta, c.Acumulable);

    private static string NombreDeAlcance(AlcanceDeOferta alcance) =>
        alcance.IdArticulo is not null ? "Articulo"
        : alcance.IdGrupo is not null ? "Grupo"
        : alcance.IdFamilia is not null ? "Familia"
        : "Categoria";

    public async Task<OfertaListado> ObtenerAsync(int id, CancellationToken ct = default)
    {
        var oferta = await BuscarAsync(id, ct);
        var idsListas = await IdsListasDeAsync(oferta.Id, ct);

        return Proyectar(oferta, idsListas);
    }

    public async Task<OfertaListado> CrearAsync(AltaOferta datos, CancellationToken ct = default)
    {
        var nombre = NormalizarRequerido(datos.Nombre, "nombre", 150);
        var diasSemana = ConvertirDiasSemana(datos.DiasSemana);
        var idsListas = datos.IdsListas?.Distinct().ToList();

        var oferta = new Oferta
        {
            Nombre = nombre,
            IdEmpresa = datos.IdEmpresa,
            IdArticulo = datos.IdArticulo,
            IdGrupo = datos.IdGrupo,
            IdCategoria = datos.IdCategoria,
            IdFamilia = datos.IdFamilia,
            FechaDesde = datos.FechaDesde,
            FechaHasta = datos.FechaHasta,
            HoraDesde = datos.HoraDesde,
            HoraHasta = datos.HoraHasta,
            DiasSemana = diasSemana,
            CantidadMinima = datos.CantidadMinima,
            PrecioUnitario = datos.PrecioUnitario,
            Porcentaje = datos.Porcentaje,
            ImporteFijo = datos.ImporteFijo,
            Prioridad = datos.Prioridad,
            Acumulable = datos.Acumulable,
            Activo = datos.Activo,
            DisponibleOnline = datos.DisponibleOnline,
            SoloMultiplos = datos.SoloMultiplos
        };

        var alcance = ValidarInvariantes(oferta);

        await ExigirAlcanceValidoAsync(alcance, ct);
        await ExigirEmpresaValidaAsync(datos.IdEmpresa, ct);

        if (idsListas is { Count: > 0 })
        {
            await ExigirListasValidasAsync(idsListas, ct);
        }

        var idTenant = ExigirTenantDeLaSesion();

        var ahora = reloj.Ahora;
        oferta.CreatedAt = ahora;
        oferta.UpdatedAt = ahora;

        // Sin reintento: `AgregarFilasDeListas` construye una OfertaLista NUEVA en cada intento y
        // no hay clave de idempotencia — un reintento duplicaría las filas de targeting (la PK
        // las convierte en un 409 falso sobre un alta que quizás ya persistió).
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        return await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            db.Ofertas.Add(oferta);
            await db.SaveChangesAsync(ct);

            if (idsListas is { Count: > 0 })
            {
                AgregarFilasDeListas(oferta.Id, idTenant, idsListas);
                await db.SaveChangesAsync(ct);
            }

            await transaccion.CommitAsync(ct);

            return Proyectar(oferta, (IReadOnlyList<int>?)idsListas ?? Array.Empty<int>());
        });
    }

    public async Task<OfertaListado> ActualizarAsync(int id, EdicionOferta datos, CancellationToken ct = default)
    {
        // Fast-path del 404 (judgment-day): preserva el orden observable que había cuando la lectura
        // de la oferta vivía acá arriba — un id inexistente o de otro tenant rinde 404 aunque el body
        // sea inválido, nunca 400. Mover esa lectura adentro de la transacción había invertido esa
        // precedencia sin que ningún test lo fijara, y esta escritura no tiene por qué cambiar
        // códigos de estado: lo único que vino a cambiar es la concurrencia.
        //
        // EXISTS y no una entidad, a propósito: no materializa nada, así que no puede ensuciar vía el
        // identity map la lectura de abajo. Y best-effort a propósito, igual que el pre-chequeo de
        // ServicioDeDispositivos.CrearAsync: la AUTORIDAD sigue siendo BuscarAsync bajo el lock —este
        // EXISTS no puede ver una baja que comitee después de él, que es justo la carrera que el
        // ghost edit necesita y que el test de PUT×DELETE sigue matando.
        if (!await db.Ofertas.AnyAsync(o => o.Id == id, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe la oferta {id}.");
        }

        var nombre = NormalizarRequerido(datos.Nombre, "nombre", 150);
        var diasSemana = ConvertirDiasSemana(datos.DiasSemana);
        var idsListas = datos.IdsListas?.Distinct().ToList();

        // Validar sobre un candidato transitorio (nunca agregado al DbSet) antes de asignar nada a
        // la fila: si ReglaDeOfertas rechaza el shape, no queda ninguna mutación a medio aplicar
        // sobre la entidad. Ese es el espíritu que comparte con ServicioDeArticulos.ActualizarAsync
        // —validar los datos crudos antes de asignar ningún campo—, y es lo único que comparte: ahí
        // la entidad se lee primero y acá recién después del lock, así que la comparación NO alcanza
        // para justificar este orden respecto de la LECTURA. El orden respecto de la lectura lo
        // decide el lock (ver el bloque de abajo), no este bloque.
        var candidato = new Oferta
        {
            Nombre = nombre,
            IdEmpresa = datos.IdEmpresa,
            IdArticulo = datos.IdArticulo,
            IdGrupo = datos.IdGrupo,
            IdCategoria = datos.IdCategoria,
            IdFamilia = datos.IdFamilia,
            FechaDesde = datos.FechaDesde,
            FechaHasta = datos.FechaHasta,
            HoraDesde = datos.HoraDesde,
            HoraHasta = datos.HoraHasta,
            DiasSemana = diasSemana,
            CantidadMinima = datos.CantidadMinima,
            PrecioUnitario = datos.PrecioUnitario,
            Porcentaje = datos.Porcentaje,
            ImporteFijo = datos.ImporteFijo,
            Prioridad = datos.Prioridad,
            Acumulable = datos.Acumulable,
            Activo = datos.Activo,
            SoloMultiplos = datos.SoloMultiplos == true
        };

        var alcance = ValidarInvariantes(candidato);

        await ExigirAlcanceValidoAsync(alcance, ct);
        await ExigirEmpresaValidaAsync(datos.IdEmpresa, ct);

        if (idsListas is { Count: > 0 })
        {
            await ExigirListasValidasAsync(idsListas, ct);
        }

        var idTenant = ExigirTenantDeLaSesion();

        // Sin reintento: `AgregarFilasDeListas` construye una OfertaLista NUEVA en cada intento y
        // no hay clave de idempotencia — un reintento duplicaría las filas de targeting.
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        return await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            // (judgment-day, item 1) Lock ANTES de tocar nada de ofertas_listas — serializa
            // cualquier otro PUT concurrente sobre la MISMA oferta, exista o no una fila de
            // targeting todavía. Recién con el lock tomado es seguro releer filasActuales:
            // ningún otro escritor puede estar reemplazando el subconjunto en simultáneo.
            await TomarLockDeOfertaAsync(idTenant, id, ct);

            // (judgment-day ronda 2, item 1 — CRITICAL) La ÚNICA lectura de la oferta nace acá,
            // DESPUÉS del lock, y es exactamente la instancia que se muta abajo. Antes había dos:
            // una pre-transacción (la que se mutaba) y un EXISTS plano en este lugar. Esa forma
            // cerraba el ghost edit —un DELETE concurrente que gana el lock y comitea primero deja
            // la fila con `deleted_at` en la base mientras la instancia vieja sigue "viva" en el
            // identity map— pero dejaba abierto un lost update SILENCIOSO: esa foto pre-lock es el
            // valor ORIGINAL de EF para la detección de cambios, así que un campo cuyo valor pedido
            // coincide con la foto vieja queda FUERA del UPDATE. Dos PUT concurrentes sobre la
            // MISMA oferta —serializados por este mismo advisory lock— terminaban con el campo del
            // ganador intacto y un 200 que devolvía el valor que el perdedor creía haber escrito.
            //
            // Una SEGUNDA lectura no arreglaría nada: con la instancia ya trackeada, la relectura
            // resuelve contra el identity map y devuelve la MISMA foto vieja. Tiene que ser una
            // sola y nacer acá. `BuscarAsync` aplica el filtro `BajaLogica`, así que cubre el mismo
            // 404 uniforme (ADR-8) que cubría el EXISTS para el caso "borrada por otro escritor
            // mientras esperaba el lock".
            var oferta = await BuscarAsync(id, ct);

            oferta.Nombre = candidato.Nombre;
            oferta.IdEmpresa = candidato.IdEmpresa;
            oferta.IdArticulo = candidato.IdArticulo;
            oferta.IdGrupo = candidato.IdGrupo;
            oferta.IdCategoria = candidato.IdCategoria;
            oferta.IdFamilia = candidato.IdFamilia;
            oferta.FechaDesde = candidato.FechaDesde;
            oferta.FechaHasta = candidato.FechaHasta;
            oferta.HoraDesde = candidato.HoraDesde;
            oferta.HoraHasta = candidato.HoraHasta;
            oferta.DiasSemana = candidato.DiasSemana;
            oferta.CantidadMinima = candidato.CantidadMinima;
            oferta.PrecioUnitario = candidato.PrecioUnitario;
            oferta.Porcentaje = candidato.Porcentaje;
            oferta.ImporteFijo = candidato.ImporteFijo;
            oferta.Prioridad = candidato.Prioridad;
            oferta.Acumulable = candidato.Acumulable;
            oferta.Activo = candidato.Activo;

            // Omitido ⇒ conserva el valor guardado (un cliente anterior al campo no la saca de la tienda).
            oferta.DisponibleOnline = datos.DisponibleOnline ?? oferta.DisponibleOnline;

            // Omitido ⇒ conserva el valor guardado; sin cantidad mínima no hay grupos que contar y la oferta queda común.
            oferta.SoloMultiplos = candidato.CantidadMinima is not null && (datos.SoloMultiplos ?? oferta.SoloMultiplos);
            oferta.UpdatedAt = reloj.Ahora;

            // Reemplaza el subconjunto entero (INSERT/DELETE físico, sin historial que preservar
            // — OfertaLista es PK-only, Slice 1): design: Protection Rules, "Lista set
            // replacement is atomic". Releído DESPUÉS del lock (judgment-day, item 1) — un
            // segundo llamador que esperó el lock ve acá el estado YA COMITEADO por el primero,
            // nunca la foto vieja que produciría la unión de ambos targets o un DELETE de 0
            // filas.
            var filasActuales = await db.OfertasListas.Where(ol => ol.IdOferta == id).ToListAsync(ct);
            db.OfertasListas.RemoveRange(filasActuales);

            if (idsListas is { Count: > 0 })
            {
                AgregarFilasDeListas(id, idTenant, idsListas);
            }

            await db.SaveChangesAsync(ct);
            await transaccion.CommitAsync(ct);

            return Proyectar(oferta, (IReadOnlyList<int>?)idsListas ?? Array.Empty<int>());
        });
    }

    /// <summary>Baja lógica: escribe <c>deleted_at</c>, no borra la fila. Las filas de
    /// <see cref="OfertaLista"/> asociadas quedan como están — sin cascada, mismo criterio que
    /// <see cref="Articulos.ServicioDeArticulos.EliminarAsync"/> con
    /// <see cref="Domain.Articulos.ArticuloEmpresa"/>.
    ///
    /// (judgment-day ronda 2, item 1 — CRITICAL) Misma estrategia sin reintento + transacción
    /// explícita que <see cref="ActualizarAsync"/>/<see cref="CrearAsync"/>, con el
    /// <c>pg_advisory_xact_lock</c> de <see cref="TomarLockDeOfertaAsync"/> tomado ANTES de leer
    /// la fila: antes de este fix, el DELETE no abría transacción propia ni tomaba ningún lock, así
    /// que un PUT concurrente podía leer la oferta ANTES de que este DELETE comiteara, pisar
    /// campos editables con su propio <c>SaveChangesAsync</c> DESPUÉS, y dejar la fila con
    /// <c>deleted_at</c> seteado (por este DELETE) a la vez que los campos frescos del PUT
    /// (ghost edit — ninguno de los dos escritores fallaba). Con el lock, el DELETE solo lee la
    /// fila DESPUÉS de tomarlo — si un PUT lo tiene tomado, este DELETE espera hasta que
    /// comitee y recién ahí lee y marca el estado YA COMITEADO, nunca una foto vieja.</summary>
    public async Task EliminarAsync(int id, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();

        // Sin reintento (ef-retry-safe-writes, forma (b)): tras un commit ambiguo el reintento
        // vuelve a leer la fila por BuscarAsync, que filtra BajaLogica, y responde 404 a una baja
        // que en verdad tuvo éxito.
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            await TomarLockDeOfertaAsync(idTenant, id, ct);

            var oferta = await BuscarAsync(id, ct);

            var ahora = reloj.Ahora;
            oferta.DeletedAt = ahora;
            oferta.UpdatedAt = ahora;

            await db.SaveChangesAsync(ct);
            await transaccion.CommitAsync(ct);
        });
    }

    /// <summary>
    /// Resolución batch, query-only (task 3.5; design: Technical Approach — "7 constant queries
    /// per resolution call, independent of N articles × M listas"; spec: resolucion-de-ofertas /
    /// Batch Input Shape). NUNCA escribe: ni acá ni en <see cref="ResolvedorDeOfertas"/> hay un
    /// <c>SaveChangesAsync</c> — el resultado se reporta, nunca se persiste (spec: Applied
    /// Ofertas Are Reported, Never Persisted).
    ///
    /// <para>Todo el acceso a datos vive en <see cref="ConstruirContextoAsync"/> (presupuesto de
    /// consultas documentado ahí), COMPARTIDO con <see cref="ResolverConEscalonesAsync"/>: este
    /// método resuelve exactamente una vez por línea a la cantidad pedida y no calcula
    /// escalones.</para>
    ///
    /// <para>Hora local (design: Open Questions, "server-configured local time" v1): el único
    /// <paramref name="momento"/> del lote se descompone UNA vez con <see cref="TimeZoneInfo.Local"/>
    /// — no hay huso horario de tenant modelado todavía.</para>
    /// </summary>
    public Task<IReadOnlyList<ResultadoDeResolucion>> ResolverDocumentoAsync(
        IReadOnlyList<LineaDeResolucion>? lineas, DateTimeOffset? momento, CancellationToken ct = default) =>
        ResolverAsync(lineas, momento, agregarPorFamilia: true, aplicarListaAlImporte: true, ct);

    /// <summary>Igual que <see cref="ResolverDocumentoAsync"/> pero el importe de una línea por importe se toma tal cual,
    /// aunque la lista del cliente sea derivada: es el de una devolución, que reembolsa exactamente lo que se cobró (el
    /// precio unitario guardado de la venta ya lleva el porcentaje de la lista) y no puede aplicarlo de nuevo.</summary>
    public Task<IReadOnlyList<ResultadoDeResolucion>> ResolverDocumentoConImporteCobradoAsync(
        IReadOnlyList<LineaDeResolucion>? lineas, DateTimeOffset? momento, CancellationToken ct = default) =>
        ResolverAsync(lineas, momento, agregarPorFamilia: true, aplicarListaAlImporte: false, ct);

    /// <summary>Despacha según <see cref="SolicitudDeResolucion.Agregacion"/>. Un valor numérico fuera
    /// del enum (el binding JSON acepta enteros) se rechaza: ningún valor llega al servicio sin uso.</summary>
    public Task<IReadOnlyList<ResultadoDeResolucion>> ResolverSolicitudAsync(
        SolicitudDeResolucion solicitud, CancellationToken ct = default) =>
        solicitud.Agregacion switch
        {
            AgregacionDeResolucion.Documento => ResolverDocumentoAsync(solicitud.Lineas, solicitud.Momento, ct),
            AgregacionDeResolucion.PorLinea => ResolverPorLineaAsync(solicitud.Lineas, solicitud.Momento, ct),
            _ => throw new ErrorDominio(
                "agregacion_invalida", "La agregación debe ser 'Documento' o 'PorLinea'.", 400),
        };

    /// <summary>Igual que <see cref="ResolverDocumentoAsync"/> pero cada línea se resuelve con SU
    /// cantidad, sin sumar la familia: para lotes que no son un documento (una etiqueta precia UNA
    /// unidad de UN artículo). Elegir entre las dos es decisión explícita del llamador.</summary>
    public Task<IReadOnlyList<ResultadoDeResolucion>> ResolverPorLineaAsync(
        IReadOnlyList<LineaDeResolucion>? lineas, DateTimeOffset? momento, CancellationToken ct = default) =>
        ResolverAsync(lineas, momento, agregarPorFamilia: false, aplicarListaAlImporte: true, ct);

    private async Task<IReadOnlyList<ResultadoDeResolucion>> ResolverAsync(
        IReadOnlyList<LineaDeResolucion>? lineas, DateTimeOffset? momento, bool agregarPorFamilia,
        bool aplicarListaAlImporte, CancellationToken ct) =>
        (await ResolverConContextoAsync(lineas, momento, agregarPorFamilia, ct, aplicarListaAlImporte)).Resultados;

    private async Task<(IReadOnlyList<ResultadoDeResolucion> Resultados, ContextoDeResolucion? Contexto)>
        ResolverConContextoAsync(
            IReadOnlyList<LineaDeResolucion>? lineas, DateTimeOffset? momento, bool agregarPorFamilia,
            CancellationToken ct, bool aplicarListaAlImporte = true)
    {
        var lineasPedidas = ExigirLineas(lineas);
        if (lineasPedidas.Count == 0)
        {
            return ([], null);
        }

        var contexto = await ConstruirContextoAsync(lineasPedidas, momento, ct, cargarListasDeLosImportes: aplicarListaAlImporte);
        var cantidadPorFamilia = agregarPorFamilia ? CantidadesPorFamilia(contexto, lineasPedidas) : null;
        var resultado = new List<ResultadoDeResolucion>(lineasPedidas.Count);

        foreach (var linea in lineasPedidas)
        {
            if (linea.Importe is { } importe)
            {
                resultado.Add(ResolverPorImporte(contexto, linea, importe, aplicarListaAlImporte));
                continue;
            }

            if (Preparar(contexto, linea, cantidadPorFamilia) is not { } preparada)
            {
                resultado.Add(SinPrecio(linea));
                continue;
            }

            resultado.Add(ProyectarResultado(
                linea, ALaLista(ResolvedorDeOfertas.Resolver(preparada.Linea, preparada.Candidatas), preparada.Porcentaje),
                preparada.Porcentaje));
        }

        // Un documento cuenta los grupos de familia sobre todas sus líneas; sin documento, cada línea es su propio lote.
        var unidades = lineasPedidas.Select(l => l.Cantidad).ToList();
        var descuentos = agregarPorFamilia
            ? DescuentosDeLineaSoloMultiplos(resultado, unidades)
            : [.. resultado.Select((r, i) => DescuentosDeLineaSoloMultiplos([r], [unidades[i]])[0])];

        return (ConDescuentoDeLinea(resultado, descuentos), contexto);
    }

    /// <summary>
    /// Vista previa de lo que la venta online cobrará: la resolución de siempre (<see cref="ResolverSolicitudAsync"/>) más
    /// los combos que <c>ServicioDeVentas.EmitirAsync</c> detectaría sobre esas mismas líneas, por el mismo camino
    /// (<see cref="CombosEnVenta.DetectarAsync"/>: mismas exclusiones —líneas sin
    /// precio vigente, descuento de oferta negativo; los artículos pesables se detectan—, mismo mínimo (dos componentes,
    /// o uno con cantidad de 2 o más; la consulta de combos se omite solo si todas las líneas son por unidad y suman
    /// menos de 2), mismas reglas de empresa y mismo
    /// combo de menor id por línea). Con <see cref="AgregacionDeResolucion.PorLinea"/> no hay documento y nunca hay
    /// combos: el resultado es el de <see cref="ResolverPorLineaAsync"/> con la lista de combos vacía (y un valor
    /// de agregación fuera del enum se rechaza igual que en <see cref="ResolverSolicitudAsync"/>).
    ///
    /// <para>Un documento pertenece a una sola empresa (la del punto de venta), así que todas las líneas tienen que
    /// traer la misma <see cref="LineaDeResolucion.IdEmpresa"/> (incluida la ausencia): si no, 400
    /// <c>empresa_inconsistente</c>. Con la empresa ausente solo participan los combos de todo el tenant. (El
    /// <c>/resolver</c> de siempre no rechaza una mezcla porque filtra las ofertas línea por línea; los combos
    /// se detectan sobre el documento entero y una empresa por documento es la única lectura coherente.) Lo mismo
    /// vale para la lista de precios: la venta cotiza todas las líneas con la lista del cliente, así que una mezcla
    /// de <see cref="LineaDeResolucion.IdListaPrecio"/> es 400 <c>lista_inconsistente</c>.</para>
    ///
    /// <para>El cliente tiene que enviar en cada línea la empresa del punto de venta y la lista del cliente: la venta
    /// no las lee del cuerpo sino de su punto de venta y de su cliente, y una vista previa con otros valores no es el
    /// total de la venta.</para>
    ///
    /// <para>Presupuesto: las 5 consultas de la resolución más UNA de candidatos de combos, que se omite si todas
    /// las líneas son de artículos por unidad y el documento suma menos de 2 unidades. No escribe nada.</para>
    /// </summary>
    public async Task<ResolucionConCombos> ResolverConCombosAsync(
        SolicitudDeResolucion solicitud, CancellationToken ct = default)
    {
        if (solicitud.Agregacion != AgregacionDeResolucion.Documento)
        {
            return new ResolucionConCombos(await ResolverSolicitudAsync(solicitud, ct), []);
        }

        var lineasPedidas = ExigirLineas(solicitud.Lineas);
        var idEmpresa = ExigirUnaSolaEmpresa(lineasPedidas);
        ExigirUnaSolaLista(lineasPedidas);

        var (resueltos, contexto) = await ResolverConContextoAsync(
            lineasPedidas, solicitud.Momento, agregarPorFamilia: true, ct);
        var resultados = await ConPrecioMinimoAsync(resueltos, contexto, idEmpresa, solicitud.IdPuntoVenta, ct);

        if (contexto is null)
        {
            return new ResolucionConCombos(resultados, []);
        }

        var lineasParaCombos = new List<LineaDeVentaParaCombos>(lineasPedidas.Count);
        for (var i = 0; i < lineasPedidas.Count; i++)
        {
            var alcance = contexto.AlcancePorArticulo[lineasPedidas[i].IdArticulo];
            lineasParaCombos.Add(new LineaDeVentaParaCombos(
                lineasPedidas[i].IdArticulo, alcance.IdFamilia, alcance.UnidadVenta, lineasPedidas[i].Cantidad,
                resultados[i].PrecioOriginal, resultados[i].DescuentoUnitario));
        }

        var deteccion = await CombosEnVenta.DetectarAsync(
            db, idEmpresa, lineasParaCombos, PorcentajeDeListaDelDocumento(resultados), ct);
        if (deteccion.Lineas.Count == 0)
        {
            return new ResolucionConCombos(resultados, []);
        }

        var codigoPorCombo = deteccion.Candidatos.ToDictionary(c => c.Id, c => c.Codigo);

        // Las unidades que consumió un combo no llevan oferta: los grupos "solo múltiplos" se cuentan sobre las demás.
        var unidadesFueraDeCombos = lineasPedidas
            .Select((l, i) => l.Cantidad - deteccion.Lineas.GetValueOrDefault(i).UnidadesConsumidas)
            .ToList();
        var conCombos = ConDescuentoDeLinea(
                resultados, DescuentosDeLineaSoloMultiplos(resultados, unidadesFueraDeCombos))
            .Select((r, i) => deteccion.Lineas.TryGetValue(i, out var combo)
                ? r with { Combo = new ComboDeLineaDto(combo.UnidadesConsumidas, combo.Ahorro, combo.IdCombo) }
                : r)
            .ToList();

        return new ResolucionConCombos(
            conCombos,
            [.. deteccion.Combos.Select(c =>
                new ComboAplicadoDto(c.IdCombo, codigoPorCombo[c.IdCombo], c.Nombre, c.Veces, c.Ahorro))]);
    }

    /// <summary>Le agrega a cada línea el piso de venta por unidad (<see cref="ReglaDePisoDeCosto"/>) con el costo del artículo y el
    /// margen que rige para el punto de venta de la vista previa (punto de venta &gt; empresa &gt; default; sin punto de venta, el
    /// de la empresa), para que la vista previa del carrito cobre lo mismo que el checkout. El costo viaja en la consulta de
    /// artículos del contexto (no suma una); el margen se consulta (una o tres consultas) solo si algún artículo tiene costo
    /// positivo, porque sin costo no hay piso y el margen no puede cambiar nada. El costo nunca sale de acá, solo el piso.</summary>
    private async Task<IReadOnlyList<ResultadoDeResolucion>> ConPrecioMinimoAsync(
        IReadOnlyList<ResultadoDeResolucion> resultados, ContextoDeResolucion? contexto, int? idEmpresa,
        int? idPuntoVenta, CancellationToken ct)
    {
        if (resultados.Count == 0 || contexto is null
            || !contexto.AlcancePorArticulo.Values.Any(a => a.CostoNominal is > 0m))
        {
            return resultados;
        }

        var margen = await ResolverMargenMinimoAsync(idEmpresa, idPuntoVenta, ct);

        return [.. resultados.Select(r => r with
        {
            PrecioMinimoUnitario = ReglaDePisoDeCosto.PrecioMinimoUnitario(
                contexto.AlcancePorArticulo.GetValueOrDefault(r.IdArticulo)?.CostoNominal, margen)
        })];
    }


    private async Task<decimal> ResolverMargenMinimoAsync(int? idEmpresa, int? idPuntoVenta, CancellationToken ct)
    {
        var clave = ParametroConocido.MargenMinimoCostoPorcentaje.Clave;
        string valor;
        if (idPuntoVenta is { } puntoVenta)
        {
            // Con punto de venta se resuelve como el checkout (punto de venta → su empresa → default), aunque las líneas no traigan empresa.
            var punto = await db.PuntosVenta.AsNoTracking()
                .Where(pv => pv.Id == puntoVenta)
                .Select(pv => new { pv.IdEmpresa, pv.IdSucursal })
                .FirstOrDefaultAsync(ct)
                ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {puntoVenta}.");
            valor = await Parametros.ConsultaDeParametros.ResolverAsync(
                db, clave, punto.IdEmpresa, puntoVenta, punto.IdSucursal, ct);
        }
        else if (idEmpresa is { } empresa)
        {
            valor = await Parametros.ConsultaDeParametros.ResolverAsync(db, clave, empresa, null, null, ct);
        }
        else
        {
            return System.Text.Json.JsonSerializer.Deserialize<decimal>(ParametroConocido.MargenMinimoCostoPorcentaje.ValorPorDefecto);
        }

        return System.Text.Json.JsonSerializer.Deserialize<decimal>(valor);
    }

    /// <summary>El porcentaje de la lista derivada con la que se resolvió el documento (0 con una lista fija). Un documento
    /// usa una sola lista, la del cliente (<see cref="ExigirUnaSolaLista"/>), así que alcanza con el de la primera línea que
    /// lo trae; es el que los combos aplican a su precio (<see cref="CombosEnVenta"/>).</summary>
    public static decimal PorcentajeDeListaDelDocumento(IReadOnlyList<ResultadoDeResolucion> resultados) =>
        resultados.Select(r => r.PorcentajeDeLista).FirstOrDefault(p => p is not null) ?? 0m;

    private static int? ExigirUnaSolaEmpresa(IReadOnlyList<LineaDeResolucion> lineas)
    {
        var empresas = lineas.Select(l => l.IdEmpresa).Distinct().ToList();
        if (empresas.Count > 1)
        {
            throw new ErrorDominio(
                "empresa_inconsistente",
                "Las líneas de un documento con combos tienen que ser todas de la misma empresa.",
                400);
        }

        return empresas.Count == 1 ? empresas[0] : null;
    }

    private static void ExigirUnaSolaLista(IReadOnlyList<LineaDeResolucion> lineas)
    {
        if (lineas.Select(l => l.IdListaPrecio).Distinct().Count() > 1)
        {
            throw new ErrorDominio(
                "lista_inconsistente",
                "Las líneas de un documento con combos tienen que usar todas la misma lista de precios " +
                "(la del cliente).",
                400);
        }
    }

    /// <summary>
    /// Igual que <see cref="ResolverDocumentoAsync"/> (mismo contexto, mismas consultas, mismo resultado
    /// plano por línea) más la CURVA de precio por cantidad de cada línea: un
    /// <see cref="EscalonDeCantidad"/> por cada <c>cantidad_minima</c> (o punto de quiebre de una oferta "solo
    /// múltiplos" en competencia, <see cref="EscalonesDeCantidad.DescubrirPuntosDeQuiebre"/>) mayor a la cantidad pedida
    /// que efectivamente cambia el resultado, ascendente, ya resuelto por el motor real
    /// (<see cref="EscalonesDeCantidad"/> → <see cref="ResolvedorDeOfertas"/>).
    ///
    /// <para>Existe para la instantánea offline del punto de venta de escritorio
    /// (<c>ServicioDeInstantaneaDePos</c>): el dispositivo no vuelve a evaluar ofertas nunca
    /// (decisión del dueño), así que necesita la curva entera pre-resuelta para poder cobrar una
    /// oferta por volumen sin red. El dispositivo solo elige el último escalón cuyo umbral entra
    /// en la cantidad del carrito — nunca reimplementa el matching.</para>
    ///
    /// <para>CERO consultas extra respecto de <see cref="ResolverDocumentoAsync"/>: los escalones salen de
    /// las MISMAS <see cref="OfertaCandidata"/> ya materializadas por
    /// <see cref="ConstruirContextoAsync"/> (la <c>cantidad_minima</c> de cada candidata ya viaja
    /// ahí), resueltas en memoria a cada umbral. Un artículo sin ninguna candidata con umbral
    /// devuelve <see cref="ResultadoDeResolucionConEscalones.Escalones"/> vacío sin resolver nada
    /// de más.</para>
    ///
    /// <para>Las ofertas "solo múltiplos" entran a la curva como cualquier otra (su cantidad mínima es un umbral más);
    /// cada escalón y celda las separa con <see cref="PrecioParaInstantanea.Separar"/>: los campos de siempre quedan con
    /// las comunes y la resolución entera viaja en <c>AplicadasCompletas</c>.</para>
    /// </summary>
    public async Task<IReadOnlyList<ResultadoDeResolucionConEscalones>> ResolverConEscalonesAsync(
        IReadOnlyList<LineaDeResolucion>? lineas, DateTimeOffset? momento, CancellationToken ct = default)
    {
        var lineasPedidas = ExigirLineas(lineas);
        if (lineasPedidas.Count == 0)
        {
            return [];
        }

        if (lineasPedidas.Any(l => l.Importe is not null))
        {
            throw new ErrorDominio(
                "importe_no_admitido", "La curva de precio por cantidad no admite líneas con importe.", 400);
        }

        var contexto = await ConstruirContextoAsync(lineasPedidas, momento, ct);
        var resultado = new List<ResultadoDeResolucionConEscalones>(lineasPedidas.Count);

        foreach (var linea in lineasPedidas)
        {
            if (Preparar(contexto, linea, cantidadPorFamilia: null) is not { } preparada)
            {
                resultado.Add(new ResultadoDeResolucionConEscalones(SinPrecio(linea), []));
                continue;
            }

            var candidatas = preparada.Candidatas;
            var curva = EscalonesDeCantidad.Construir(preparada.Linea, candidatas);

            var escalones = curva.Escalones
                .Select(e =>
                {
                    var precio = ParaInstantanea(ALaLista(e.Resolucion, preparada.Porcentaje));
                    return new EscalonDeCantidad(
                        e.CantidadDesde, precio.PrecioFinal, precio.DescuentoUnitario, precio.Aplicadas,
                        precio.AplicadasCompletas);
                })
                .ToList();

            var celdas = EscalonesDeCantidad.ConstruirGrillaDeFamilia(preparada.Linea, candidatas);
            var escalonesDeFamilia = celdas.Count == 0
                ? null
                : celdas
                    .Select(c =>
                    {
                        var precio = ParaInstantanea(ALaLista(c.Resolucion, preparada.Porcentaje));
                        return new EscalonDeFamilia(
                            c.CantidadDeFamiliaDesde, c.CantidadDesde, precio.PrecioFinal, precio.DescuentoUnitario,
                            precio.Aplicadas, precio.AplicadasCompletas);
                    })
                    .ToList();

            resultado.Add(new ResultadoDeResolucionConEscalones(
                ProyectarResultado(linea, ALaLista(curva.Base, preparada.Porcentaje), preparada.Porcentaje), escalones, escalonesDeFamilia));
        }

        return resultado;
    }

    /// <summary>La clave "lineas" ausente o explícitamente <c>null</c> en el body deserializa
    /// igual (STJ no valida <c>required</c> con constructores <c>SetsRequiredMembers</c>), así que
    /// el chequeo vive en el servicio: distingue un body malformado (400) de un lote vacío
    /// legítimo (<c>[]</c> ⇒ resultado vacío, sin error, que resuelven los dos puntos de
    /// entrada).</summary>
    private static IReadOnlyList<LineaDeResolucion> ExigirLineas(IReadOnlyList<LineaDeResolucion>? lineas) =>
        lineas ?? throw new ErrorDominio("lineas_requeridas", "El campo 'lineas' es obligatorio.", 400);

    /// <summary>Alcance de UN artículo del lote ya resuelto: grupo propio y cadena completa de
    /// ancestros de categoría (<see cref="CadenaDeCategorias"/>), lista para entrar en un
    /// <see cref="LineaAResolver"/> sin rearmarse por línea.</summary>
    private sealed record AlcanceDeArticulo(
        int? IdGrupo, int? IdFamilia, IReadOnlyList<int> IdsCategorias, UnidadVenta UnidadVenta, decimal? CostoNominal = null);

    /// <summary>Una candidata materializada + el <c>id_empresa</c> de su fila — el único eje que
    /// NO evalúa el resolver puro (<see cref="LineaAResolver"/> no lleva ese dato, design:
    /// Resolution Contract), así que se filtra por línea acá con
    /// <see cref="ReglaDeOfertas.CoincideEmpresa"/>.</summary>
    private sealed record CandidataConEmpresa(int? IdEmpresa, OfertaCandidata Candidata);

    /// <summary>Todo lo que las consultas del lote produjeron, ya indexado: lo consumen por igual
    /// <see cref="ResolverDocumentoAsync"/> y <see cref="ResolverConEscalonesAsync"/>, sin volver a la base
    /// ninguno de los dos.</summary>
    private sealed record ContextoDeResolucion(
        IReadOnlyDictionary<int, AlcanceDeArticulo> AlcancePorArticulo,
        IReadOnlyList<CandidataConEmpresa> Candidatas,
        IReadOnlyDictionary<(int IdArticulo, int IdListaPrecio), PrecioDeLista> Precios,
        DateOnly Fecha,
        TimeOnly Hora,
        int DiaSemana,
        IReadOnlyDictionary<int, ListaDeImporte> ListasDeLosImportes);

    /// <summary>Modo y porcentaje de una lista de precios, lo único que una línea por importe necesita de ella.</summary>
    private sealed record ListaDeImporte(ModoLista Modo, decimal? Porcentaje);

    /// <summary>Alcance de los artículos pedidos, más los conjuntos de categorías (con ancestros), grupos y familias que
    /// podrían tener ofertas para ellos.</summary>
    private sealed record AlcancesCargados(
        Dictionary<int, AlcanceDeArticulo> PorArticulo,
        HashSet<int> Categorias,
        HashSet<int> Grupos,
        HashSet<int> Familias);

    /// <summary>2 consultas: <c>articulos</c> (categoría/grupo/familia propios) y <c>categorias</c> (mapa de ancestros
    /// completo del tenant, armado en memoria por artículo sin una consulta jerárquica por artículo). Con
    /// <paramref name="exigirTodos"/> un artículo inexistente es 400 <c>referencia_invalida</c>; sin él, queda ausente.</summary>
    private async Task<AlcancesCargados> CargarAlcancesAsync(
        IReadOnlyList<int> idsArticulo, bool exigirTodos, CancellationToken ct)
    {
        var articulos = await db.Articulos
            .Where(a => idsArticulo.Contains(a.Id))
            .Select(a => new { a.Id, a.IdCategoria, a.IdGrupo, a.IdFamilia, a.UnidadVenta, a.CostoNominal })
            .ToListAsync(ct);

        if (exigirTodos)
        {
            var idsArticuloFaltantes = idsArticulo.Except(articulos.Select(a => a.Id)).ToList();
            if (idsArticuloFaltantes.Count > 0)
            {
                throw new ErrorDominio("referencia_invalida", $"No existe el artículo {idsArticuloFaltantes[0]}.", 400);
            }
        }

        var padrePorCategoria = await db.Categorias
            .Select(c => new { c.Id, c.IdCategoriaPadre })
            .ToDictionaryAsync(c => c.Id, c => c.IdCategoriaPadre, ct);

        var alcancePorArticulo = new Dictionary<int, AlcanceDeArticulo>(articulos.Count);
        var todasLasCategoriasAlcanzables = new HashSet<int>();
        var idsGrupo = new HashSet<int>();
        var idsFamilia = new HashSet<int>();

        foreach (var articulo in articulos)
        {
            var ancestros = articulo.IdCategoria is { } idCategoria
                ? CadenaDeCategorias.ConstruirAncestros(idCategoria, padrePorCategoria)
                : (IReadOnlySet<int>)new HashSet<int>();

            alcancePorArticulo[articulo.Id] = new AlcanceDeArticulo(articulo.IdGrupo, articulo.IdFamilia, ancestros.ToList(), articulo.UnidadVenta, articulo.CostoNominal);
            todasLasCategoriasAlcanzables.UnionWith(ancestros);

            if (articulo.IdGrupo is { } idGrupo)
            {
                idsGrupo.Add(idGrupo);
            }

            if (articulo.IdFamilia is { } idFamilia)
            {
                idsFamilia.Add(idFamilia);
            }
        }

        return new AlcancesCargados(alcancePorArticulo, todasLasCategoriasAlcanzables, idsGrupo, idsFamilia);
    }

    /// <summary>2 consultas: ofertas activas cuyo alcance (por id, superconjunto de los artículos pedidos) e
    /// <c>id_empresa</c> podrían aplicar a alguno de ellos, y el targeting de listas de esas ofertas. El matching fino
    /// por artículo (incl. <c>id_empresa</c> exacto) corre después, en memoria. Candidatas materializadas UNA vez,
    /// compartidas entre todas las líneas — <c>ReglaDeOfertas</c> ya validó estas guardas al escribir, así que proyectarlas
    /// acá nunca debería lanzar; si lo hace, es una fila corrupta fuera de banda.</summary>
    private async Task<List<CandidataConEmpresa>> CargarCandidatasAsync(
        IReadOnlyList<int> idsArticulo, AlcancesCargados alcances, IReadOnlyList<int> idsEmpresa, CancellationToken ct)
    {
        var idsGrupo = alcances.Grupos;
        var idsFamilia = alcances.Familias;
        var todasLasCategoriasAlcanzables = alcances.Categorias;

        var ofertas = await db.Ofertas
            .Where(o => o.Activo &&
                ((o.IdArticulo != null && idsArticulo.Contains(o.IdArticulo.Value)) ||
                 (o.IdGrupo != null && idsGrupo.Contains(o.IdGrupo.Value)) ||
                 (o.IdFamilia != null && idsFamilia.Contains(o.IdFamilia.Value)) ||
                 (o.IdCategoria != null && todasLasCategoriasAlcanzables.Contains(o.IdCategoria.Value))) &&
                (o.IdEmpresa == null || idsEmpresa.Contains(o.IdEmpresa.Value)))
            .ToListAsync(ct);

        var idsOferta = ofertas.Select(o => o.Id).ToList();

        var listasPorOferta = idsOferta.Count == 0
            ? new Dictionary<int, IReadOnlySet<int>>()
            : (await db.OfertasListas
                .Where(ol => idsOferta.Contains(ol.IdOferta))
                .Select(ol => new { ol.IdOferta, ol.IdListaPrecio })
                .ToListAsync(ct))
                .GroupBy(ol => ol.IdOferta)
                .ToDictionary(g => g.Key, g => (IReadOnlySet<int>)g.Select(x => x.IdListaPrecio).ToHashSet());

        return [.. ofertas.Select(o => new CandidataConEmpresa(
            o.IdEmpresa,
            new OfertaCandidata(
                o.Id, o.Nombre, o.Prioridad, o.Acumulable,
                ReglaDeOfertas.LeerAlcance(o), ReglaDeOfertas.LeerBeneficio(o), o.CantidadMinima,
                o.FechaDesde, o.FechaHasta, o.HoraDesde, o.HoraHasta,
                ReglaDeOfertas.LeerDiasSemana(o.DiasSemana),
                listasPorOferta.TryGetValue(o.Id, out var listas) ? listas : new HashSet<int>(),
                o.SoloMultiplos)))];
    }

    /// <summary>
    /// Presupuesto: 1 <c>articulos</c> + 1 <c>categorias</c> (mapa de ancestros completo del
    /// tenant) + 1 <c>ofertas</c> (filtro grueso: <c>activo</c>, alcance por ids, <c>id_empresa</c>)
    /// + 1 <c>ofertas_listas</c> + hasta 3 de <see cref="ServicioDePrecios.PreciosVigentesEnLoteAsync"/>
    /// = 7, sin loop de una consulta por línea. Todas derivan de los ids DISTINTOS del lote, así
    /// que el presupuesto no depende de la cantidad de líneas ni de si el llamador quiere
    /// escalones. El resto del matching (ventana de vigencia, <c>cantidad_minima</c>, lista
    /// objetivo, día de semana, alcance jerárquico de categoría) lo hace
    /// <see cref="ResolvedorDeOfertas.Coincide"/> en memoria, por línea, sobre las mismas
    /// <see cref="OfertaCandidata"/> ya materializadas.
    /// </summary>
    private async Task<ContextoDeResolucion> ConstruirContextoAsync(
        IReadOnlyList<LineaDeResolucion> lineas, DateTimeOffset? momento, CancellationToken ct,
        bool cargarListasDeLosImportes = false)
    {
        var idsArticulo = lineas.Select(l => l.IdArticulo).Distinct().ToList();
        var idsListaPrecio = lineas.Select(l => l.IdListaPrecio).Distinct().ToList();

        // 2 consultas: alcance de los artículos pedidos y mapa de ancestros de categorías.
        var alcances = await CargarAlcancesAsync(idsArticulo, exigirTodos: true, ct);

        var idsEmpresa = lineas
            .Where(l => l.IdEmpresa is not null)
            .Select(l => l.IdEmpresa!.Value)
            .Distinct()
            .ToList();

        // 2 consultas: ofertas candidatas y su targeting de listas.
        var candidatas = await CargarCandidatasAsync(idsArticulo, alcances, idsEmpresa, ct);
        var alcancePorArticulo = alcances.PorArticulo;

        // Hasta 3 consultas: precios vigentes en lote para el producto cartesiano de artículos ×
        // listas pedidas (design decision 5 — ServicioDePrecios.PreciosVigentesAsync/
        // PrecioVigenteAsync quedan sin tocar).
        var momentoEfectivo = momento ?? reloj.Ahora;
        var precios = await servicioDePrecios.PreciosDeListaEnLoteAsync(idsArticulo, idsListaPrecio, momentoEfectivo, ct);

        var (fechaLocal, horaLocal, diaSemanaLocal) = DescomponerHoraLocal(momentoEfectivo);

        // Una consulta más, solo si el lote trae una línea por importe: su precio es el monto tipeado con el porcentaje de
        // la lista del cliente si es derivada. La existencia de la lista ya la validó PreciosVigentesEnLoteAsync.
        var idsListaDeImportes = cargarListasDeLosImportes
            ? lineas.Where(l => l.Importe is not null).Select(l => l.IdListaPrecio).Distinct().ToList()
            : [];
        var listasDeLosImportes = idsListaDeImportes.Count == 0
            ? new Dictionary<int, ListaDeImporte>()
            : (await db.ListasPrecio
                .Where(l => idsListaDeImportes.Contains(l.Id))
                .Select(l => new { l.Id, l.Modo, l.Porcentaje })
                .ToListAsync(ct))
                .ToDictionary(l => l.Id, l => new ListaDeImporte(l.Modo, l.Porcentaje));

        return new ContextoDeResolucion(
            alcancePorArticulo, candidatas, precios, fechaLocal, horaLocal, diaSemanaLocal, listasDeLosImportes);
    }

    /// <summary>Lo que las dos resoluciones necesitan por línea antes de llamar al motor: el
    /// precio original vigente (<c>null</c> ⇒ nada que resolver), las candidatas que pasan el
    /// filtro de empresa y la <see cref="LineaAResolver"/> armada. <c>null</c> ⇒ el par
    /// (artículo, lista) no tiene precio vigente en este momento. Con una lista derivada la línea se arma con el precio de su
    /// lista BASE (las ofertas se resuelven contra él) y <c>Porcentaje</c> lleva el de la derivada, para llevar después el
    /// resultado a la lista (<see cref="ResolvedorDeOfertas.SobreListaDerivada"/>); el matching por lista objetivo sigue
    /// usando la lista propia de la línea.</summary>
    private static (LineaAResolver Linea, IReadOnlyList<OfertaCandidata> Candidatas, decimal? Porcentaje)? Preparar(
        ContextoDeResolucion contexto, LineaDeResolucion linea,
        IReadOnlyDictionary<int, decimal>? cantidadPorFamilia)
    {
        if (!contexto.Precios.TryGetValue((linea.IdArticulo, linea.IdListaPrecio), out var precioDeLista)
            || precioDeLista.Monto is null
            || precioDeLista.MontoBase is not { } monto)
        {
            return null;
        }

        var candidatas = contexto.Candidatas
            .Where(c => ReglaDeOfertas.CoincideEmpresa(c.IdEmpresa, linea.IdEmpresa))
            .Select(c => c.Candidata)
            .ToList();

        var alcance = contexto.AlcancePorArticulo[linea.IdArticulo];

        var cantidadDeFamilia = alcance.IdFamilia is { } idFamilia && cantidadPorFamilia is not null
            ? cantidadPorFamilia[idFamilia]
            : linea.Cantidad;

        var lineaAResolver = new LineaAResolver(
            linea.IdArticulo, alcance.IdGrupo, alcance.IdsCategorias,
            linea.IdListaPrecio, linea.Cantidad, monto,
            contexto.Fecha, contexto.Hora, contexto.DiaSemana, alcance.IdFamilia, cantidadDeFamilia);

        return (lineaAResolver, candidatas, precioDeLista.Porcentaje);
    }

    /// <summary>Suma de cantidades por familia sobre las líneas del lote que no son por importe (las líneas sin
    /// familia no se suman entre sí). Es el dato que las ofertas de alcance familia comparan contra
    /// <c>cantidad_minima</c>. <c>ResolverConEscalonesAsync</c> no lo usa: su lote es el catálogo
    /// entero a cantidad 1, no un documento.</summary>
    private static Dictionary<int, decimal> CantidadesPorFamilia(
        ContextoDeResolucion contexto, IReadOnlyList<LineaDeResolucion> lineas)
    {
        var cantidadPorFamilia = new Dictionary<int, decimal>();

        foreach (var linea in lineas)
        {
            if (linea.Importe is null && contexto.AlcancePorArticulo[linea.IdArticulo].IdFamilia is { } idFamilia)
            {
                cantidadPorFamilia[idFamilia] = cantidadPorFamilia.GetValueOrDefault(idFamilia) + linea.Cantidad;
            }
        }

        return cantidadPorFamilia;
    }

    /// <summary>La línea de un artículo por importe: su precio original es el monto que tipeó el cajero y el final es el
    /// mismo, sin descuento ni ofertas. Con una lista derivada del cliente el monto lleva su porcentaje
    /// (<see cref="ResolvedorDePrecios.ResolverPrecioDerivado"/>: tipeado 1500 a -10 % es 1350); con una fija queda como
    /// está. Con <paramref name="aplicarLaLista"/> en <c>false</c> (una devolución) el monto se toma tal cual. No mira las
    /// ofertas candidatas, y tampoco suma a la cantidad de una familia. Solo un artículo por importe admite un importe, y
    /// su cantidad es 1.</summary>
    private static ResultadoDeResolucion ResolverPorImporte(
        ContextoDeResolucion contexto, LineaDeResolucion linea, decimal importe, bool aplicarLaLista)
    {
        if (contexto.AlcancePorArticulo[linea.IdArticulo].UnidadVenta != UnidadVenta.Importe)
        {
            throw new ErrorDominio(
                "importe_no_admitido", $"El artículo {linea.IdArticulo} no se vende por importe.", 400);
        }

        ReglaDeImporteDeVenta.Validar(importe);

        if (!ReglaDeCantidadDeVenta.EsCantidadAdmitida(UnidadVenta.Importe, linea.Cantidad))
        {
            throw new ErrorDominio(
                "cantidad_importe_invalida",
                $"El artículo {linea.IdArticulo} se vende por importe: la cantidad es siempre 1.",
                400);
        }

        var precio = aplicarLaLista ? ConLaListaDelCliente(contexto, linea, importe) : importe;

        return new ResultadoDeResolucion(linea.IdArticulo, linea.IdListaPrecio, precio, precio, 0m, []);
    }

    private static decimal ConLaListaDelCliente(ContextoDeResolucion contexto, LineaDeResolucion linea, decimal importe)
    {
        var lista = contexto.ListasDeLosImportes.GetValueOrDefault(linea.IdListaPrecio)
            ?? throw new ErrorDominio(
                "referencia_invalida", $"No existe la lista de precios {linea.IdListaPrecio}.", 400);

        if (lista.Modo == ModoLista.Fija)
        {
            return importe;
        }

        var porcentaje = lista.Porcentaje
            ?? throw new ErrorDominio(
                "precio_derivado_invalido",
                $"La lista derivada {linea.IdListaPrecio} no tiene porcentaje configurado.",
                422);

        return ResolvedorDePrecios.ResolverPrecioDerivado(importe, porcentaje);
    }

    /// <summary>Par (artículo, lista) sin precio vigente: caso fuera de alcance de la spec de
    /// ofertas (sin precio no hay nada que descontar), reportado con los dos precios en
    /// <c>null</c> y sin aplicadas.</summary>
    private static ResultadoDeResolucion SinPrecio(LineaDeResolucion linea) =>
        new(linea.IdArticulo, linea.IdListaPrecio, null, null, 0m, []);

    /// <summary>Lo resuelto sobre el precio de la lista base, llevado a la lista de la línea: con una derivada
    /// (<paramref name="porcentaje"/> no nulo) <see cref="ResolvedorDeOfertas.SobreListaDerivada"/>; con una fija, tal cual.</summary>
    private static PrecioConOfertas ALaLista(in PrecioConOfertas resuelto, decimal? porcentaje) =>
        porcentaje is { } p ? ResolvedorDeOfertas.SobreListaDerivada(resuelto, p) : resuelto;

    private static ResultadoDeResolucion ProyectarResultado(
        LineaDeResolucion linea, in PrecioConOfertas resuelto, decimal? porcentajeDeLista = null) =>
        new(linea.IdArticulo, linea.IdListaPrecio, resuelto.PrecioOriginal, resuelto.PrecioFinal,
            resuelto.DescuentoUnitario, ProyectarAplicadas(resuelto.Aplicadas), PorcentajeDeLista: porcentajeDeLista);

    private static IReadOnlyList<OfertaAplicadaDto> ProyectarAplicadas(IReadOnlyList<OfertaAplicada> aplicadas) =>
        aplicadas.Select(a => new OfertaAplicadaDto(a.IdOferta, a.Nombre, a.DescuentoUnitario, a.MultiploDe, a.PorFamilia))
            .ToList();

    private static PrecioParaInstantanea ParaInstantanea(in PrecioConOfertas resuelto) =>
        PrecioParaInstantanea.Separar(
            resuelto.PrecioOriginal, resuelto.PrecioFinal, resuelto.DescuentoUnitario, ProyectarAplicadas(resuelto.Aplicadas));

    /// <summary>
    /// El descuento de oferta de LÍNEA de cada resultado con una oferta "solo múltiplos" (<c>null</c> en los demás), por
    /// <see cref="CoberturaDeOfertas"/>: <paramref name="unidades"/> son, por posición, las unidades de cada línea que
    /// cobra la oferta (sin signo y sin las que consumió un combo). Las ofertas de familia cuentan sus grupos sobre todas
    /// las líneas de <paramref name="resultados"/> que las llevan, así que el llamador pasa un documento entero; para
    /// líneas independientes, una por llamada. Es la única fórmula: la usan la resolución, la vista previa con combos,
    /// la venta, el remito y el presupuesto.
    /// </summary>
    public static IReadOnlyList<decimal?> DescuentosDeLineaSoloMultiplos(
        IReadOnlyList<ResultadoDeResolucion> resultados, IReadOnlyList<decimal> unidades)
    {
        var descuentos = new decimal?[resultados.Count];
        var lineas = new List<LineaConOfertas>();
        var posiciones = new List<int>();

        for (var i = 0; i < resultados.Count; i++)
        {
            var resultado = resultados[i];
            if (resultado.PrecioOriginal is not { } precioOriginal || !resultado.Aplicadas.Any(a => a.MultiploDe is not null))
            {
                continue;
            }

            lineas.Add(new LineaConOfertas(
                unidades[i], precioOriginal,
                [.. resultado.Aplicadas.Select(a =>
                    new OfertaAplicada(a.IdOferta, a.Nombre, a.DescuentoUnitario, a.MultiploDe, a.PorFamilia))]));
            posiciones.Add(i);
        }

        if (lineas.Count == 0)
        {
            return descuentos;
        }

        var calculados = CoberturaDeOfertas.DescuentosDeLinea(lineas);
        for (var k = 0; k < posiciones.Count; k++)
        {
            descuentos[posiciones[k]] = calculados[k];
        }

        return descuentos;
    }

    private static IReadOnlyList<ResultadoDeResolucion> ConDescuentoDeLinea(
        IReadOnlyList<ResultadoDeResolucion> resultados, IReadOnlyList<decimal?> descuentos) =>
        [.. resultados.Select((r, i) => r with { DescuentoDeLinea = descuentos[i] })];

    /// <summary>Design: Open Questions, "Time zone for hora_desde/hasta and dias_semana
    /// matching" — v1 usa <see cref="TimeZoneInfo.Local"/> (huso del servidor, no hay huso de
    /// tenant modelado todavía). Día de semana ISO-8601 (1 = lunes … 7 = domingo) — .NET expone
    /// <see cref="DayOfWeek"/> con domingo = 0, así que se remapea acá.</summary>
    internal static (DateOnly Fecha, TimeOnly Hora, int DiaSemana) DescomponerHoraLocal(DateTimeOffset momento)
    {
        var local = TimeZoneInfo.ConvertTime(momento, TimeZoneInfo.Local);
        var diaSemanaDotNet = (int)local.DayOfWeek;
        var diaSemanaIso = diaSemanaDotNet == 0 ? 7 : diaSemanaDotNet;

        return (DateOnly.FromDateTime(local.DateTime), TimeOnly.FromDateTime(local.DateTime), diaSemanaIso);
    }

    /// <summary>Las cinco guardas de <see cref="ReglaDeOfertas"/> (design: Protection Rules) —
    /// alcance y beneficio exclusivos, rango de <c>cantidad_minima</c>, ventana de vigencia
    /// válida, <c>dias_semana</c> subset sin duplicados. Devuelve el <see cref="AlcanceDeOferta"/>
    /// ya proyectado para que el llamador sepa qué referencia tenant-scoped validar a
    /// continuación, sin tener que releer las cuatro columnas nullable crudas de alcance.</summary>
    private static AlcanceDeOferta ValidarInvariantes(Oferta candidato)
    {
        var alcance = ReglaDeOfertas.LeerAlcance(candidato);
        ReglaDeOfertas.LeerBeneficio(candidato);
        ReglaDeOfertas.ValidarCantidadMinima(candidato.CantidadMinima);
        ReglaDeOfertas.ValidarSoloMultiplos(candidato.SoloMultiplos, candidato.CantidadMinima);
        ReglaDeOfertas.ValidarVentana(
            candidato.FechaDesde, candidato.FechaHasta, candidato.HoraDesde, candidato.HoraHasta);
        ReglaDeOfertas.LeerDiasSemana(candidato.DiasSemana);

        return alcance;
    }

    /// <summary>db-error-backstops: pre-chequeo de existencia tenant-scoped antes del INSERT/
    /// UPDATE — el backstop real sigue siendo la FK compuesta correspondiente
    /// (<c>fk_ofertas_articulo</c>/<c>fk_ofertas_grupo</c>/<c>fk_ofertas_categoria</c>/
    /// <c>fk_ofertas_familia</c>, 23503 → 400 <c>referencia_invalida</c>, genérico desde la
    /// Slice 1). <paramref name="alcance"/> ya garantiza que exactamente uno de los cuatro está
    /// seteado (<see cref="ValidarInvariantes"/>
    /// corrió antes), así que este método solo despacha a la tabla correcta.</summary>
    private async Task ExigirAlcanceValidoAsync(AlcanceDeOferta alcance, CancellationToken ct)
    {
        if (alcance.IdArticulo is { } idArticulo)
        {
            if (!await db.Articulos.AnyAsync(a => a.Id == idArticulo, ct))
            {
                throw new ErrorDominio("referencia_invalida", $"No existe el artículo {idArticulo}.", 400);
            }

            return;
        }

        if (alcance.IdGrupo is { } idGrupo)
        {
            if (!await db.Grupos.AnyAsync(g => g.Id == idGrupo, ct))
            {
                throw new ErrorDominio("referencia_invalida", $"No existe el grupo {idGrupo}.", 400);
            }

            return;
        }

        if (alcance.IdFamilia is { } idFamilia)
        {
            if (!await db.Familias.AnyAsync(f => f.Id == idFamilia, ct))
            {
                throw new ErrorDominio("referencia_invalida", $"No existe la familia {idFamilia}.", 400);
            }

            return;
        }

        var idCategoria = alcance.IdCategoria!.Value;
        if (!await db.Categorias.AnyAsync(c => c.Id == idCategoria, ct))
        {
            throw new ErrorDominio("referencia_invalida", $"No existe la categoría {idCategoria}.", 400);
        }
    }

    /// <summary>Mismo criterio que <see cref="ExigirAlcanceValidoAsync"/>, para
    /// <c>fk_ofertas_empresa</c> — <see cref="Oferta.IdEmpresa"/> es nullable (<c>NULL</c> =
    /// todo el tenant, design decision 5).</summary>
    private async Task ExigirEmpresaValidaAsync(int? idEmpresa, CancellationToken ct)
    {
        if (idEmpresa is null)
        {
            return;
        }

        if (!await db.Empresas.AnyAsync(e => e.Id == idEmpresa, ct))
        {
            throw new ErrorDominio("referencia_invalida", $"No existe la empresa {idEmpresa}.", 400);
        }
    }

    /// <summary>Spec: "Junction row references must belong to the same tenant" — pre-chequeo
    /// tenant-scoped (filtro de EF, sin <c>IgnoreQueryFilters</c>, per db-error-backstops) antes
    /// de escribir cualquier fila de <see cref="OfertaLista"/>: cubre a la vez "no existe" y "es
    /// de otro tenant" con el mismo 400, backstop real <c>fk_ofertas_listas_lista_precio</c>.
    ///
    /// (judgment-day, item 4) Una sola consulta por conjunto en vez de un <c>AnyAsync</c> por id
    /// — mismo resultado (400 <c>referencia_invalida</c> ante la primera referencia inválida, en
    /// el orden de <paramref name="idsListas"/>), sin el round trip N+1 del <c>foreach</c>
    /// anterior.</summary>
    private async Task ExigirListasValidasAsync(IReadOnlyList<int> idsListas, CancellationToken ct)
    {
        var idsExistentes = await db.ListasPrecio
            .Where(l => idsListas.Contains(l.Id))
            .Select(l => l.Id)
            .ToListAsync(ct);

        var idsInvalidos = idsListas.Except(idsExistentes).ToList();

        if (idsInvalidos.Count > 0)
        {
            throw new ErrorDominio("referencia_invalida", $"No existe la lista de precios {idsInvalidos[0]}.", 400);
        }
    }

    private void AgregarFilasDeListas(int idOferta, int idTenant, IReadOnlyList<int> idsListas)
    {
        foreach (var idLista in idsListas)
        {
            db.OfertasListas.Add(new OfertaLista
            {
                IdOferta = idOferta,
                IdListaPrecio = idLista,
                IdTenant = idTenant
            });
        }
    }

    private async Task<IReadOnlyList<int>> IdsListasDeAsync(int idOferta, CancellationToken ct) =>
        await db.OfertasListas
            .Where(ol => ol.IdOferta == idOferta)
            .OrderBy(ol => ol.IdListaPrecio)
            .Select(ol => ol.IdListaPrecio)
            .ToListAsync(ct);

    /// <summary>(judgment-day, item 1) <c>pg_advisory_xact_lock</c> con alcance de TRANSACCIÓN
    /// determinístico por <c>(idTenant, idOferta)</c> — a diferencia de
    /// <see cref="Precios.ServicioDePrecios.ClaveDeLockDePar"/>, acá no hace falta combinar dos
    /// ids en uno: el segundo argumento del lock ya ES <paramref name="idOferta"/> directo, sin
    /// riesgo de colisión entre ofertas distintas del mismo tenant. Mismo criterio DELIBERADO
    /// que Precios de NO usar <c>HashCode.Combine</c> (semilla aleatoria por proceso) — acá
    /// directamente no aplica, no hay nada que combinar. Tomado ANTES de releer
    /// <c>ofertas_listas</c> (ver <see cref="ActualizarAsync"/>): serializa cualquier otro PUT
    /// concurrente sobre la MISMA oferta, exista o no una fila de targeting todavía.</summary>
    private async Task TomarLockDeOfertaAsync(int idTenant, int idOferta, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);

        await using var comando = conexion.CreateCommand();
        comando.Transaction = db.Database.CurrentTransaction?.GetDbTransaction();
        comando.CommandText = "SELECT pg_advisory_xact_lock($1, $2)";

        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, idOferta);

        await comando.ExecuteNonQueryAsync(ct);
    }

    private async Task<DbConnection> ObtenerConexionAbiertaAsync(CancellationToken ct)
    {
        var conexion = db.Database.GetDbConnection();

        if (conexion.State != ConnectionState.Open)
        {
            await db.Database.OpenConnectionAsync(ct);
        }

        return conexion;
    }

    private async Task<Oferta> BuscarAsync(int id, CancellationToken ct) =>
        await db.Ofertas.FirstOrDefaultAsync(o => o.Id == id, ct)
            // El filtro de EF (+ RLS por debajo) ya deja invisible la fila de otro tenant —
            // esto solo cubre "no existe en absoluto" (ADR-8: mismo 404 en los dos casos).
            ?? throw ErrorDominio.NoEncontrado($"No existe la oferta {id}.");

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            // GestionDeCatalogo (capa de API) ya exige admin de tenant — un actor de
            // plataforma nunca llega hasta acá. Defensa en profundidad, no un camino
            // alcanzable en operación normal.
            ?? throw new InvalidOperationException(
                "ServicioDeOfertas requiere un actor de tenant; GestionDeCatalogo es admin-only.");

    /// <summary>Convierte el <c>int[]</c> del contrato HTTP al <c>short[]</c> nativo de
    /// <see cref="Oferta.DiasSemana"/> (Npgsql <c>smallint[]</c>). El chequeo de rango de
    /// <c>short</c> corre ACÁ, antes del cast, para que un valor fuera de rango nunca dé la
    /// vuelta silenciosamente a un 1..7 que <see cref="ReglaDeOfertas.LeerDiasSemana"/> aceptaría
    /// por error — esa función valida el subset 1..7 DESPUÉS del cast, no el rango del tipo.</summary>
    private static short[]? ConvertirDiasSemana(IReadOnlyList<int>? dias)
    {
        if (dias is null || dias.Count == 0)
        {
            return null;
        }

        var convertidos = new short[dias.Count];
        for (var i = 0; i < dias.Count; i++)
        {
            var valor = dias[i];
            if (valor is < short.MinValue or > short.MaxValue)
            {
                throw new ErrorDominio(
                    "dias_semana_invalidos",
                    "Los días de semana de la oferta tienen que ser valores de 1 a 7 sin repetir.",
                    400);
            }

            convertidos[i] = (short)valor;
        }

        return convertidos;
    }

    private static string NormalizarRequerido(string? valor, string campo, int largoMaximo)
    {
        var limpio = valor?.Trim() ?? string.Empty;

        if (limpio.Length == 0)
        {
            throw new ErrorDominio($"{campo}_requerido", $"El campo {campo} es obligatorio.", 400);
        }

        if (limpio.Length > largoMaximo)
        {
            throw new ErrorDominio(
                $"{campo}_muy_largo", $"El campo {campo} no puede superar los {largoMaximo} caracteres.", 400);
        }

        return limpio;
    }

    private static OfertaListado Proyectar(Oferta o, IReadOnlyList<int> idsListas) => new(
        o.Id, o.Nombre, o.IdEmpresa, o.IdArticulo, o.IdGrupo, o.IdCategoria,
        o.FechaDesde, o.FechaHasta, o.HoraDesde, o.HoraHasta,
        o.DiasSemana is null ? Array.Empty<int>() : o.DiasSemana.Select(d => (int)d).ToArray(),
        o.CantidadMinima, o.PrecioUnitario, o.Porcentaje, o.ImporteFijo,
        o.Prioridad, o.Acumulable, o.Activo, idsListas, o.IdFamilia, DisponibleOnline: o.DisponibleOnline,
        SoloMultiplos: o.SoloMultiplos);
}
