using System.Data;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Auditoria;
using Ways.Application.Bajas;
using Ways.Application.Familias;
using Ways.Domain.Articulos;
using Ways.Domain.Auditoria;
using Ways.Domain.Catalogos;
using Ways.Domain.Common;
using Ways.Domain.Precios;

namespace Ways.Application.Precios;

/// <summary>
/// Motor de historial de precios (design decisions 3/4, tasks 3.2/3.3): el único escritor de
/// <c>precios</c> es esta clase. <see cref="AbrirNuevoPrecioAsync"/> es el camino de un artículo que ya
/// existe — por cada artículo objetivo (el artículo pedido o, si pertenece a una familia y el alcance lo
/// pide, todos los miembros vivos de su familia) cierra la fila actualmente abierta (si hay una) e inserta
/// una nueva, siempre en la MISMA transacción, nunca hay un <c>Update</c> sobre <see cref="Precio.Monto"/>
/// de una fila existente. Los otros dos son <see cref="CopiarEstadoDePreciosAlNuevoMiembroAsync"/>, que solo inserta
/// las filas de un artículo recién creado que entra a una familia, y la alineación de los artículos que se agrupan
/// con uno de referencia (<see cref="PlanificarAlineacionAsync"/> y <see cref="EscribirAlineacionAsync"/>), que cierra
/// las filas abiertas del artículo e inserta las del estado de la referencia. La lectura
/// (<see cref="PrecioVigenteAsync"/>) resuelve <c>fija</c> por consulta filtrada por fecha y
/// <c>derivada</c> en el momento, sin persistir nunca una fila para una lista derivada (spec:
/// Derived List Price Resolution At Read Time).
///
/// Autorización: <c>Politicas.GestionDeCatalogo</c> aplicada en la capa de API, mismo criterio
/// que <see cref="Articulos.ServicioDeArticulos"/>.
///
/// <para><b>DEVIATION registrada (tasks.md, Slice 2, task 2.1):</b> <paramref name="auditoria"/>
/// es OPCIONAL (default <c>null</c>), no un parámetro requerido — desviación deliberada del
/// patrón de <c>ServicioDeUsuarios</c> (que sí lo exige). Motivo: agregar un parámetro
/// REQUERIDO acá rompía la compilación de 9 archivos de test que instancian
/// <c>ServicioDePrecios</c> a mano sin pasar un cuarto argumento (10 líneas de instanciación en
/// total — <c>VentasCheckoutTests.cs</c> tiene dos): <c>ComprasAnulacionYConcurrenciaTests.cs</c>,
/// <c>OfertasResolucionTests.cs</c>, <c>PlanDeVentaFefoTests.cs</c>, <c>ReliquidacionTests.cs</c>,
/// <c>VentaEscrituraLoteTests.cs</c>, <c>VentasAtomicidadYConcurrenciaTests.cs</c>,
/// <c>VentasCheckoutTests.cs</c>, <c>VentasTurnoWiringTests.cs</c> y
/// <c>ServicioDeOfertasTests.cs</c> — incluido <c>tests/Ways.IntegrationTests/VentasCheckoutTests.cs</c>,
/// el único archivo que Orchestrator Decision 13 (tasks.md) prohíbe tocar en CUALQUIER slice de
/// esta etapa ("nothing in any slice has a reason to touch that file"), justo porque el design no
/// anticipó este ripple mecánico de constructor. Verificado: ninguno de esos call sites llama
/// nunca a <see cref="AbrirNuevoPrecioAsync"/> (todos son lectura pura vía
/// <c>ServicioDeOfertas.PreciosVigentesEnLoteAsync</c> o resolución de <see
/// cref="PrecioVigenteAsync"/>/<see cref="PreciosVigentesAsync"/>), así que un <c>auditoria</c>
/// ausente nunca se dereferencia en esos caminos. La propiedad <see cref="Auditoria"/> revienta
/// fuerte (nunca en silencio) si algún día SÍ se alcanza sin haberla inyectado — el fail-closed
/// de precios (spec, task 2.11) sigue intacto para todo caller real (DI siempre inyecta la
/// instancia real, <c>AddScoped&lt;ServicioDeAuditoria&gt;()</c>).</para>
/// </summary>
public class ServicioDePrecios(
    IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto, ServicioDeAuditoria? auditoria = null)
{
    /// <summary>Guard fail-loud del parámetro opcional documentado arriba — nunca un skip
    /// silencioso del fail-closed de auditoría.</summary>
    private ServicioDeAuditoria Auditoria => auditoria
        ?? throw new InvalidOperationException(
            "ServicioDePrecios necesita ServicioDeAuditoria para escribir un cambio de precio; " +
            "el constructor la recibió null. Solo válido en fixtures de test que nunca llaman " +
            "AbrirNuevoPrecioAsync (ver el doc-comment de la clase) — cualquier caller real " +
            "(DI) siempre la inyecta.");

    /// <summary>Tolerancia de desfasaje de reloj entre cliente y servidor para "vigente_desde no
    /// puede estar en el pasado" (spec: Programmable Future Prices — el spec no fija un número;
    /// 30 segundos es una decisión de esta capa de servicio, documentada acá porque no hay una
    /// cifra más autoritativa que citar) — sin esto, un cliente que arma "ahora + 1 segundo" y
    /// tarda en llegar a la red rechazaría de forma espuria.</summary>
    private static readonly TimeSpan ToleranciaReloj = TimeSpan.FromSeconds(30);

    /// <summary>Establece el precio vigente AHORA (spec: Price History Never Overwrites,
    /// "Changing a price closes the old row and opens a new one") — <c>vigente_desde</c> siempre
    /// es "ahora", nunca provisto por el cliente. <c>vigenteDesde: null</c> le indica a
    /// <see cref="AbrirNuevoPrecioAsync"/> que resuelva "ahora" DESPUÉS de tomar todos los locks
    /// (judgment-day, item 3) — capturarlo acá, antes de entrar a la transacción, es
    /// exactamente el bug que ese fix corrige: un llamador que espera el lock bajo contención
    /// terminaría con un <c>vigente_desde</c> más viejo que el de la fila que ya ganó la carrera
    /// y confirmó, disparando un <c>vigente_desde_invalido</c> espurio.
    ///
    /// <see cref="AltaPrecio.Alcance"/> es la decisión del cliente sobre la familia del artículo
    /// (<see cref="ModoDeLaSolicitud"/>): sin valor, un artículo miembro de una familia se rechaza
    /// con <c>alcance_requerido</c>.</summary>
    public Task<PrecioVigente> EstablecerPrecioAsync(int idArticulo, AltaPrecio datos, CancellationToken ct = default) =>
        AbrirNuevoPrecioAsync(
            idArticulo, datos.IdListaPrecio, datos.Precio, vigenteDesde: null, datos.ConfirmarReemplazo,
            ModoDeLaSolicitud(datos.Alcance), ct);

    /// <summary>Programa un precio a futuro (spec: Programmable Future Prices) —
    /// <see cref="ProgramarPrecio.VigenteDesde"/> tiene que ser una fecha futura antes de entrar
    /// a la transacción de <see cref="AbrirNuevoPrecioAsync"/>. <see cref="ProgramarPrecio.Alcance"/>
    /// tiene el mismo significado que en <see cref="EstablecerPrecioAsync"/>.</summary>
    public Task<PrecioVigente> ProgramarPrecioAsync(int idArticulo, ProgramarPrecio datos, CancellationToken ct = default)
    {
        ExigirVigenteDesdeFuturo(datos.VigenteDesde);
        return AbrirNuevoPrecioAsync(
            idArticulo, datos.IdListaPrecio, datos.Precio, datos.VigenteDesde, datos.ConfirmarReemplazo,
            ModoDeLaSolicitud(datos.Alcance), ct);
    }

    /// <summary>
    /// Traduce el <see cref="AlcanceDeFamilia"/> de la API al modo interno, dándole destino a cada
    /// valor: ausente ⇒ <see cref="ModoDeAlcanceDeFamilia.ExigirDecision"/>, <c>Familia</c> ⇒
    /// <see cref="ModoDeAlcanceDeFamilia.Familia"/>, <c>SoloEste</c> ⇒
    /// <see cref="ModoDeAlcanceDeFamilia.SoloEste"/>. El conversor JSON del servidor acepta también
    /// el ordinal del enum, así que un número que no es el de ninguno de los dos (el <c>0</c> incluido)
    /// llega hasta acá: se rechaza con <c>alcance_invalido</c> (400) en vez de caer en silencio en
    /// alguno de los tres. El cuarto modo, <see cref="ModoDeAlcanceDeFamilia.FamiliaSiCorresponde"/>,
    /// no tiene valor en la API: lo piden los llamadores internos directo a
    /// <see cref="AbrirNuevoPrecioAsync"/>.
    /// </summary>
    public static ModoDeAlcanceDeFamilia ModoDeLaSolicitud(AlcanceDeFamilia? alcance) => alcance switch
    {
        null => ModoDeAlcanceDeFamilia.ExigirDecision,
        AlcanceDeFamilia.Familia => ModoDeAlcanceDeFamilia.Familia,
        AlcanceDeFamilia.SoloEste => ModoDeAlcanceDeFamilia.SoloEste,
        _ => throw new ErrorDominio(
            "alcance_invalido", "El alcance indicado no es válido: tiene que ser Familia o SoloEste.", 400)
    };

    /// <summary>
    /// Design decision 3/4 (revisado en judgment-day, items 1-3) — el camino de escritura de <c>precios</c> de
    /// un artículo que ya existe. Todo ocurre en UNA transacción, sin reintento, en este orden:
    ///
    /// <list type="number">
    /// <item>El lock de MEMBRESÍA de familias (<see cref="LockDeMembresiaDeFamilias"/>) como
    /// PRIMERA sentencia: exclusivo si <paramref name="modo"/> puede sacar al artículo de su familia
    /// (<see cref="ReglaDeFamilias.RequiereLockExclusivo"/>), compartido en cualquier otro caso. La
    /// pertenencia que se lee después no puede cambiar hasta el commit.</item>
    /// <item>La lectura de la pertenencia del artículo
    /// (<see cref="MembresiaDeFamilias.LeerIdFamiliaAsync"/>, una sola, ya bajo ese lock) y la decisión de
    /// <see cref="ReglaDeFamilias.ResolverAlcance"/>: escribir solo el artículo, escribir toda su familia
    /// —las filas de <c>articulos</c> de los miembros vivos quedan bloqueadas en orden ascendente de id,
    /// <see cref="MembresiaDeFamilias.BloquearMiembrosAsync"/>—, o sacarlo de la familia y escribir solo él
    /// —su fila queda bloqueada (<see cref="MembresiaDeFamilias.BloquearFilaDelArticuloAsync"/>) y la
    /// salida misma se escribe más abajo—; o un rechazo 409 sin escribir nada (<c>alcance_requerido</c>,
    /// <c>familia_cambio</c>). Quien no es miembro no toma ningún lock de fila: solo el lock de membresía
    /// compartido.</item>
    /// <item>Un <c>pg_advisory_xact_lock</c> determinístico sobre el par <c>(artículo, lista)</c> de
    /// este tenant por CADA artículo objetivo, en orden ascendente de la CLAVE del lock
    /// (<see cref="OrdenDeLocksDePares"/>, <see cref="TomarLockDelParAsync"/>) — serializa CUALQUIER
    /// escritura concurrente sobre el mismo par, exista o no una fila abierta todavía (a diferencia del
    /// viejo <c>SELECT ... FOR UPDATE</c>, que solo podía lockear una fila YA EXISTENTE). Que los tres
    /// pasos suban siempre en el mismo orden (membresía; filas por id ascendente; pares por clave
    /// ascendente) es lo que impide el ciclo entre dos escritores.</item>
    /// <item>Recién ahí resuelve "ahora" —UNA vez, igual para todos los objetivos y para la salida de
    /// la familia— y trabaja en dos fases. FASE 1, solo lecturas: por cada objetivo lee la fila
    /// actualmente abierta con un SELECT plano (<see cref="BuscarFilaAbiertaAsync"/>; seguro porque el
    /// lock del par ya garantiza que ningún otro escritor está tocando ese par), decide si hace falta
    /// confirmación (fila pendiente —<c>vigente_desde &gt; ahora</c>— sin
    /// <paramref name="confirmarReemplazo"/>) y valida las fechas contra esa fila y su PREDECESOR
    /// (<see cref="PlanificarPrecioDeUnArticuloAsync"/>): un rechazo de CUALQUIER objetivo corta acá,
    /// antes de que ningún otro escriba. FASE 2, solo escrituras: la salida de la familia (en "solo
    /// este"), el cierre de las filas abiertas y de los predecesores
    /// (<see cref="CerrarFilasDelPlanAsync"/>) y el encolado de cada fila nueva con su fila de
    /// auditoría (<see cref="EncolarPrecioNuevo"/>).</item>
    /// </list>
    ///
    /// Es todo o nada: un conflicto de CUALQUIER objetivo (<c>precio_pendiente_existe</c>,
    /// <c>vigente_desde_invalido</c>) se detecta en la fase 1 y no escribe nada, y un fallo de la
    /// fase 2 aborta la transacción entera, incluida la salida de la familia de "solo este". Se
    /// confirma con un solo <c>SaveChangesAsync</c>. Si la fase 2 falla, además se sueltan del
    /// <c>ChangeTracker</c> las entidades que esta operación agregó
    /// (<see cref="RastreoDeEntidades.SoltarLoAgregadoDesde"/>): el contexto vive todo el request, y un llamador que
    /// sigue con otro artículo después de un rechazo (<c>ServicioDeCompras.AplicarPrecioSugeridoAsync</c>)
    /// no puede terminar guardando por detrás las filas de una escritura revertida. El resultado es el
    /// <see cref="PrecioVigente"/> del artículo pedido.
    ///
    /// Con el advisory lock, la carrera de <c>ux_precios_vigente</c> (dos primeros precios
    /// concurrentes para el mismo par) YA NO es alcanzable por este camino de servicio: el
    /// segundo llamador espera el lock, y al retomarlo lee el estado YA COMITEADO por el
    /// primero, así que hace un cierre-y-apertura legítimo en vez de chocar contra el índice
    /// único (task 3.11, test adaptado en judgment-day: ambas altas concurrentes terminan en
    /// 201). El backstop (<c>ux_precios_vigente</c>, <c>ManejadorDeErrores</c> → 409
    /// <c>precio_vigente_duplicado</c>) se mantiene igual como defensa de esquema — solo queda
    /// alcanzable por una escritura cruda/fuera de banda que bypasee este servicio (misma
    /// familia que <c>PK_articulos_empresas</c>, Slice 2 judgment-day ronda 2).
    /// </summary>
    /// <param name="modo">Lo que decidió el llamador sobre la familia del artículo
    /// (<see cref="ModoDeAlcanceDeFamilia"/>). El valor por defecto exige decidir: un artículo
    /// miembro de una familia sin decisión se rechaza en vez de escribirse a medias.</param>
    public async Task<PrecioVigente> AbrirNuevoPrecioAsync(
        int idArticulo, int idListaPrecio, decimal precio, DateTimeOffset? vigenteDesde, bool confirmarReemplazo,
        ModoDeAlcanceDeFamilia modo = ModoDeAlcanceDeFamilia.ExigirDecision, CancellationToken ct = default)
    {
        await BuscarArticuloAsync(idArticulo, ct);
        await BuscarListaFijaAsync(idListaPrecio, ct);
        ExigirPrecioValido(precio);

        var idTenant = ExigirTenantDeLaSesion();

        // Sin reintento: ni la fila de precio ni la de auditoría son idempotentes y no hay clave
        // de idempotencia — ambas se construyen de cero dentro del lambda, así que un reintento
        // duplicaría el rastro (y chocaría contra ux_precios_vigente con un 409 falso).
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        return await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            await TomarLockDeMembresiaAsync(idTenant, modo, ct);

            var objetivos = await ResolverObjetivosAsync(idArticulo, idTenant, modo, ct);

            foreach (var idObjetivo in OrdenDeLocksDePares(idTenant, idListaPrecio, objetivos.Ids))
            {
                await TomarLockDelParAsync(idTenant, idObjetivo, idListaPrecio, ct);
            }

            // "ahora" se captura DESPUÉS de todos los locks (judgment-day, item 3) — nunca antes de
            // entrar a la transacción ni en un helper de la escritura. vigenteDesde == null (caso
            // inmediato, EstablecerPrecioAsync) también se resuelve acá, con el mismo "ahora"
            // post-lock para todos los objetivos y para la salida de la familia.
            var ahora = reloj.Ahora;
            var vigenteDesdeEfectivo = vigenteDesde ?? ahora;

            var planes = new List<PlanDeUnArticulo>(objetivos.Ids.Count);

            foreach (var idObjetivo in objetivos.Ids)
            {
                planes.Add(await PlanificarPrecioDeUnArticuloAsync(
                    idObjetivo, idListaPrecio, vigenteDesdeEfectivo, ahora, confirmarReemplazo, idTenant,
                    esDeFamilia: objetivos.Ids.Count > 1, ct));
            }

            // Desde acá todo es escritura. Cualquier fallo, incluido el del guardado, deja las entidades
            // agregadas rastreadas por el contexto: se sueltan antes de propagar el error.
            var yaRastreadas = RastreoDeEntidades.Instantanea(db);

            try
            {
                if (objetivos.IdFamiliaDeLaQueSale is not null)
                {
                    await SacarDeLaFamiliaAsync(idArticulo, idTenant, ahora, ct);
                }

                foreach (var plan in planes)
                {
                    await CerrarFilasDelPlanAsync(plan, vigenteDesdeEfectivo, ahora, ct);
                }

                foreach (var plan in planes)
                {
                    EncolarPrecioNuevo(plan, idListaPrecio, precio, vigenteDesdeEfectivo, ahora, idTenant);
                }

                await db.SaveChangesAsync(ct);
                await transaccion.CommitAsync(ct);
            }
            catch
            {
                RastreoDeEntidades.SoltarLoAgregadoDesde(db, yaRastreadas);
                throw;
            }

            return new PrecioVigente(idArticulo, idListaPrecio, precio, vigenteDesdeEfectivo);
        });
    }

    /// <summary>
    /// La escritura de <c>precios</c> de un artículo RECIÉN CREADO que entra a una familia (doc 10 §3): copia,
    /// para cada lista fija, el estado de precios de <paramref name="idArticuloReferencia"/> —un miembro vivo de
    /// la familia—, de modo que el miembro nuevo nace idéntico a los demás (<see cref="ReglaDeCopiaDePrecios"/>:
    /// el precio vigente a <paramref name="ahora"/>, que arranca en ese instante, y el pendiente si lo hay, con
    /// su fecha). Cada fila insertada lleva su fila de auditoría <c>precio.cambio</c>, sin estado anterior.
    ///
    /// <para>Es <c>internal</c> y solo la llama <c>ServicioDeArticulos.CrearAsync</c>, DENTRO de su transacción
    /// y con ese mismo "ahora": no abre transacción, no guarda y no lee el reloj —el llamador guarda las filas
    /// con su <c>SaveChangesAsync</c>, junto con el artículo—. Solo INSERTA: el artículo nuevo no tiene ninguna
    /// fila que cerrar. Tiene que correr bajo el lock de membresía EXCLUSIVO del llamador: es lo que impide que
    /// una escritura de precios de la familia esté a mitad de camino mientras se lee la referencia. Con él
    /// tomado, ninguna escritura que respete el protocolo puede estar tomando los pares de un artículo que
    /// todavía no existe, así que los locks de par de acá (por clave ascendente, después de las filas, como en
    /// <see cref="AbrirNuevoPrecioAsync"/>) no esperan a nadie: están para que TODA escritura de un par de
    /// <c>precios</c> tome su lock.</para>
    /// </summary>
    internal async Task CopiarEstadoDePreciosAlNuevoMiembroAsync(
        int idArticuloNuevo, int idArticuloReferencia, int idTenant, DateTimeOffset ahora, CancellationToken ct)
    {
        // Solo las filas que pueden ser vigentes o pendientes (abiertas, o cerradas a futuro): la historia
        // cerrada no se copia. La regla descarta lo demás (las filas muertas de un reemplazo con la misma fecha).
        var filasDeLaReferencia = await db.Precios
            .AsNoTracking()
            .Where(p => p.IdArticulo == idArticuloReferencia && (p.VigenteHasta == null || p.VigenteHasta > ahora))
            .Select(p => new { p.IdListaPrecio, p.Monto, p.VigenteDesde, p.VigenteHasta })
            .ToListAsync(ct);

        var filasPorLista = new SortedDictionary<int, IReadOnlyList<FilaDePrecio>>();

        foreach (var lista in filasDeLaReferencia.GroupBy(f => f.IdListaPrecio))
        {
            var filas = ReglaDeCopiaDePrecios.FilasParaElNuevoMiembro(
                [.. lista.Select(f => new FilaDePrecio(f.Monto, f.VigenteDesde, f.VigenteHasta))], ahora);

            if (filas.Count > 0)
            {
                filasPorLista[lista.Key] = filas;
            }
        }

        foreach (var idLista in OrdenDeLocksDeParesDeUnArticulo(idTenant, idArticuloNuevo, filasPorLista.Keys))
        {
            await TomarLockDelParAsync(idTenant, idArticuloNuevo, idLista, ct);
        }

        foreach (var (idLista, filas) in filasPorLista)
        {
            foreach (var fila in filas)
            {
                EncolarFilaDePrecio(
                    idArticuloNuevo, idLista, montoAnterior: null, vigenteDesdeAnterior: null, fila.Monto,
                    fila.VigenteDesde, fila.VigenteHasta, ahora, idTenant);
            }
        }
    }

    /// <summary>La lista "General" del tenant —la compartida marcada como default, la misma que usa la grilla de
    /// artículos— como destino del precio con que nace un artículo. Es <c>internal</c> y solo la llama
    /// <c>ServicioDeArticulos.CrearAsync</c>, dentro de su transacción y antes de escribir nada: sin lista default
    /// <c>409 lista_precio_default_inexistente</c> (también si la lista default está inactiva o la dieron de baja), y una
    /// lista que no es fija <c>400 lista_no_es_fija</c>. La lista se bloquea viva (<c>FOR KEY SHARE</c>, el mismo lock
    /// que los demás catálogos del alta) y su estado se lee UNA vez bajo ese lock: la desactivación o la baja de la
    /// lista toman <c>FOR UPDATE</c> y esperan a esta transacción o ganan antes de la lectura.</summary>
    internal async Task<int> ResolverIdDeLaListaGeneralAsync(GuardaDeReferencias guarda, CancellationToken ct)
    {
        var idCandidata = await db.ListasPrecio
            .AsNoTracking()
            .Where(l => l.EsDefault && l.IdEmpresa == null)
            .Select(l => (int?)l.Id)
            .FirstOrDefaultAsync(ct);

        if (idCandidata is null || !await guarda.BloquearSiEstaVivaAsync<ListaPrecio>(idCandidata.Value, ct))
        {
            throw ListaDefaultInexistente();
        }

        var lista = await db.ListasPrecio
            .AsNoTracking()
            .Where(l => l.Id == idCandidata.Value && l.EsDefault && l.IdEmpresa == null && l.Activo)
            .Select(l => new { l.Id, l.Modo })
            .FirstOrDefaultAsync(ct)
            ?? throw ListaDefaultInexistente();

        if (lista.Modo != ModoLista.Fija)
        {
            throw new ErrorDominio(
                "lista_no_es_fija",
                "Solo se pueden registrar precios propios en listas de modo fija; una derivada se resuelve en lectura.",
                400);
        }

        return lista.Id;
    }

    private static ErrorDominio ListaDefaultInexistente() => new(
        "lista_precio_default_inexistente", "El tenant no tiene una lista de precios por defecto.", 409);

    /// <summary>La escritura del PRIMER precio de un artículo recién creado: una fila abierta desde
    /// <paramref name="ahora"/> con su fila de auditoría <c>precio.cambio</c> sin estado anterior, la misma pareja
    /// que escribe todo cambio de precio. Es <c>internal</c> y solo la llama <c>ServicioDeArticulos.CrearAsync</c>,
    /// DENTRO de su transacción y con su "ahora": no abre transacción, no guarda y no lee el reloj. Solo INSERTA
    /// —el artículo nuevo no tiene filas que cerrar— y toma el lock del par para que toda escritura de un par de
    /// <c>precios</c> lo tome, como <see cref="CopiarEstadoDePreciosAlNuevoMiembroAsync"/>.</summary>
    internal async Task EscribirPrimerPrecioDeUnArticuloNuevoAsync(
        int idArticuloNuevo, int idListaPrecio, decimal precio, int idTenant, DateTimeOffset ahora, CancellationToken ct)
    {
        await TomarLockDelParAsync(idTenant, idArticuloNuevo, idListaPrecio, ct);

        EncolarFilaDePrecio(
            idArticuloNuevo, idListaPrecio, montoAnterior: null, vigenteDesdeAnterior: null, precio, ahora,
            vigenteHasta: null, ahora, idTenant);
    }

    /// <summary>Las listas de precios fijas del tenant, ascendentes por id: las únicas con filas propias en
    /// <c>precios</c>, y por lo tanto las únicas en las que un artículo tiene un estado de precios que alinear.</summary>
    internal async Task<IReadOnlyList<ListaFija>> ListasFijasAsync(CancellationToken ct) =>
        await db.ListasPrecio
            .AsNoTracking()
            .Where(l => l.Modo == ModoLista.Fija)
            .OrderBy(l => l.Id)
            .Select(l => new ListaFija(l.Id, l.Nombre))
            .ToListAsync(ct);

    /// <summary>
    /// FASE 1 de la alineación de precios de una familia (doc 10 §3), solo lecturas: decide, para cada par (artículo
    /// destino, lista fija), qué hace falta para que el estado de precios del destino quede igual al del artículo de
    /// referencia (<see cref="ReglaDeAlineacionDePrecios"/>), y para los pares que se alinean lee y valida las filas que
    /// la escritura va a cerrar con la MISMA planificación que usa un cambio de precio
    /// (<see cref="PlanificarPrecioDeUnArticuloAsync"/>, con "ahora" como inicio del precio nuevo y el reemplazo del
    /// pendiente confirmado). Un conflicto de esa planificación (<c>vigente_desde_invalido</c>) no se propaga: el par
    /// queda como rechazo (<see cref="ResolucionDeAlineacionDePrecios.InalineablePorPrecioPredecesorPosterior"/>) y
    /// decide el llamador. Con un par que se alinea, ese conflicto solo puede ser el del predecesor: la otra comprobación
    /// de <c>vigente_desde_invalido</c> exige una fila vigente que empiece después de "ahora", y una fila que empieza
    /// después de "ahora" es pendiente, no vigente.
    ///
    /// <para>No lee el reloj ni escribe nada ni toma locks: el llamador pasa su "ahora". Sirve igual sin transacción,
    /// para previsualizar.
    /// <paramref name="idsDestino"/> y <paramref name="idsListasFijas"/> no incluyen a la referencia, y el plan recorre los
    /// pares en el orden en que los recibe: los llamadores los pasan ascendentes por id, así que el plan sale ascendente
    /// por id de artículo y después por id de lista.</para>
    /// </summary>
    internal async Task<PlanDeAlineacionDePrecios> PlanificarAlineacionAsync(
        int idArticuloReferencia, IReadOnlyList<int> idsDestino, IReadOnlyList<int> idsListasFijas, int idTenant,
        DateTimeOffset ahora, CancellationToken ct)
    {
        var estados = await LeerEstadosAsync([idArticuloReferencia, .. idsDestino], idsListasFijas, ahora, ct);

        var pares = new List<AlineacionDeUnPar>(idsDestino.Count * idsListasFijas.Count);
        var cierres = new Dictionary<(int IdArticulo, int IdListaPrecio), PlanDeUnArticulo>();

        foreach (var idDestino in idsDestino)
        {
            foreach (var idLista in idsListasFijas)
            {
                var referencia = estados[(idArticuloReferencia, idLista)];
                var actual = estados[(idDestino, idLista)];
                var resolucion = ReglaDeAlineacionDePrecios.Resolver(referencia, actual);

                if (resolucion == ResolucionDeAlineacionDePrecios.Alinear)
                {
                    try
                    {
                        cierres[(idDestino, idLista)] = await PlanificarPrecioDeUnArticuloAsync(
                            idDestino, idLista, vigenteDesdeEfectivo: ahora, ahora, confirmarReemplazo: true, idTenant,
                            esDeFamilia: true, ct);
                    }
                    catch (ErrorDominio error) when (error.Codigo == "vigente_desde_invalido")
                    {
                        resolucion = ResolucionDeAlineacionDePrecios.InalineablePorPrecioPredecesorPosterior;
                    }
                }

                pares.Add(new AlineacionDeUnPar(idDestino, idLista, actual, referencia, resolucion));
            }
        }

        return new PlanDeAlineacionDePrecios(pares, cierres);
    }

    /// <summary>El estado de precios a <paramref name="ahora"/> (<see cref="EstadoDePrecios.De"/>) de cada par
    /// (artículo, lista) del producto cartesiano de los ids pedidos, en UNA consulta. Un par sin ninguna fila tiene el
    /// estado vacío. La consulta pide solo las filas que pueden ser el vigente o el pendiente —abiertas, o cerradas a
    /// futuro—: la historia cerrada no cambia el estado y crece con cada cambio de precio. Solo lectura, sin rastreo.</summary>
    private async Task<Dictionary<(int IdArticulo, int IdListaPrecio), EstadoDePrecios>> LeerEstadosAsync(
        IReadOnlyList<int> idsArticulo, IReadOnlyList<int> idsLista, DateTimeOffset ahora, CancellationToken ct)
    {
        var articulos = idsArticulo.ToArray();
        var listas = idsLista.ToArray();

        var filas = await db.Precios
            .AsNoTracking()
            .Where(p => articulos.Contains(p.IdArticulo) && listas.Contains(p.IdListaPrecio)
                && (p.VigenteHasta == null || p.VigenteHasta > ahora))
            .Select(p => new { p.IdArticulo, p.IdListaPrecio, p.Monto, p.VigenteDesde, p.VigenteHasta })
            .ToListAsync(ct);

        var filasPorPar = filas.ToLookup(f => (f.IdArticulo, f.IdListaPrecio));
        var estados = new Dictionary<(int IdArticulo, int IdListaPrecio), EstadoDePrecios>(articulos.Length * listas.Length);

        foreach (var idArticulo in articulos)
        {
            foreach (var idLista in listas)
            {
                estados[(idArticulo, idLista)] = EstadoDePrecios.De(
                    [.. filasPorPar[(idArticulo, idLista)].Select(f => new FilaDePrecio(f.Monto, f.VigenteDesde, f.VigenteHasta))],
                    ahora);
            }
        }

        return estados;
    }

    /// <summary>
    /// Los locks de par (artículo, lista) de TODOS los pares del producto cartesiano de los artículos y las listas
    /// pedidos, en orden ascendente de su CLAVE (<see cref="OrdenDeLocksDeParesDeVariosArticulosYListas"/>), paso (3) del
    /// orden global de locks de las familias. Es el superconjunto de los pares que la alineación puede escribir: se toma
    /// ANTES de leer ningún estado de precios, así que no hace falta leer para saber cuáles escribir. Tiene que correr
    /// dentro de la transacción del llamador, después del lock de membresía y de las filas de los artículos.
    /// </summary>
    internal async Task TomarLocksDeParesAsync(
        int idTenant, IReadOnlyList<int> idsArticulo, IReadOnlyList<int> idsLista, CancellationToken ct)
    {
        var pares = idsArticulo.SelectMany(idArticulo => idsLista.Select(idLista => (idArticulo, idLista)));

        foreach (var (idArticulo, idLista) in OrdenDeLocksDeParesDeVariosArticulosYListas(idTenant, pares))
        {
            await TomarLockDelParAsync(idTenant, idArticulo, idLista, ct);
        }
    }

    /// <summary>
    /// FASE 2 de la alineación de precios de una familia: escribe lo que <see cref="PlanificarAlineacionAsync"/>
    /// planificó, sin volver a leer nada. Es una precondición del llamador que el plan no tenga rechazos
    /// (<see cref="PlanDeAlineacionDePrecios.PrimerRechazo"/> es <c>null</c>): con un plan que tiene alguno falla fuerte
    /// con <see cref="InvalidOperationException"/> antes de escribir nada, en vez de escribir solo los pares que se
    /// alinean y dejar los rechazados sin avisar. También son del llamador, y este método no los puede comprobar, que
    /// "ahora" sea el mismo con que se planificó y que tenga tomados los locks de los pares, dentro de SU transacción y
    /// con SU <c>SaveChangesAsync</c>, que guarda las filas y su auditoría juntas.
    ///
    /// <para>Mismas reglas de cierre que un cambio de precio, par por par y solo para los que se alinean: se cierra la fila
    /// abierta del destino y, si era pendiente, se re-cierra su predecesor
    /// (<see cref="CerrarFilasDelPlanAsync"/>, con "ahora" como inicio del precio nuevo: el reemplazo de un pendiente lo
    /// cierra en su propio inicio). Después se encolan las filas del estado de la referencia
    /// (<see cref="ReglaDeCopiaDePrecios.FilasDelEstado"/>: la vigente desde "ahora", cerrada donde empieza el pendiente, y
    /// el pendiente con su fecha), cada una con su fila de auditoría <c>precio.cambio</c> por
    /// <see cref="EncolarFilaDePrecio"/>. El valor anterior de la primera fila es la fila abierta que tenía el destino
    /// (ninguno si no tenía) y el de la segunda, la primera: cada fila registra el paso desde el estado inmediato
    /// anterior.</para>
    /// </summary>
    internal async Task EscribirAlineacionAsync(
        PlanDeAlineacionDePrecios plan, int idTenant, DateTimeOffset ahora, CancellationToken ct)
    {
        if (plan.PrimerRechazo is not null)
        {
            throw new InvalidOperationException(
                "EscribirAlineacionAsync recibió un plan con rechazos: el llamador tiene que rechazar el pedido antes de escribir.");
        }

        var aAlinear = plan.Pares.Where(par => par.Resolucion == ResolucionDeAlineacionDePrecios.Alinear).ToList();

        foreach (var par in aAlinear)
        {
            await CerrarFilasDelPlanAsync(plan.Cierres[(par.IdArticulo, par.IdListaPrecio)], ahora, ahora, ct);
        }

        foreach (var par in aAlinear)
        {
            var cierre = plan.Cierres[(par.IdArticulo, par.IdListaPrecio)];
            var montoAnterior = cierre.FilaAbierta?.Monto;
            var vigenteDesdeAnterior = cierre.FilaAbierta?.VigenteDesde;

            foreach (var fila in ReglaDeCopiaDePrecios.FilasDelEstado(par.Referencia, ahora))
            {
                EncolarFilaDePrecio(
                    par.IdArticulo, par.IdListaPrecio, montoAnterior, vigenteDesdeAnterior, fila.Monto, fila.VigenteDesde,
                    fila.VigenteHasta, ahora, idTenant);

                montoAnterior = fila.Monto;
                vigenteDesdeAnterior = fila.VigenteDesde;
            }
        }
    }

    /// <summary>
    /// Las validaciones de los precios del guardado de un artículo que no necesitan transacción: cada lista aparece una sola
    /// vez entre <paramref name="escrituras"/> y <paramref name="listasACancelar"/> (<c>400 lista_de_precio_repetida</c>), existe
    /// y es fija (<c>400 referencia_invalida</c>, <c>400 lista_no_es_fija</c>), el precio entra en la columna
    /// (<c>400 precio_invalido</c>) y una fecha de inicio no está en el pasado (<c>400 vigente_desde_en_el_pasado</c>, con la
    /// misma tolerancia que <see cref="ProgramarPrecioAsync"/>).
    /// </summary>
    internal async Task ValidarPreciosDelGuardadoAsync(
        IReadOnlyList<EscrituraDePrecioDeLista> escrituras, IReadOnlyList<int> listasACancelar, CancellationToken ct)
    {
        var listas = escrituras.Select(e => e.IdListaPrecio).Concat(listasACancelar).ToList();

        if (listas.Distinct().Count() != listas.Count)
        {
            throw new ErrorDominio(
                "lista_de_precio_repetida",
                "Cada lista de precios puede aparecer una sola vez entre los precios y los programados a cancelar.",
                400);
        }

        foreach (var escritura in escrituras)
        {
            await BuscarListaFijaAsync(escritura.IdListaPrecio, ct);
            ExigirPrecioValido(escritura.Precio);

            if (escritura.VigenteDesde is { } vigenteDesde)
            {
                ExigirVigenteDesdeFuturo(vigenteDesde);
            }
        }

        foreach (var idLista in listasACancelar)
        {
            await BuscarListaFijaAsync(idLista, ct);
        }
    }

    /// <summary>
    /// FASE 1 de los precios del guardado de un artículo, solo lecturas: planifica cada escritura sobre cada artículo de
    /// <paramref name="idsObjetivo"/> con la MISMA planificación que <see cref="AbrirNuevoPrecioAsync"/>
    /// (<see cref="PlanificarPrecioDeUnArticuloAsync"/>; sin <c>VigenteDesde</c>, el precio rige desde <paramref name="ahora"/>)
    /// y, por cada lista a cancelar, la fila pendiente de cada objetivo y su predecesor. Una lista a cancelar sin ningún
    /// pendiente en los objetivos es <c>409 precio_programado_inexistente</c>; un objetivo sin pendiente en esa lista no tiene
    /// nada que cancelar y se saltea.
    ///
    /// <para>Corre dentro de la transacción del llamador, que ya tiene el lock de membresía, las filas de los objetivos
    /// bloqueadas y los locks de los pares (<see cref="TomarLocksDeParesAsync"/>), y pasa su "ahora", leído después de
    /// todos ellos. No escribe nada: un rechazo de cualquier par corta antes de que se escriba ninguno.</para>
    /// </summary>
    internal async Task<PlanDePreciosDelGuardado> PlanificarPreciosDelGuardadoAsync(
        IReadOnlyList<int> idsObjetivo, IReadOnlyList<EscrituraDePrecioDeLista> escrituras,
        IReadOnlyList<int> listasACancelar, int idTenant, DateTimeOffset ahora, CancellationToken ct)
    {
        var esDeFamilia = idsObjetivo.Count > 1;
        var planesDeEscritura = new List<(EscrituraDePrecioDeLista, IReadOnlyList<PlanDeUnArticulo>)>(escrituras.Count);

        foreach (var escritura in escrituras)
        {
            var planes = new List<PlanDeUnArticulo>(idsObjetivo.Count);

            foreach (var idObjetivo in idsObjetivo)
            {
                planes.Add(await PlanificarPrecioDeUnArticuloAsync(
                    idObjetivo, escritura.IdListaPrecio, escritura.VigenteDesde ?? ahora, ahora,
                    escritura.ConfirmarReemplazo, idTenant, esDeFamilia, ct));
            }

            planesDeEscritura.Add((escritura, planes));
        }

        var planesDeCancelacion = new List<(int, IReadOnlyList<PlanDeUnArticulo>)>(listasACancelar.Count);

        foreach (var idLista in listasACancelar)
        {
            var planes = new List<PlanDeUnArticulo>(idsObjetivo.Count);

            foreach (var idObjetivo in idsObjetivo)
            {
                if (await BuscarFilaAbiertaAsync(idObjetivo, idLista, idTenant, ct) is { } fila && fila.VigenteDesde > ahora)
                {
                    var predecesor = await BuscarPredecesorAsync(idObjetivo, idLista, idTenant, fila.Id, fila.VigenteDesde, ct);
                    planes.Add(new PlanDeUnArticulo(idObjetivo, fila, EsPendiente: true, predecesor));
                }
            }

            if (planes.Count == 0)
            {
                throw ErrorDominio.Conflicto(
                    "precio_programado_inexistente", $"No hay un precio programado que cancelar en la lista {idLista}.");
            }

            planesDeCancelacion.Add((idLista, planes));
        }

        return new PlanDePreciosDelGuardado(planesDeEscritura, planesDeCancelacion);
    }

    /// <summary>
    /// FASE 2 de los precios del guardado de un artículo: escribe lo que <see cref="PlanificarPreciosDelGuardadoAsync"/>
    /// planificó, sin volver a leer. Una escritura cierra y encola como <see cref="AbrirNuevoPrecioAsync"/>
    /// (<see cref="CerrarFilasDelPlanAsync"/> y <see cref="EncolarPrecioNuevo"/>). Cancelar un programado lo cierra en su
    /// propio inicio (ventana vacía, igual que su reemplazo) y reabre su predecesor, que vuelve a ser el vigente: ninguna
    /// fila cambia de importe ni de inicio, y el cambio queda en la auditoría <c>precio.cambio</c>. No guarda ni confirma:
    /// las filas nuevas y su auditoría van en el <c>SaveChangesAsync</c> del llamador.
    /// </summary>
    internal async Task EscribirPreciosDelGuardadoAsync(
        PlanDePreciosDelGuardado plan, int idTenant, DateTimeOffset ahora, CancellationToken ct)
    {
        foreach (var (escritura, planes) in plan.Escrituras)
        {
            foreach (var planDeUnArticulo in planes)
            {
                await CerrarFilasDelPlanAsync(planDeUnArticulo, escritura.VigenteDesde ?? ahora, ahora, ct);
            }
        }

        foreach (var (idLista, planes) in plan.Cancelaciones)
        {
            foreach (var planDeUnArticulo in planes)
            {
                var pendiente = planDeUnArticulo.FilaAbierta!.Value;

                await CerrarFilaAsync(pendiente.Id, pendiente.VigenteDesde, ahora, ct);

                if (planDeUnArticulo.Predecesor is { } predecesor)
                {
                    await ReabrirFilaAsync(predecesor.Id, ahora, ct);
                }

                RegistrarCancelacionDeProgramado(
                    planDeUnArticulo.IdArticulo, idLista, pendiente, planDeUnArticulo.Predecesor, idTenant);
            }
        }

        foreach (var (escritura, planes) in plan.Escrituras)
        {
            foreach (var planDeUnArticulo in planes)
            {
                EncolarPrecioNuevo(
                    planDeUnArticulo, escritura.IdListaPrecio, escritura.Precio, escritura.VigenteDesde ?? ahora, ahora,
                    idTenant);
            }
        }
    }

    /// <summary>La auditoría <c>precio.cambio</c> de la cancelación de un programado: el valor anterior es el programado y
    /// el nuevo, el predecesor que vuelve a regir (importe y fecha <c>null</c> si el programado era el primer precio del
    /// par), con la marca <c>programado_cancelado</c>.</summary>
    private void RegistrarCancelacionDeProgramado(
        int idArticulo, int idListaPrecio, FilaVigente pendiente, FilaVigente? predecesor, int idTenant)
    {
        var anterior = new Dictionary<string, object?>
        {
            ["id_lista_precio"] = idListaPrecio,
            ["monto"] = pendiente.Monto,
            ["vigente_desde"] = pendiente.VigenteDesde
        };

        var nuevo = new Dictionary<string, object?>
        {
            ["id_lista_precio"] = idListaPrecio,
            ["monto"] = predecesor?.Monto,
            ["vigente_desde"] = predecesor?.VigenteDesde,
            ["programado_cancelado"] = true
        };

        Auditoria.Registrar(new RegistroDeAuditoria(
            idTenant, idPuntoVenta: null, AccionAuditada.PrecioCambio, idArticulo, anterior, nuevo));
    }

    /// <summary>Lock de membresía de familias del tenant (<see cref="LockDeMembresiaDeFamilias"/>),
    /// PRIMERA sentencia de la transacción: exclusivo solo cuando el modo puede cambiar la pertenencia
    /// (<see cref="ReglaDeFamilias.RequiereLockExclusivo"/>), compartido en los demás. La elección es
    /// previa a cualquier lectura y no se promueve después.</summary>
    private async Task TomarLockDeMembresiaAsync(int idTenant, ModoDeAlcanceDeFamilia modo, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        if (ReglaDeFamilias.RequiereLockExclusivo(modo))
        {
            await LockDeMembresiaDeFamilias.TomarExclusivoAsync(conexion, transaccionCruda, idTenant, ct);
        }
        else
        {
            await LockDeMembresiaDeFamilias.TomarCompartidoAsync(conexion, transaccionCruda, idTenant, ct);
        }
    }

    /// <summary>
    /// Lee la pertenencia del artículo bajo el lock de membresía, bloquea lo que corresponda y devuelve
    /// los ids que hay que escribir, ascendentes. Ni <c>BuscarArticuloAsync</c> ni ninguna lectura
    /// previa a la transacción decide acá: la lectura de <c>id_familia</c> es UNA sola y nace después
    /// del lock (<c>single-read-under-lock</c>). No escribe nada: la salida de la familia de "solo
    /// este" queda para <see cref="SacarDeLaFamiliaAsync"/>, después de resolver "ahora".
    /// </summary>
    private async Task<ObjetivosDeLaEscritura> ResolverObjetivosAsync(
        int idArticulo, int idTenant, ModoDeAlcanceDeFamilia modo, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        var idFamilia = await MembresiaDeFamilias.LeerIdFamiliaAsync(conexion, transaccionCruda, idArticulo, idTenant, ct);

        switch (ReglaDeFamilias.ResolverAlcance(modo, esMiembro: idFamilia is not null))
        {
            case ResolucionDeAlcanceDeFamilia.SoloElArticulo:
                return new ObjetivosDeLaEscritura([idArticulo], IdFamiliaDeLaQueSale: null);

            case ResolucionDeAlcanceDeFamilia.TodaLaFamilia:
                var miembros = await MembresiaDeFamilias.BloquearMiembrosAsync(
                    conexion, transaccionCruda, idFamilia!.Value, idTenant, ct);

                // Los escritores de pertenencia toman el lock de membresía exclusivo, así que bajo
                // el lock este artículo es miembro. Si no aparece, alguien cambió su pertenencia
                // (o lo dio de baja) sin respetar el protocolo: se rechaza en vez de devolverle
                // al cliente un precio aplicado a la familia que no lo incluye.
                if (!miembros.Contains(idArticulo))
                {
                    throw MembresiaDeFamilias.ErrorDeFamiliaCambio();
                }

                return new ObjetivosDeLaEscritura(miembros, IdFamiliaDeLaQueSale: null);

            case ResolucionDeAlcanceDeFamilia.SalirDeLaFamilia:
                await MembresiaDeFamilias.BloquearFilaDelArticuloAsync(
                    conexion, transaccionCruda, idArticulo, idFamilia!.Value, idTenant, ct);
                return new ObjetivosDeLaEscritura([idArticulo], IdFamiliaDeLaQueSale: idFamilia);

            case ResolucionDeAlcanceDeFamilia.AlcanceRequerido:
                throw await MembresiaDeFamilias.ErrorDeAlcanceRequeridoAsync(
                    conexion, transaccionCruda, idFamilia!.Value, idTenant,
                    "el cambio de precio tiene que indicar si se aplica a toda la familia o solo a este artículo.", ct);

            case ResolucionDeAlcanceDeFamilia.FamiliaCambio:
                throw MembresiaDeFamilias.ErrorDeFamiliaCambio();

            default:
                throw new InvalidOperationException("Resolución de alcance de familia desconocida.");
        }
    }

    /// <summary>
    /// FASE 1, solo lecturas y validaciones: lee el estado del par de UN artículo objetivo y rechaza lo
    /// que no se puede escribir. No cierra ninguna fila, no registra auditoría y no agrega ninguna
    /// entidad: así un rechazo de un miembro posterior no deja nada hecho por los anteriores. Todos los objetivos comparten <paramref name="ahora"/> y
    /// <paramref name="vigenteDesdeEfectivo"/>. <paramref name="esDeFamilia"/> solo cambia la redacción
    /// de <c>precio_pendiente_existe</c>, que con más de un objetivo puede referirse a otro miembro.
    /// </summary>
    private async Task<PlanDeUnArticulo> PlanificarPrecioDeUnArticuloAsync(
        int idArticulo, int idListaPrecio, DateTimeOffset vigenteDesdeEfectivo, DateTimeOffset ahora,
        bool confirmarReemplazo, int idTenant, bool esDeFamilia, CancellationToken ct)
    {
        var filaAbierta = await BuscarFilaAbiertaAsync(idArticulo, idListaPrecio, idTenant, ct);

        if (filaAbierta is not { } fila)
        {
            return new PlanDeUnArticulo(idArticulo, FilaAbierta: null, EsPendiente: false, Predecesor: null);
        }

        // Reemplazar una fila pendiente con la MISMA fecha ("corregir el importe
        // manteniendo la fecha") es una operación legítima — exactamente por eso
        // BuscarPredecesorAsync tiene que ser determinístico y excluir filas muertas
        // (judgment-day ronda 3, item 1): un reemplazo mismo-fecha deja una fila muerta
        // (vigente_desde == vigente_hasta) que puede compartir límite con el predecesor
        // real si esa fila, a su vez, se vuelve a reemplazar.
        var esPendiente = fila.VigenteDesde > ahora;

        if (esPendiente && !confirmarReemplazo)
        {
            throw ErrorDominio.Conflicto(
                "precio_pendiente_existe",
                esDeFamilia
                    ? "Ya existe un precio pendiente en esta lista para al menos un artículo de la familia; hay que confirmar el reemplazo."
                    : "Ya existe un precio pendiente para este artículo en esta lista; confirmá el reemplazo.");
        }

        if (!esPendiente && vigenteDesdeEfectivo < fila.VigenteDesde)
        {
            throw new ErrorDominio(
                "vigente_desde_invalido",
                "vigente_desde no puede ser anterior al del precio vigente actual.",
                400);
        }

        // (judgment-day ronda 2, item 1) Chequeo SIMÉTRICO al de arriba, pero contra el
        // PREDECESOR en vez de contra la fila activa: si `fila` es pendiente, buscamos
        // ANTES de tocar nada quién es su predecesor (la fila cuyo vigente_hasta coincide
        // con el vigente_desde original de `fila`) y rechazamos si la fecha nueva cae en
        // o antes del inicio de ESE predecesor — mismo criterio de "no anterior al inicio
        // de la fila que se está por afectar" que el chequeo de la fila activa, aplicado
        // un nivel más atrás. Sin esto, el re-cierre del predecesor
        // (CerrarFilasDelPlanAsync) lo dejaba con un límite ANTERIOR a su propio inicio,
        // invirtiendo su intervalo (vigente_hasta < vigente_desde) — silencioso hasta la
        // constraint de esquema (ck_precios_ventana_valida), que acá se adelanta con un
        // 400 claro y sin tocar ninguna fila.
        FilaVigente? predecesor = esPendiente
            ? await BuscarPredecesorAsync(idArticulo, idListaPrecio, idTenant, fila.Id, fila.VigenteDesde, ct)
            : null;

        if (predecesor is { } pred && vigenteDesdeEfectivo <= pred.VigenteDesde)
        {
            throw new ErrorDominio(
                "vigente_desde_invalido",
                "vigente_desde no puede ser anterior o igual al del precio predecesor.",
                400);
        }

        return new PlanDeUnArticulo(idArticulo, fila, esPendiente, predecesor);
    }

    /// <summary>
    /// FASE 2, primera mitad: cierra la fila abierta del objetivo y, si era pendiente, re-cierra también
    /// su predecesor. Son <c>UPDATE</c> crudos sobre la transacción: no dejan nada en el
    /// <c>ChangeTracker</c>.
    /// </summary>
    private async Task CerrarFilasDelPlanAsync(
        PlanDeUnArticulo plan, DateTimeOffset vigenteDesdeEfectivo, DateTimeOffset ahora, CancellationToken ct)
    {
        if (plan.FilaAbierta is not { } fila)
        {
            return;
        }

        // Reemplazo de una fila PENDIENTE: se cierra en su PROPIO vigente_desde (ventana
        // vacía, vigente_hasta == vigente_desde), no en el vigente_desde de la fila
        // nueva. Si se cerrara ahí, un reemplazo con una fecha nueva POSTERIOR a la
        // original dejaría al precio reemplazado brevemente "vigente" entre su fecha
        // original y la fecha nueva — exactamente lo que "reemplazado" dice que NO tiene
        // que pasar (spec: "the $150 pending row is REPLACED by the $160 one", no
        // "activo hasta que el nuevo empiece"). Para la fila ACTIVA (no pendiente) el
        // criterio es el opuesto y correcto: se cierra en el vigente_desde de la fila
        // nueva, porque esa fila SÍ estuvo vigente hasta ese momento (spec: "the $100
        // row's vigente_hasta is set to the new row's vigente_desde").
        var vigenteHastaDeLaFilaCerrada = plan.EsPendiente ? fila.VigenteDesde : vigenteDesdeEfectivo;

        await CerrarFilaAsync(fila.Id, vigenteHastaDeLaFilaCerrada, ahora, ct);

        if (plan.Predecesor is { } predecesor)
        {
            // (judgment-day, item 1) El PREDECESOR — la fila que se cerró originalmente
            // al abrirse `fila` (su vigente_hasta == fila.VigenteDesde) — queda con un
            // límite VIEJO si no se corrige acá. Sin esto: una fecha nueva ANTERIOR a la
            // original produce SOLAPAMIENTO (dos filas satisfacen el predicado "vigente"
            // en el rango entre ambas fechas — el historial miente); una fecha nueva
            // POSTERIOR produce un HUECO (ningún precio vigente en ese rango). Se
            // re-cierra al vigente_desde EFECTIVO de la fila nueva — mismo criterio que
            // la fila ACTIVA usa arriba para su propio cierre. El chequeo simétrico de la
            // fase 1 ya garantizó que `vigenteDesdeEfectivo` es estrictamente posterior
            // al inicio de este predecesor, así que el intervalo resultante nunca se
            // invierte.
            await CerrarFilaAsync(predecesor.Id, vigenteDesdeEfectivo, ahora, ct);
        }
    }

    /// <summary>
    /// FASE 2, segunda mitad, sin I/O: encola la fila de auditoría y la fila de precio nueva de UN
    /// objetivo (design call site 1 / task 2.1), después de los cierres: ambas quedan en el MISMO
    /// <c>SaveChangesAsync</c> de <see cref="AbrirNuevoPrecioAsync"/>, así que un INSERT de auditoría
    /// roto (fail-closed) revierte también el cambio de precio —y, con una familia, el de todos los
    /// miembros—.
    /// </summary>
    private void EncolarPrecioNuevo(
        PlanDeUnArticulo plan, int idListaPrecio, decimal precio, DateTimeOffset vigenteDesdeEfectivo,
        DateTimeOffset ahora, int idTenant) =>
        EncolarFilaDePrecio(
            plan.IdArticulo, idListaPrecio, plan.FilaAbierta?.Monto, plan.FilaAbierta?.VigenteDesde, precio,
            vigenteDesdeEfectivo, vigenteHasta: null, ahora, idTenant);

    /// <summary>La pareja que toda fila nueva de <c>precios</c> tiene que ser: la fila de auditoría
    /// <c>precio.cambio</c> y la fila de precio, encoladas las dos en el MISMO <c>SaveChangesAsync</c> del
    /// llamador, sin I/O. <paramref name="montoAnterior"/> y <paramref name="vigenteDesdeAnterior"/> son el
    /// estado previo del par (ambos <c>null</c> ⇒ primer precio).</summary>
    private void EncolarFilaDePrecio(
        int idArticulo, int idListaPrecio, decimal? montoAnterior, DateTimeOffset? vigenteDesdeAnterior,
        decimal monto, DateTimeOffset vigenteDesde, DateTimeOffset? vigenteHasta, DateTimeOffset ahora, int idTenant)
    {
        var (valorAnterior, valorNuevo) = PayloadDeAuditoria.CambioDePrecio(
            idListaPrecio, montoAnterior, vigenteDesdeAnterior, monto, vigenteDesde);

        Auditoria.Registrar(new RegistroDeAuditoria(
            idTenant, idPuntoVenta: null, AccionAuditada.PrecioCambio, idArticulo, valorAnterior, valorNuevo));

        db.Precios.Add(new Precio
        {
            IdArticulo = idArticulo,
            IdListaPrecio = idListaPrecio,
            Monto = monto,
            VigenteDesde = vigenteDesde,
            VigenteHasta = vigenteHasta,
            CreatedAt = ahora,
            UpdatedAt = ahora
        });
    }

    /// <summary>Precio vigente de UN artículo en UNA lista a una fecha (spec: Current-Price
    /// Query Semantics By Date; Derived List Price Resolution At Read Time). <paramref
    /// name="fecha"/> por defecto es <c>reloj.Ahora</c>.
    ///
    /// <para>(judgment-day, item 5b) Divergencia DELIBERADA con <see cref="PreciosVigentesAsync"/>:
    /// acá NO se filtra por <c>lista.Activo</c> — una búsqueda puntual por id explícito puede
    /// resolver una lista inactiva (el llamador ya sabe qué lista quiere; una lista
    /// desactivada no deja de tener historial de precios válido). <see
    /// cref="PreciosVigentesAsync"/> sí filtra por <c>Activo</c> porque ahí el criterio es "qué
    /// listas mostrar por default", no "resolvé esta lista puntual". Documentado acá y en el
    /// otro método para que la próxima persona que lo lea no lo confunda con un bug.</para>
    /// </summary>
    public async Task<PrecioVigente> PrecioVigenteAsync(
        int idArticulo, int idListaPrecio, DateTimeOffset? fecha, CancellationToken ct = default)
    {
        await BuscarArticuloAsync(idArticulo, ct);
        var lista = await BuscarListaAsync(idListaPrecio, ct);

        return await ResolverPrecioAsync(idArticulo, lista, fecha ?? reloj.Ahora, ct);
    }

    /// <summary>Precio vigente de un artículo en TODAS las listas activas del tenant a una fecha
    /// — endpoint "single artículo across listas" (scope de esta slice).
    ///
    /// <para>(judgment-day, item 5b) Filtra por <c>Activo</c> a propósito, a diferencia de <see
    /// cref="PrecioVigenteAsync"/> (que resuelve cualquier lista por id explícito, activa o no)
    /// — ver el doc-comment de ese método para el criterio completo.</para>
    ///
    /// <para>(judgment-day, item 5c, INFO para la etapa POS) <c>N+1</c> deliberado: una consulta
    /// por lista dentro del <c>foreach</c>, sin batchear. Aceptable para este endpoint
    /// "single artículo" (pocas listas por tenant), pero el catálogo del POS (etapa 5) va a
    /// necesitar resolver precios de MUCHOS artículos a la vez — ahí sí va a hacer falta
    /// batchear esta resolución (probablemente una consulta por lista sobre TODOS los artículos
    /// del catálogo, no una por artículo). No se refactoriza acá porque está fuera del alcance
    /// de esta slice.</para>
    /// </summary>
    public async Task<IReadOnlyList<PrecioVigente>> PreciosVigentesAsync(
        int idArticulo, DateTimeOffset? fecha, CancellationToken ct = default)
    {
        await BuscarArticuloAsync(idArticulo, ct);

        var fechaConsulta = fecha ?? reloj.Ahora;
        var listas = await db.ListasPrecio.Where(l => l.Activo).ToListAsync(ct);

        var resultado = new List<PrecioVigente>(listas.Count);
        foreach (var lista in listas)
        {
            resultado.Add(await ResolverPrecioAsync(idArticulo, lista, fechaConsulta, ct));
        }

        return resultado;
    }

    /// <summary>
    /// Resolución batch (stage-4-ofertas, task 3.4; spec: precios / Batch Current-Price
    /// Resolution; design: Batch Boundary) — ADITIVA: <see cref="PrecioVigenteAsync"/> y
    /// <see cref="PreciosVigentesAsync"/> quedan sin tocar, misma firma y semántica (design
    /// decision 5). Devuelve el producto cartesiano completo de <paramref name="idsArticulo"/> ×
    /// <paramref name="idsListaPrecio"/> — nunca una consulta por par.
    ///
    /// <para>Presupuesto fijo de 3 consultas, independiente de N artículos × M listas: (1) las
    /// listas pedidas por id, SIN filtro de <c>Activo</c> — mismo criterio explícito-por-id que
    /// <see cref="PrecioVigenteAsync"/>, documentado ahí, no el "qué listas mostrar por default"
    /// de <see cref="PreciosVigentesAsync"/>; (2) las listas base de las <c>derivada</c>s
    /// pedidas, solo si alguna no vino ya incluida en (1); (3) UNA consulta de <c>precios</c> con
    /// <c>= ANY</c> sobre el set de artículos y el set de listas <c>fija</c> involucradas (pedidas
    /// + bases), agrupada en memoria por <c>OrderByDescending(VigenteDesde)</c> — misma
    /// determinismo defensivo que <see cref="ObtenerPrecioFijaAsync"/>. Las derivadas se resuelven
    /// con el mismo <see cref="ResolvedorDePrecios.ResolverPrecioDerivado"/> que
    /// <see cref="ResolverPrecioAsync"/> (profundidad 1, guarda de precio negativo incluida).
    /// </para>
    /// </summary>
    public async Task<IReadOnlyDictionary<(int IdArticulo, int IdListaPrecio), PrecioDeLista>> PreciosDeListaEnLoteAsync(
        IReadOnlyList<int> idsArticulo, IReadOnlyList<int> idsListaPrecio, DateTimeOffset fecha,
        CancellationToken ct = default)
    {
        if (idsArticulo.Count == 0 || idsListaPrecio.Count == 0)
        {
            return new Dictionary<(int, int), PrecioDeLista>();
        }

        // (1) Listas pedidas por id — sin filtro de Activo.
        var listasPedidas = await db.ListasPrecio
            .Where(l => idsListaPrecio.Contains(l.Id))
            .ToListAsync(ct);

        var idsListaFaltantes = idsListaPrecio.Except(listasPedidas.Select(l => l.Id)).ToList();
        if (idsListaFaltantes.Count > 0)
        {
            throw new ErrorDominio(
                "referencia_invalida", $"No existe la lista de precios {idsListaFaltantes[0]}.", 400);
        }

        var listaPorId = listasPedidas.ToDictionary(l => l.Id);

        var derivadas = listasPedidas.Where(l => l.Modo == ModoLista.Derivada).ToList();
        var idsBase = derivadas
            .Select(d => d.IdListaBase
                ?? throw new InvalidOperationException(
                    $"La lista {d.Id} es derivada sin id_lista_base — invariante de ServicioDeListasPrecio violado."))
            .Distinct()
            .ToList();

        // (2) Listas base de las derivadas — solo las que no vinieron ya en (1).
        var idsBaseFaltantes = idsBase.Except(listaPorId.Keys).ToList();
        if (idsBaseFaltantes.Count > 0)
        {
            var basesCargadas = await db.ListasPrecio
                .Where(l => idsBaseFaltantes.Contains(l.Id))
                .ToListAsync(ct);

            foreach (var listaBaseCargada in basesCargadas)
            {
                listaPorId[listaBaseCargada.Id] = listaBaseCargada;
            }
        }

        foreach (var derivada in derivadas)
        {
            var idListaBase = derivada.IdListaBase!.Value;
            if (!listaPorId.TryGetValue(idListaBase, out var listaBase))
            {
                throw new ErrorDominio("referencia_invalida", $"No existe la lista base {idListaBase}.", 400);
            }

            if (listaBase.Modo != ModoLista.Fija)
            {
                throw new ErrorDominio(
                    "lista_base_invalida",
                    "La lista base de una lista derivada no puede ser a su vez derivada.",
                    400);
            }
        }

        // (3) UNA consulta de precios sobre todas las listas fija involucradas.
        var idsListaFija = listaPorId.Values
            .Where(l => l.Modo == ModoLista.Fija)
            .Select(l => l.Id)
            .Distinct()
            .ToList();

        var filas = idsListaFija.Count == 0
            ? []
            : await db.Precios
                .Where(p =>
                    idsArticulo.Contains(p.IdArticulo) && idsListaFija.Contains(p.IdListaPrecio) &&
                    p.VigenteDesde <= fecha && (p.VigenteHasta == null || p.VigenteHasta > fecha))
                .ToListAsync(ct);

        var montoFijaPorPar = filas
            .GroupBy(p => (p.IdArticulo, p.IdListaPrecio))
            .ToDictionary(g => g.Key, g => g.OrderByDescending(p => p.VigenteDesde).First().Monto);

        var resultado = new Dictionary<(int, int), PrecioDeLista>(idsArticulo.Count * idsListaPrecio.Count);

        foreach (var idArticulo in idsArticulo)
        {
            foreach (var idListaPrecio in idsListaPrecio)
            {
                var lista = listaPorId[idListaPrecio];

                if (lista.Modo == ModoLista.Fija)
                {
                    decimal? monto = montoFijaPorPar.TryGetValue((idArticulo, idListaPrecio), out var montoFija)
                        ? montoFija
                        : null;
                    resultado[(idArticulo, idListaPrecio)] = new PrecioDeLista(monto, monto, null);
                    continue;
                }

                var idListaBase = lista.IdListaBase!.Value;
                var montoBase = montoFijaPorPar.TryGetValue((idArticulo, idListaBase), out var montoBaseValor)
                    ? montoBaseValor
                    : (decimal?)null;

                if (montoBase is null)
                {
                    resultado[(idArticulo, idListaPrecio)] = new PrecioDeLista(null, null, lista.Porcentaje);
                    continue;
                }

                var porcentaje = lista.Porcentaje
                    ?? throw new ErrorDominio(
                        "precio_derivado_invalido",
                        $"La lista derivada {lista.Id} no tiene porcentaje configurado.",
                        422);

                resultado[(idArticulo, idListaPrecio)] = new PrecioDeLista(
                    ResolvedorDePrecios.ResolverPrecioDerivado(montoBase.Value, porcentaje), montoBase.Value, porcentaje);
            }
        }

        return resultado;
    }

    /// <summary>Los precios vigentes en lote de <see cref="PreciosDeListaEnLoteAsync"/> sin el detalle de la lista base: el
    /// monto de cada par (artículo, lista), ya derivado si la lista lo es.</summary>
    public async Task<IReadOnlyDictionary<(int IdArticulo, int IdListaPrecio), decimal?>> PreciosVigentesEnLoteAsync(
        IReadOnlyList<int> idsArticulo, IReadOnlyList<int> idsListaPrecio, DateTimeOffset fecha,
        CancellationToken ct = default)
    {
        var enLote = await PreciosDeListaEnLoteAsync(idsArticulo, idsListaPrecio, fecha, ct);

        return enLote.ToDictionary(p => p.Key, p => p.Value.Monto);
    }

    /// <summary>Historial completo (spec: Price History Never Overwrites, "Historical prices
    /// remain queryable") — solo tiene sentido para una lista <c>fija</c>: una <c>derivada</c>
    /// nunca tiene filas propias.</summary>
    public async Task<IReadOnlyList<HistorialDePrecio>> HistorialDePrecioAsync(
        int idArticulo, int idListaPrecio, CancellationToken ct = default)
    {
        await BuscarArticuloAsync(idArticulo, ct);
        await BuscarListaFijaAsync(idListaPrecio, ct);

        return await db.Precios
            .Where(p => p.IdArticulo == idArticulo && p.IdListaPrecio == idListaPrecio)
            .OrderByDescending(p => p.VigenteDesde)
            .Select(p => new HistorialDePrecio(p.Id, p.Monto, p.VigenteDesde, p.VigenteHasta))
            .ToListAsync(ct);
    }

    /// <summary>Resuelve <paramref name="lista"/>: <c>fija</c> ⇒ consulta directa por fecha;
    /// <c>derivada</c> ⇒ resuelve la base (guarda de profundidad 1, orchestrator decision 2 —
    /// la escritura la bloquea <c>ServicioDeListasPrecio</c> en la Slice 4; acá es defensa en
    /// profundidad en LECTURA, por si una fila inconsistente llega a existir) y aplica
    /// <see cref="ResolvedorDePrecios.ResolverPrecioDerivado"/>.</summary>
    private async Task<PrecioVigente> ResolverPrecioAsync(
        int idArticulo, ListaPrecio lista, DateTimeOffset fecha, CancellationToken ct)
    {
        if (lista.Modo == ModoLista.Fija)
        {
            var montoFijo = await ObtenerPrecioFijaAsync(idArticulo, lista.Id, fecha, ct);
            return new PrecioVigente(idArticulo, lista.Id, montoFijo, fecha);
        }

        var idListaBase = lista.IdListaBase
            ?? throw new InvalidOperationException(
                $"La lista {lista.Id} es derivada sin id_lista_base — invariante de ServicioDeListasPrecio (Slice 4) violado.");

        var listaBase = await db.ListasPrecio.FirstOrDefaultAsync(l => l.Id == idListaBase, ct)
            ?? throw new ErrorDominio("referencia_invalida", $"No existe la lista base {idListaBase}.", 400);

        if (listaBase.Modo != ModoLista.Fija)
        {
            throw new ErrorDominio(
                "lista_base_invalida",
                "La lista base de una lista derivada no puede ser a su vez derivada.",
                400);
        }

        var montoBase = await ObtenerPrecioFijaAsync(idArticulo, listaBase.Id, fecha, ct);

        // (judgment-day, item 4) explícito en lugar de `lista.Porcentaje!.Value`: una lista
        // derivada sin porcentaje configurado es un invariante violado (ServicioDeListasPrecio,
        // Slice 4, lo exige al escribir) — mismo código de dominio que un precio derivado
        // negativo (ResolvedorDePrecios.ResolverPrecioDerivado), nunca un NRE crudo.
        var porcentaje = lista.Porcentaje
            ?? throw new ErrorDominio(
                "precio_derivado_invalido",
                $"La lista derivada {lista.Id} no tiene porcentaje configurado.",
                422);

        var monto = montoBase is { } b
            ? ResolvedorDePrecios.ResolverPrecioDerivado(b, porcentaje)
            : (decimal?)null;

        return new PrecioVigente(idArticulo, lista.Id, monto, fecha);
    }

    private async Task<decimal?> ObtenerPrecioFijaAsync(
        int idArticulo, int idListaPrecio, DateTimeOffset fecha, CancellationToken ct) =>
        await db.Precios
            .Where(p =>
                p.IdArticulo == idArticulo && p.IdListaPrecio == idListaPrecio &&
                p.VigenteDesde <= fecha && (p.VigenteHasta == null || p.VigenteHasta > fecha))
            .OrderByDescending(p => p.VigenteDesde)
            .Select(p => (decimal?)p.Monto)
            .FirstOrDefaultAsync(ct);

    /// <summary>Solo comprueba que el artículo existe y es visible: sin rastreo, para no dejar en el
    /// <c>ChangeTracker</c> una foto previa al lock de una fila cuya pertenencia a la familia este
    /// servicio puede escribir con SQL crudo (<see cref="SacarDeLaFamiliaAsync"/>).</summary>
    private async Task<Articulo> BuscarArticuloAsync(int id, CancellationToken ct) =>
        await db.Articulos.AsNoTracking().FirstOrDefaultAsync(a => a.Id == id, ct)
            // El filtro de EF (+ RLS por debajo) ya deja invisible la fila de otro tenant — esto
            // solo cubre "no existe en absoluto" (ADR-8: mismo 404 en los dos casos).
            ?? throw ErrorDominio.NoEncontrado($"No existe el artículo {id}.");

    private async Task<ListaPrecio> BuscarListaAsync(int id, CancellationToken ct) =>
        await db.ListasPrecio.FirstOrDefaultAsync(l => l.Id == id, ct)
            ?? throw new ErrorDominio("referencia_invalida", $"No existe la lista de precios {id}.", 400);

    /// <summary>Spec: "lista must be fija to store rows (derivada rejected with clear 400)" —
    /// pre-chequeo antes de cualquier escritura en <c>precios</c>.</summary>
    private async Task<ListaPrecio> BuscarListaFijaAsync(int id, CancellationToken ct)
    {
        var lista = await BuscarListaAsync(id, ct);

        if (lista.Modo != ModoLista.Fija)
        {
            throw new ErrorDominio(
                "lista_no_es_fija",
                "Solo se pueden registrar precios propios en listas de modo fija; una derivada se resuelve en lectura.",
                400);
        }

        return lista;
    }

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            // GestionDeCatalogo (capa de API) ya exige admin de tenant — un actor de plataforma
            // nunca llega hasta acá. Defensa en profundidad, no un camino alcanzable en
            // operación normal.
            ?? throw new InvalidOperationException(
                "ServicioDePrecios requiere un actor de tenant; GestionDeCatalogo es admin-only.");

    /// <summary>Columna <c>numeric(14,2)</c> (<c>PrecioConfiguration</c>) — mismo bound que
    /// <c>ServicioDeArticulos.ExigirCostoValido</c> (misma precisión de columna).</summary>
    internal static void ExigirPrecioValido(decimal precio)
    {
        if (precio < 0 || precio >= 1_000_000_000_000m)
        {
            throw new ErrorDominio("precio_invalido", "El campo precio debe estar entre 0 y 999999999999.99.", 400);
        }
    }

    private void ExigirVigenteDesdeFuturo(DateTimeOffset vigenteDesde)
    {
        if (vigenteDesde < reloj.Ahora - ToleranciaReloj)
        {
            throw new ErrorDominio(
                "vigente_desde_en_el_pasado",
                "vigente_desde no puede estar en el pasado (tolerancia de desfasaje de reloj de "
                    + $"{ToleranciaReloj.TotalSeconds:0} segundos).",
                400);
        }
    }

    /// <summary>Deriva la clave determinística de <c>pg_advisory_xact_lock(int, int)</c> para el
    /// par <c>(idArticulo, idListaPrecio)</c> de este tenant (judgment-day, item 2). Primer
    /// argumento: <c>idTenant</c> — no hace falta mezclarlo con nada más, cada tenant ocupa su
    /// propio subespacio de claves. Segundo argumento: combinación aritmética simple de
    /// <c>idArticulo</c>/<c>idListaPrecio</c> — DELIBERADAMENTE no <c>HashCode.Combine</c>, que
    /// incorpora una semilla aleatoria por proceso (dos instancias de la app, o la misma tras un
    /// reinicio, calcularían claves DISTINTAS para el MISMO par, y el lock dejaría de
    /// serializarlas entre sí — justo lo opuesto de lo que se busca). Una colisión de la clave 2
    /// entre dos pares DISTINTOS del mismo tenant (pares de listas distintas: dentro de una lista cada
    /// artículo tiene la suya) no compromete la corrección de una escritura sola: dos pares no
    /// relacionados se esperan entre sí sin necesidad, y el estado real siempre se lee de la fila
    /// (<see cref="BuscarFilaAbiertaAsync"/>) DESPUÉS de tomar el lock, nunca del hash en sí. Lo que
    /// una colisión SÍ puede hacer es cruzar el orden de dos escrituras que toman VARIOS pares (dos
    /// familias distintas, cada una en su lista): por eso los pares se toman en orden ascendente de esta
    /// clave (<see cref="OrdenDeLocksDePares"/>) y no de <c>id_articulo</c>. Pública para que las pruebas
    /// puedan sostener, o buscar en <c>pg_locks</c>, el mismo lock del par desde otra conexión.</summary>
    public static (int Clave1, int Clave2) ClaveDeLockDePar(int idTenant, int idArticulo, int idListaPrecio) =>
        (idTenant, unchecked((idArticulo * 397) ^ idListaPrecio));

    /// <summary>Los artículos en el orden en que se toman sus locks de par: ascendente por la CLAVE del
    /// lock (<see cref="ClaveDeLockDePar"/>), no por <c>id_articulo</c>. La identidad de un lock
    /// advisory es su clave, y la de dos pares de listas distintas puede coincidir: dos escrituras de
    /// familias distintas, cada una en su lista, pueden tener las mismas dos claves en orden cruzado
    /// respecto de <c>id_articulo</c>, y cada una esperaría la que la otra ya tiene. Dos escrituras de la
    /// misma familia no llegan a competir por los pares: se esperan antes, en el lock de membresía o en
    /// las filas de los miembros. Con todas las escrituras subiendo por clave, el orden de adquisición es
    /// el mismo para cualquier par de ellas. Todos los objetivos de una escritura comparten tenant y
    /// lista.</summary>
    public static IReadOnlyList<int> OrdenDeLocksDePares(int idTenant, int idListaPrecio, IEnumerable<int> idsArticulo) =>
        [.. idsArticulo.OrderBy(idArticulo => ClaveDeLockDePar(idTenant, idArticulo, idListaPrecio))];

    /// <summary>Las listas en el orden en que se toman los locks de par de UN artículo que escribe en varias:
    /// ascendente por la CLAVE del lock (<see cref="ClaveDeLockDePar"/>), la misma regla que
    /// <see cref="OrdenDeLocksDePares"/> aplica a varios artículos de UNA lista. Para un mismo artículo la
    /// clave no sigue el orden de <c>id_lista_precio</c> (es un XOR con el id de la lista), así que ordenar por
    /// id de lista tomaría los locks en un orden que otra escritura de pares cruzados no comparte.</summary>
    public static IReadOnlyList<int> OrdenDeLocksDeParesDeUnArticulo(
        int idTenant, int idArticulo, IEnumerable<int> idsListaPrecio) =>
        [.. idsListaPrecio.OrderBy(idListaPrecio => ClaveDeLockDePar(idTenant, idArticulo, idListaPrecio))];

    /// <summary>Los pares (artículo, lista) en el orden en que se toman sus locks cuando una escritura toma VARIOS de
    /// ambos: ascendente por la CLAVE del lock (<see cref="ClaveDeLockDePar"/>), la misma regla que
    /// <see cref="OrdenDeLocksDePares"/> aplica a varios artículos de UNA lista y
    /// <see cref="OrdenDeLocksDeParesDeUnArticulo"/> a varias listas de UN artículo —las dos son casos particulares de
    /// ésta—. Ordenar por artículo y después por lista, o por lista y después por artículo, tomaría los locks en un
    /// orden que otra escritura de pares cruzados no comparte, y las dos podrían esperarse en ciclo.</summary>
    public static IReadOnlyList<(int IdArticulo, int IdListaPrecio)> OrdenDeLocksDeParesDeVariosArticulosYListas(
        int idTenant, IEnumerable<(int IdArticulo, int IdListaPrecio)> pares) =>
        [.. pares.OrderBy(par => ClaveDeLockDePar(idTenant, par.IdArticulo, par.IdListaPrecio))];

    /// <summary><c>pg_advisory_xact_lock</c> con alcance de TRANSACCIÓN (se libera solo al
    /// COMMIT/ROLLBACK) tomado ANTES de leer nada de precios (judgment-day, item 2) — a diferencia del
    /// viejo <c>SELECT ... FOR UPDATE</c> sobre la fila mutable (que no existía para lockear
    /// cuando el par no tenía ninguna fila abierta todavía), esto serializa CUALQUIER escritura
    /// concurrente sobre el mismo par, exista o no una fila abierta: el segundo llamador espera
    /// acá hasta que el primero comitee o revierta, y recién ahí lee el estado ACTUAL — la
    /// semántica de "esperar y actuar sobre el estado actual" que el doc-comment de
    /// <see cref="AbrirNuevoPrecioAsync"/> promete. Va después del lock de membresía y de resolver
    /// los objetivos, y se toma una vez por objetivo en el orden de <see cref="OrdenDeLocksDePares"/>.</summary>
    private async Task TomarLockDelParAsync(int idTenant, int idArticulo, int idListaPrecio, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var (clave1, clave2) = ClaveDeLockDePar(idTenant, idArticulo, idListaPrecio);

        await using var comando = conexion.CreateCommand();
        comando.Transaction = db.Database.CurrentTransaction?.GetDbTransaction();
        comando.CommandText = "SELECT pg_advisory_xact_lock($1, $2)";

        ParametrosDeComando.Agregar(comando, clave1);
        ParametrosDeComando.Agregar(comando, clave2);

        await comando.ExecuteNonQueryAsync(ct);
    }

    /// <summary>"Solo este": el artículo sale de la familia, con el "ahora" de la operación (FASE 2,
    /// después de resolverlo). <c>UPDATE</c> crudo por clave sobre la fila que
    /// <see cref="MembresiaDeFamilias.BloquearFilaDelArticuloAsync"/> ya dejó bloqueada, viva y en esa
    /// familia.</summary>
    private async Task SacarDeLaFamiliaAsync(int idArticulo, int idTenant, DateTimeOffset ahora, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);

        await using var comando = conexion.CreateCommand();
        comando.Transaction = db.Database.CurrentTransaction?.GetDbTransaction();

        // Sin id_familia ni deleted_at: la fila ya quedó bloqueada y verificada en la fase de filas.
        comando.CommandText =
            "UPDATE articulos SET id_familia = NULL, updated_at = $1 WHERE id_articulo = $2 AND id_tenant = $3";

        ParametrosDeComando.Agregar(comando, ahora);
        ParametrosDeComando.Agregar(comando, idArticulo);
        ParametrosDeComando.Agregar(comando, idTenant);

        await comando.ExecuteNonQueryAsync(ct);
    }

    /// <summary>SELECT plano (sin <c>FOR UPDATE</c>) vía ADO.NET crudo sobre la
    /// conexión/transacción activa del <see cref="IWaysDbContext"/> inyectado — mismo criterio
    /// de "nunca <c>FromSqlRaw&lt;T&gt;()</c>" que <c>AsignadorDeCodigoInternoArticulo</c>/
    /// <c>AsignadorDeNumeroCliente</c>. Seguro sin lock de fila propio porque
    /// <see cref="TomarLockDelParAsync"/> ya se tomó ANTES en la misma transacción — ningún otro
    /// escritor puede estar tocando este par en simultáneo. <c>id_tenant</c> se filtra
    /// explícitamente (defensa en profundidad) aunque RLS ya lo garantiza — mismo criterio
    /// dual-capa que el resto del código de escritura.</summary>
    private async Task<FilaVigente?> BuscarFilaAbiertaAsync(
        int idArticulo, int idListaPrecio, int idTenant, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);

        await using var comando = conexion.CreateCommand();
        comando.Transaction = db.Database.CurrentTransaction?.GetDbTransaction();
        comando.CommandText =
            // Task 2.2 (design call site 1) — la columna `precio` (mapeo de `Precio.Monto`,
            // PrecioConfiguration.cs:56 — NO se llama "monto" en la base) sumada a la
            // proyección: una columna más en un SELECT que YA corre bajo el advisory lock, cero
            // round trips nuevos — es el before-image de `precio.cambio`
            // (PayloadDeAuditoria.CambioDePrecio, cuya clave jsonb SÍ es "monto").
            "SELECT id_precio, vigente_desde, precio FROM precios " +
            "WHERE id_articulo = $1 AND id_lista_precio = $2 AND id_tenant = $3 " +
            "AND vigente_hasta IS NULL AND deleted_at IS NULL";

        ParametrosDeComando.Agregar(comando, idArticulo);
        ParametrosDeComando.Agregar(comando, idListaPrecio);
        ParametrosDeComando.Agregar(comando, idTenant);

        await using var lector = await comando.ExecuteReaderAsync(ct);

        if (!await lector.ReadAsync(ct))
        {
            return null;
        }

        return new FilaVigente(lector.GetInt32(0), lector.GetFieldValue<DateTimeOffset>(1), lector.GetDecimal(2));
    }

    /// <summary>(judgment-day, item 1; ronda 2, item 1) Localiza el PREDECESOR de una fila
    /// pendiente que está por reemplazarse — la fila cuyo <c>vigente_hasta</c> coincide EXACTO
    /// con <paramref name="limiteOriginal"/> (el <c>vigente_desde</c> original de la pendiente,
    /// antes del reemplazo). Devuelve <c>null</c> si no hay predecesor (la pendiente reemplazada
    /// era el primer precio del par) — nada que validar ni re-cerrar.
    ///
    /// Solo BUSCA: <see cref="PlanificarPrecioDeUnArticuloAsync"/> valida el límite nuevo contra
    /// <see cref="FilaVigente.VigenteDesde"/> en la fase 1, ANTES de que ninguna fila se cierre
    /// (ronda 2, item 1) — separar la búsqueda del cierre (<see cref="CerrarFilasDelPlanAsync"/>) es
    /// lo que permite ese orden: sin esto, el cierre del predecesor ocurría a ciegas, sin chance de
    /// rechazar un límite inválido antes de escribir.
    ///
    /// <paramref name="idFilaPendienteCerrada"/> se EXCLUYE explícitamente de la búsqueda —
    /// cuando el reemplazo cierra la pendiente en su ventana muerta (<c>vigente_hasta ==
    /// vigente_desde == limiteOriginal</c>, ver <see cref="CerrarFilasDelPlanAsync"/>), esa MISMA fila también matchea
    /// <c>vigente_hasta = limiteOriginal</c>. Sin esta exclusión, la pendiente recién cerrada
    /// aparecería como su propio predecesor — el bug encontrado corriendo el caso "primer precio
    /// del par es directamente un programado, sin predecesor real".
    ///
    /// (judgment-day ronda 3, item 1) DOS defensas más, necesarias porque un reemplazo con la
    /// MISMA fecha ("corregir el importe manteniendo la fecha", ver
    /// <see cref="PlanificarPrecioDeUnArticuloAsync"/>) deja una fila
    /// MUERTA (<c>vigente_desde == vigente_hasta</c>) que comparte el mismo límite que el
    /// predecesor REAL cuando ese reemplazo mismo-fecha, a su vez, se vuelve a reemplazar con una
    /// fecha nueva: <c>vigente_hasta = limiteOriginal</c> por sí solo es AMBIGUO entre la fila
    /// muerta y el predecesor real, y Postgres no garantiza cuál de las dos filas devuelve. Si
    /// devuelve la muerta, el cierre subsiguiente la REABRE (le pisa el <c>vigente_hasta</c>),
    /// resucitando un precio que el usuario ya había reemplazado — invisible en los tests que no
    /// prueban el camino "reemplazo mismo-fecha seguido de un reemplazo con fecha distinta".
    /// <c>vigente_desde &lt;&gt; vigente_hasta</c> excluye toda fila muerta (nunca es el
    /// predecesor real, que siempre tiene una ventana con contenido); <c>ORDER BY vigente_desde
    /// ASC LIMIT 1</c> hace el resultado determinístico incluso si llegara a haber más de una
    /// fila con contenido compartiendo el límite — el predecesor real siempre es el de menor
    /// <c>vigente_desde</c>.</summary>
    private async Task<FilaVigente?> BuscarPredecesorAsync(
        int idArticulo, int idListaPrecio, int idTenant, int idFilaPendienteCerrada, DateTimeOffset limiteOriginal,
        CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);

        await using var comando = conexion.CreateCommand();
        comando.Transaction = db.Database.CurrentTransaction?.GetDbTransaction();
        comando.CommandText =
            "SELECT id_precio, vigente_desde, precio FROM precios " +
            "WHERE id_articulo = $1 AND id_lista_precio = $2 AND id_tenant = $3 " +
            "AND vigente_hasta = $4 AND id_precio != $5 AND deleted_at IS NULL " +
            "AND vigente_desde <> vigente_hasta " +
            "ORDER BY vigente_desde ASC LIMIT 1";

        ParametrosDeComando.Agregar(comando, idArticulo);
        ParametrosDeComando.Agregar(comando, idListaPrecio);
        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, limiteOriginal);
        ParametrosDeComando.Agregar(comando, idFilaPendienteCerrada);

        await using var lector = await comando.ExecuteReaderAsync(ct);

        if (!await lector.ReadAsync(ct))
        {
            return null;
        }

        // El importe del predecesor solo lo usa la auditoría de la cancelación de un programado.
        return new FilaVigente(lector.GetInt32(0), lector.GetFieldValue<DateTimeOffset>(1), lector.GetDecimal(2));
    }

    private async Task CerrarFilaAsync(int idPrecio, DateTimeOffset vigenteHasta, DateTimeOffset ahora, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);

        await using var comando = conexion.CreateCommand();
        comando.Transaction = db.Database.CurrentTransaction?.GetDbTransaction();
        comando.CommandText = "UPDATE precios SET vigente_hasta = $1, updated_at = $2 WHERE id_precio = $3";

        ParametrosDeComando.Agregar(comando, vigenteHasta);
        ParametrosDeComando.Agregar(comando, ahora);
        ParametrosDeComando.Agregar(comando, idPrecio);

        await comando.ExecuteNonQueryAsync(ct);
    }

    /// <summary>El predecesor de un programado cancelado vuelve a ser la fila abierta del par. Corre después de cerrar el
    /// programado, así que el par nunca tiene dos filas abiertas (<c>ux_precios_vigente</c>).</summary>
    private async Task ReabrirFilaAsync(int idPrecio, DateTimeOffset ahora, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);

        await using var comando = conexion.CreateCommand();
        comando.Transaction = db.Database.CurrentTransaction?.GetDbTransaction();
        comando.CommandText = "UPDATE precios SET vigente_hasta = NULL, updated_at = $1 WHERE id_precio = $2";

        ParametrosDeComando.Agregar(comando, ahora);
        ParametrosDeComando.Agregar(comando, idPrecio);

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

    /// <summary><c>Monto</c> es el before-image de <c>precio.cambio</c> (task 2.2): el de la fila abierta
    /// (<see cref="BuscarFilaAbiertaAsync"/>) y, en la cancelación de un programado, el del predecesor
    /// (<see cref="BuscarPredecesorAsync"/>).</summary>
    internal readonly record struct FilaVigente(int Id, DateTimeOffset VigenteDesde, decimal Monto);

    /// <summary>Lo que resolvió la lectura de pertenencia bajo el lock de membresía: los artículos que
    /// hay que escribir, ascendentes por <c>id_articulo</c>, y —solo en "solo este"— la familia de la
    /// que sale el artículo pedido.</summary>
    private readonly record struct ObjetivosDeLaEscritura(IReadOnlyList<int> Ids, int? IdFamiliaDeLaQueSale);

    /// <summary>Un precio del guardado de un artículo en una lista fija: <see cref="VigenteDesde"/> <c>null</c> rige
    /// desde el "ahora" del guardado y una fecha futura lo programa.</summary>
    internal sealed record EscrituraDePrecioDeLista(
        int IdListaPrecio, decimal Precio, DateTimeOffset? VigenteDesde, bool ConfirmarReemplazo);

    /// <summary>Lo que la fase 1 del guardado planificó: por cada escritura y por cada lista a cancelar, el plan de cada
    /// objetivo (en la cancelación, solo los que tienen un programado).</summary>
    internal sealed record PlanDePreciosDelGuardado(
        IReadOnlyList<(EscrituraDePrecioDeLista Escritura, IReadOnlyList<PlanDeUnArticulo> Planes)> Escrituras,
        IReadOnlyList<(int IdListaPrecio, IReadOnlyList<PlanDeUnArticulo> Planes)> Cancelaciones);

    /// <summary>Lo que la fase 1 leyó y validó de UN objetivo y la fase 2 necesita para escribirlo: la
    /// fila abierta (<c>null</c> si el par todavía no tiene precio), si era pendiente y, entonces, su
    /// predecesor.</summary>
    internal readonly record struct PlanDeUnArticulo(
        int IdArticulo, FilaVigente? FilaAbierta, bool EsPendiente, FilaVigente? Predecesor);
}
