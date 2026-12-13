using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Composicion;
using Ways.Application.CatalogoOnline;
using Ways.Domain.Articulos;
using Ways.Domain.Common;
using static Ways.Application.Precios.ServicioDePrecios;

namespace Ways.Application.Articulos;

/// <summary>
/// El guardado completo del artículo: datos generales, disponibilidad, códigos de barra, códigos de proveedor y precios
/// en UNA transacción, sin reintento (<c>ef-retry-safe-writes</c>, forma (b)). Cada regla es la de su escritor de siempre
/// —el alta y la edición de este servicio, <see cref="ServicioDeCatalogoWeb.AplicarDisponibilidad"/>,
/// <see cref="Precios.ServicioDePrecios"/> (el único escritor de <c>precios</c>) y las altas, cambios y bajas de códigos—:
/// acá solo se ordenan. Un rechazo en cualquier punto revierte todo y suelta del contexto lo que la operación rastreó.
///
/// <para>Orden de los locks, el global de las familias: el lock compartido de nombres de artículos, el de membresía
/// (exclusivo si el alta entra a una familia o la edición es "solo este"),las filas de <c>articulos</c> ascendentes con su única lectura, los catálogos del
/// artículo y los proveedores de los códigos (<c>FOR KEY SHARE</c>, ascendentes por id), las filas vivas de
/// <c>codigos_proveedor</c> del artículo (<c>FOR UPDATE</c>) y al final los pares de precios por clave ascendente. "Ahora"
/// se lee una sola vez, después de todos. En el alta el artículo todavía no existe: sus pares se bloquean después de
/// insertarlo, y nadie más puede estar esperándolos.</para>
/// </summary>
public partial class ServicioDeArticulos
{
    /// <summary>
    /// Alta completa (<see cref="GuardadoDeAltaDeArticulo"/>). Devuelve el detalle del artículo creado, el mismo que
    /// <see cref="ObtenerAsync"/>.
    /// </summary>
    public async Task<ArticuloListado> GuardarAltaAsync(GuardadoDeAltaDeArticulo pedido, CancellationToken ct = default)
    {
        var datos = pedido.Datos ?? throw DatosRequeridos();

        if (datos.CodigoProveedor is not null)
        {
            throw new ErrorDominio(
                "codigo_proveedor_en_datos",
                "En el guardado completo los códigos de proveedor van en codigosProveedor, no en datos.codigoProveedor.",
                400);
        }

        if (datos.CodigoBarra is not null || datos.PrecioGeneral is not null)
        {
            throw new ErrorDominio(
                "codigo_barra_o_precio_en_datos",
                "En el guardado completo los códigos de barras y los precios van en codigosBarra y precios, no en datos.",
                400);
        }

        var precios = pedido.Precios ?? [];

        if (datos.IdFamilia is not null && precios.Count > 0)
        {
            throw new ErrorDominio(
                "precios_de_la_familia",
                "Un artículo que entra a una familia hereda sus precios: el alta no puede traer precios propios.",
                400);
        }

        var alta = await PrepararAltaAsync(datos, ct);
        var planDeBarra = DiferenciaDeCodigos.DeBarra([], NormalizarCodigosBarra(pedido.CodigosBarra ?? []));
        var codigosProveedor = NormalizarCodigosProveedor(pedido.CodigosProveedor ?? []);
        var planDeProveedor = DiferenciaDeCodigos.DeProveedor([], codigosProveedor);
        var escrituras = EscriturasDe(precios);
        await servicioDePrecios.ValidarPreciosDelGuardadoAsync(escrituras, [], ct);

        var idTenant = ExigirTenantDeLaSesion();
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        var idArticulo = await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);
            var yaRastreadas = RastreoDeEntidades.Instantanea(db);

            try
            {
                var decision = await BloquearYValidarAltaAsync(alta, idTenant, ct);
                await BloquearProveedoresDeLosCodigosAsync(codigosProveedor, ct);
                var codigoInterno = await AsignarCodigoInternoAsync(alta, idTenant, ct);

                var ahora = reloj.Ahora;

                var articulo = await InsertarAltaAsync(
                    alta, decision, codigoInterno, idTenant, ahora,
                    completar: nuevo => ServicioDeCatalogoWeb.AplicarDisponibilidad(
                        nuevo, pedido.DisponibleVenta, DisponibleOnlineDelAlta(nuevo, pedido.DisponibleOnline), ahora),
                    ct);

                if (escrituras.Count > 0)
                {
                    await servicioDePrecios.TomarLocksDeParesAsync(
                        idTenant, [articulo.Id], [.. escrituras.Select(e => e.IdListaPrecio)], ct);
                    var planDePrecios = await servicioDePrecios.PlanificarPreciosDelGuardadoAsync(
                        [articulo.Id], escrituras, [], idTenant, ahora, ct);
                    await servicioDePrecios.EscribirPreciosDelGuardadoAsync(planDePrecios, idTenant, ahora, ct);
                    await db.SaveChangesAsync(ct);
                }

                await EscribirCodigosAsync(articulo.Id, planDeBarra, [], planDeProveedor, [], ahora, ct);
                await db.SaveChangesAsync(ct);
                await transaccion.CommitAsync(ct);

                return articulo.Id;
            }
            catch
            {
                RastreoDeEntidades.SoltarLoAgregadoDesde(db, yaRastreadas);
                throw;
            }
        });

        return await ObtenerAsync(idArticulo, ct);
    }

    /// <summary>
    /// Edición completa (<see cref="GuardadoDeEdicionDeArticulo"/>). El 404 (inexistente, dado de baja o de otro tenant)
    /// es lo primero, antes de validar el pedido. Devuelve el detalle del artículo, el mismo que
    /// <see cref="ObtenerAsync"/>. Un control de lote encendido se reconcilia después del commit, como en
    /// <see cref="ActualizarAsync"/>.
    /// </summary>
    public async Task<ArticuloListado> GuardarEdicionAsync(
        int id, GuardadoDeEdicionDeArticulo pedido, CancellationToken ct = default)
    {
        if (!await db.Articulos.AnyAsync(a => a.Id == id, ct))
        {
            throw ErrorDominio.NoEncontrado($"No existe el artículo {id}.");
        }

        var datos = pedido.Datos ?? throw DatosRequeridos();
        var edicion = await PrepararEdicionAsync(id, datos, ct);

        var codigosBarra = pedido.CodigosBarra is null ? null : NormalizarCodigosBarra(pedido.CodigosBarra);
        var codigosProveedor = pedido.CodigosProveedor is null ? null : NormalizarCodigosProveedor(pedido.CodigosProveedor);

        // Los repetidos de las listas se rechazan antes de abrir la transacción: no dependen de los códigos vivos.
        DiferenciaDeCodigos.DeBarra([], codigosBarra ?? []);
        DiferenciaDeCodigos.DeProveedor([], codigosProveedor ?? []);

        var escrituras = EscriturasDe(pedido.Precios ?? []);
        var listasACancelar = pedido.CancelarProgramados ?? [];
        await servicioDePrecios.ValidarPreciosDelGuardadoAsync(escrituras, listasACancelar, ct);
        var escribePrecios = escrituras.Count > 0 || listasACancelar.Count > 0;

        var idTenant = ExigirTenantDeLaSesion();
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        var resultadoDeLaEdicion = await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);
            var yaRastreadas = RastreoDeEntidades.Instantanea(db);

            try
            {
                var decision = await BloquearYValidarEdicionAsync(edicion, idTenant, escribePrecios, ct);
                await BloquearProveedoresDeLosCodigosAsync(codigosProveedor ?? [], ct);

                if (codigosProveedor is not null)
                {
                    await BloquearCodigosProveedorVivosAsync(id, ct);
                }

                var idsObjetivo = decision.Resolucion == ResolucionDeAlcanceDeFamilia.TodaLaFamilia
                    ? decision.Bloqueados.Miembros.Select(m => m.Id).ToList()
                    : [id];

                if (escribePrecios)
                {
                    await servicioDePrecios.TomarLocksDeParesAsync(
                        idTenant, idsObjetivo, [.. escrituras.Select(e => e.IdListaPrecio), .. listasACancelar], ct);
                }

                var ahora = reloj.Ahora;

                var planDePrecios = escribePrecios
                    ? await servicioDePrecios.PlanificarPreciosDelGuardadoAsync(
                        idsObjetivo, escrituras, listasACancelar, idTenant, ahora, ct)
                    : null;

                var barraVivos = codigosBarra is null
                    ? []
                    : await db.CodigosBarra.Where(c => c.IdArticulo == id).OrderBy(c => c.Id).ToListAsync(ct);
                var proveedorVivos = codigosProveedor is null
                    ? []
                    : await db.CodigosProveedor.Where(c => c.IdArticulo == id).OrderBy(c => c.Id).ToListAsync(ct);

                var planDeBarra = codigosBarra is null
                    ? null
                    : DiferenciaDeCodigos.DeBarra(
                        [.. barraVivos.Select(c => new DiferenciaDeCodigos.CodigoBarraVivo(c.Id, c.Codigo))], codigosBarra);
                var planDeProveedor = codigosProveedor is null
                    ? null
                    : DiferenciaDeCodigos.DeProveedor(
                        [.. proveedorVivos.Select(c => new DiferenciaDeCodigos.CodigoDeProveedorVivo(c.Id, c.IdProveedor, c.Codigo))],
                        codigosProveedor);

                var activados = await AplicarEdicionAsync(edicion, decision, idTenant, ahora, ct);
                ServicioDeCatalogoWeb.AplicarDisponibilidad(
                    decision.Bloqueados.Editado, pedido.DisponibleVenta, pedido.DisponibleOnline, ahora);

                if (planDePrecios is not null)
                {
                    await servicioDePrecios.EscribirPreciosDelGuardadoAsync(planDePrecios, idTenant, ahora, ct);
                }

                await db.SaveChangesAsync(ct);

                await EscribirCodigosAsync(id, planDeBarra, barraVivos, planDeProveedor, proveedorVivos, ahora, ct);
                await db.SaveChangesAsync(ct);
                var recalculados = await RecalculadorDeCostoDeCompuestos.RecalcularCompuestosAsync(
                    db, idTenant, activados.Escritos, ahora, ct);
                activados.Escritos.AddRange(recalculados);
                await RefrescarSiSeRecalculoAsync(decision.Bloqueados.Editado, recalculados, ct);
                await transaccion.CommitAsync(ct);

                return activados;
            }
            catch
            {
                RastreoDeEntidades.SoltarLoAgregadoDesde(db, yaRastreadas);
                throw;
            }
        });

        await ReconciliarYPropagarAsync(
            resultadoDeLaEdicion.ActivadosControlDeLote, resultadoDeLaEdicion.Escritos, idTenant, resultadoDeLaEdicion.Momento, ct);

        return await ObtenerAsync(id, ct);
    }

    /// <summary>El <c>disponible_online</c> con que nace el artículo: un artículo por importe nunca se ofrece en la tienda
    /// online, así que pedirlo encendido es <c>400 articulo_por_importe_no_publicable</c> y sin pedido nace apagado, no con
    /// el <c>true</c> con que nace todo artículo.</summary>
    private static bool? DisponibleOnlineDelAlta(Articulo nuevo, bool? pedido)
    {
        if (nuevo.UnidadVenta != UnidadVenta.Importe)
        {
            return pedido;
        }

        if (pedido == true)
        {
            throw new ErrorDominio(
                "articulo_por_importe_no_publicable",
                $"El artículo {nuevo.CodigoInterno} se vende por importe: no se puede ofrecer en la tienda online.",
                400);
        }

        return false;
    }

    private static ErrorDominio DatosRequeridos() =>
        new("datos_requeridos", "El campo datos es obligatorio.", 400);

    private static List<string> NormalizarCodigosBarra(IReadOnlyList<string> codigos) =>
        [.. codigos.Select(NormalizarCodigoBarra)];

    private static List<DiferenciaDeCodigos.CodigoDeProveedor> NormalizarCodigosProveedor(
        IReadOnlyList<CodigoProveedorDelGuardado> codigos) =>
        [
            .. codigos.Select(c =>
            {
                ExigirIdRequerido(c.IdProveedor, "id_proveedor");
                return new DiferenciaDeCodigos.CodigoDeProveedor(
                    c.IdProveedor, ReglaDeCodigoProveedor.NormalizarRequerido(c.Codigo, "codigo"));
            })
        ];

    private static List<EscrituraDePrecioDeLista> EscriturasDe(IReadOnlyList<PrecioDelGuardado> precios) =>
        [.. precios.Select(p => new EscrituraDePrecioDeLista(p.IdListaPrecio, p.Precio, p.VigenteDesde, p.ConfirmarReemplazo))];

    /// <summary>Los proveedores de los códigos pedidos, bloqueados vivos y ascendentes por id: 404 si alguno no existe, es
    /// de otro tenant o está dado de baja, igual que al asociar un código suelto.</summary>
    private async Task BloquearProveedoresDeLosCodigosAsync(
        IReadOnlyList<DiferenciaDeCodigos.CodigoDeProveedor> codigos, CancellationToken ct)
    {
        foreach (var idProveedor in codigos.Select(c => c.IdProveedor).Distinct().Order())
        {
            await BloquearProveedorDelCodigoAsync(idProveedor, ct);
        }
    }

    /// <summary>Las filas vivas de <c>codigos_proveedor</c> del artículo, <c>FOR UPDATE</c> y ascendentes, antes de leerlas:
    /// el cambio y la baja sueltos de un código toman ese mismo lock.</summary>
    private async Task BloquearCodigosProveedorVivosAsync(int idArticulo, CancellationToken ct)
    {
        var conexion = await ObtenerConexionAbiertaAsync(ct);

        await using var comando = conexion.CreateCommand();
        comando.Transaction = db.Database.CurrentTransaction?.GetDbTransaction();
        comando.CommandText =
            "SELECT id_codigo_proveedor FROM codigos_proveedor " +
            "WHERE id_articulo = $1 AND deleted_at IS NULL ORDER BY id_codigo_proveedor FOR UPDATE";
        ParametrosDeComando.Agregar(comando, idArticulo);

        await comando.ExecuteNonQueryAsync(ct);
    }

    /// <summary>Aplica los planes de códigos sobre las filas vivas ya leídas (un plan <c>null</c> no toca esos códigos):
    /// primero las bajas, guardadas para liberar los índices únicos parciales, después los cambios de código y al final
    /// las altas. No confirma.</summary>
    private async Task EscribirCodigosAsync(
        int idArticulo, DiferenciaDeCodigos.PlanDeCodigosBarra? planDeBarra, IReadOnlyList<CodigoBarra> barraVivos,
        DiferenciaDeCodigos.PlanDeCodigosProveedor? planDeProveedor, IReadOnlyList<CodigoProveedor> proveedorVivos,
        DateTimeOffset ahora, CancellationToken ct)
    {
        foreach (var vivo in barraVivos.Where(c => planDeBarra?.IdsADarDeBaja.Contains(c.Id) == true))
        {
            DarDeBaja(vivo, ahora);
        }

        foreach (var vivo in proveedorVivos.Where(c => planDeProveedor?.IdsADarDeBaja.Contains(c.Id) == true))
        {
            DarDeBaja(vivo, ahora);
        }

        await db.SaveChangesAsync(ct);

        foreach (var cambio in planDeProveedor?.Cambiar ?? [])
        {
            await CambiarCodigoProveedorAsync(proveedorVivos.Single(c => c.Id == cambio.Id), cambio.Codigo, ahora, ct);
        }

        await db.SaveChangesAsync(ct);

        foreach (var codigo in planDeBarra?.Agregar ?? [])
        {
            await AgregarCodigoBarraEnElContextoAsync(idArticulo, codigo, ahora, ct);
        }

        foreach (var codigo in planDeProveedor?.Agregar ?? [])
        {
            await AgregarCodigoProveedorEnLaTransaccionAsync(idArticulo, codigo.IdProveedor, codigo.Codigo, ahora, ct);
        }
    }
}
