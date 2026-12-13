using System.Data;
using System.Data.Common;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Ways.Application.Abstracciones;
using Ways.Application.Auditoria;
using Ways.Application.Caja;
using Ways.Application.Combos;
using Ways.Application.Composicion;
using Ways.Application.CuentaCorriente;
using Ways.Application.Exportacion;
using Ways.Application.Familias;
using Ways.Application.Fiscal;
using Ways.Application.Ofertas;
using Ways.Application.Organizacion;
using Ways.Application.Stock;
using Ways.Domain.Articulos;
using Ways.Domain.Auditoria;
using Ways.Domain.Catalogos;
using Ways.Domain.Clientes;
using Ways.Domain.Combos;
using Ways.Domain.Common;
using Ways.Domain.CuentaCorriente;
using Ways.Domain.Fiscal;
using Ways.Domain.MercadoPago;
using Ways.Domain.Organizacion;
using Ways.Domain.Stock;
using Ways.Domain.Ventas;

namespace Ways.Application.Ventas;

/// <summary>
/// Checkout del POS — la transacción más crítica del proyecto (design: Technical Approach,
/// "decide, then commit"). <see cref="EmitirAsync"/> tiene dos mitades bien separadas:
///
/// <list type="number">
/// <item>TODO lo que decide algo (precios, ofertas, parámetros, validación de pagos) corre
/// ANTES de abrir la transacción, como lecturas + reglas puras, y arma un
/// <see cref="PlanDeVenta"/> inmutable. Si esta mitad corriera DENTRO de la lambda reintentable
/// de <c>CreateExecutionStrategy</c>, un reintento podría recalcular un total DISTINTO del que
/// la mezcla de pagos ya validó.</item>
/// <item>La numeración se reserva y comitea en su PROPIA transacción, ANTES de la que escribe el
/// resto (corrección de esta slice: el número queda consumido aunque lo de abajo falle, ver el
/// comentario de <see cref="EmitirAsync"/>). Esa segunda transacción recibe el plan ya congelado
/// más el número ya comprometido, y solo escribe, en el orden pineado por design (comprobante →
/// items → pagos → stock ascendente por <c>id_articulo</c> → cuenta corriente). Cada fila mutable
/// se escribe con un único statement atómico que toma su propio row lock y devuelve el
/// post-estado (<c>UPDATE ... RETURNING</c>/<c>INSERT ... ON CONFLICT DO UPDATE ... RETURNING</c>)
/// — design decisión 1: sin advisory locks, el lock de fila del propio upsert alcanza.</item>
/// </list>
///
/// Dedicado (design decisión 10), no una extensión de ningún ABM: autorización, transacción y
/// forma de las consultas son todas propias de esta operación.
/// </summary>
public class ServicioDeVentas(
    IWaysDbContext db, IRelojDelSistema reloj, IContextoDeUsuario contexto, ServicioDeOfertas servicioDeOfertas,
    ServicioDeTurnos servicioDeTurnos, ServicioDeLotes servicioDeLotes, ServicioDeAuditoria servicioDeAuditoria,
    ServicioDeFacturacionDeVentas? facturacion = null)
{
    public async Task<ComprobanteEmitido> EmitirAsync(SolicitudDeVenta solicitud, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();

        // design decisión 11 (forward obligation de Slice 3): id_empleado SIEMPRE sale del
        // actor autenticado — SolicitudDeVenta no tiene ningún campo de empleado que pueda
        // pisar esto.
        var idEmpleado = contexto.UsuarioId;

        // stage-pos-reserva-de-numeracion (DB CHANGE GATE aprobado): solo un dispositivo puede
        // traer un número pre-asignado (lo reservó offline vía ServicioDeReservasDeNumeracion) —
        // un actor web nunca tiene un bloque que reservar, así que el campo es apócrifo en su
        // boca. Chequeo temprano, antes de resolver precio/oferta/turno: el servidor sigue siendo
        // la única autoridad de numeración en el camino web, sin excepción.
        if (solicitud.NumeroPreasignado is not null && contexto.IdDispositivo is null)
        {
            throw new ErrorDominio(
                "numero_preasignado_no_admitido",
                "Solo un dispositivo puede indicar un número pre-asignado.",
                400);
        }

        if (solicitud.LimiteDeCreditoNoValidado && solicitud.NumeroPreasignado is null)
        {
            throw new ErrorDominio(
                "limite_no_validado_no_admitido",
                "Solo una venta offline con número pre-asignado puede registrarse sin validar el límite de crédito.",
                400);
        }

        // El excedente a cuenta emite un recibo con número del servidor en la misma transacción: una venta offline ya se
        // cobró con su propia numeración y no tiene dónde reservarlo.
        if (solicitud.ExcedenteComoPagoACuenta && solicitud.NumeroPreasignado is not null)
        {
            throw new ErrorDominio(
                "pago_a_cuenta_sin_conexion",
                "La diferencia solo puede quedar como pago a cuenta en una venta con conexión.",
                400);
        }

        // stage-17-presupuestos-y-remitos, Slice 3 (design: Transactions — ":59"): con
        // idPresupuestoOrigen, lineas tiene que llegar vacío/ausente (400 lineas_no_admitidas,
        // dto-contract-honesty regla 1) — el valor REAL (los items del presupuesto) se resuelve
        // más abajo, en la rama del snapshot (p6), reasignando esta misma variable.
        // dto-contract-honesty: el importe que cobró la caja solo tiene destino en una venta con envío y número pre-asignado.
        ReglaDeEnvio.ExigirImporteDelDispositivo(
            solicitud.ImporteEnvio, solicitud.ConEnvio, solicitud.NumeroPreasignado is not null);

        var lineas = solicitud.IdPresupuestoOrigen is null
            ? ExigirLineasValidas(solicitud.Lineas, solicitud.NumeroPreasignado)
            : ExigirSinLineas(solicitud.Lineas);
        var pagos = solicitud.Pagos ?? [];

        // stage-pos-venta-offline-backend (decisión del dueño: "la venta offline carga sus
        // precios" — inversión deliberada de la decisión 3 original, ver el doc-comment de
        // LineaDeVenta): un precioUnitario de línea es apócrifo en la boca de cualquiera que no
        // sea un dispositivo con NumeroPreasignado — mismo criterio y mismo lugar que el guard de
        // NumeroPreasignado de arriba, antes de cualquier trabajo de precio/oferta. Un
        // descuentoUnitario sin precioUnitario no tiene destino (dto-contract-honesty): se
        // rechaza en vez de tragárselo en silencio.
        ExigirPreciosOfflineValidos(lineas, solicitud.NumeroPreasignado);

        // Pineado UNA sola vez acá — nunca se vuelve a leer dentro de la lambda reintentable
        // (design: The Sale Transaction, "momento := reloj.Ahora (pinned; never re-read on
        // retry)").
        var momento = reloj.Ahora;

        var tipo = await ResolverTipoComprobanteAsync(solicitud.CodigoTipoComprobante, ct);

        // Los combos del dispositivo solo existen en una venta (signo positivo): una devolución nunca detecta ni
        // lleva combos, y unidades consumidas con el signo de una venta no encajan con una cantidad negativa.
        if (tipo.Signo <= 0 && lineas.Any(TraeComboOffline))
        {
            throw new ErrorDominio(
                "combo_offline_no_admitido",
                "Los datos de combo de una línea solo se admiten en una venta, no en una nota de crédito.",
                400);
        }

        // dto-contract-honesty: el pedido de facturar un ticket no tiene destino en una devolución; se rechaza en vez de
        // aceptarlo y perderlo.
        if (solicitud.ForzarFactura && tipo.Signo <= 0)
        {
            throw new ErrorDominio(
                "forzar_factura_no_admitido",
                "Solo una venta puede marcarse para facturar; una nota de crédito no.",
                400);
        }

        if (solicitud.ExcedenteComoPagoACuenta && tipo.Signo <= 0)
        {
            throw new ErrorDominio(
                "pago_a_cuenta_no_admitido",
                "Solo una venta puede dejar a cuenta lo que se cobró de más; una nota de crédito no cobra.",
                400);
        }

        // dto-contract-honesty: el envío es una línea de la venta; una devolución y la conversión de un presupuesto
        // (sus líneas están congeladas) no tienen dónde llevarla, así que el pedido se rechaza en vez de perderse.
        if (solicitud.ConEnvio && (tipo.Signo <= 0 || solicitud.IdPresupuestoOrigen is not null))
        {
            throw new ErrorDominio(
                "envio_no_admitido",
                "Solo una venta común puede llevar envío; una nota de crédito o la conversión de un presupuesto no.",
                400);
        }

        // Una devolución se juzga contra el ticket de origen, que cambia con cada nota de crédito emitida: solo se emite con
        // conexión. Una nota con número pre-asignado ya se cobró en la caja y no hay forma de contar lo que devolvió.
        if (tipo.Signo < 0 && solicitud.NumeroPreasignado is not null)
        {
            throw new ErrorDominio(
                "devolucion_sin_conexion", "Una devolución solo se emite con conexión; no admite número pre-asignado.", 400);
        }

        if (tipo.Signo < 0)
        {
            ExigirLineasDeDevolucionSinAjuste(lineas);
        }

        var puntoVenta = await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);

        // design decisión 11 (Slice 5): turno SIEMPRE resuelto server-side, inmediatamente
        // después del punto de venta — un punto de venta apócrifo ya dio el 404 de ADR-8 arriba,
        // así que esto es lo primero que puede rechazar con 409 turno_no_abierto, ANTES de
        // cualquier consulta de precio/oferta (spec: Selling with no open turno fails before any
        // pricing work).
        var turno = await servicioDeTurnos.ResolverTurnoAbiertoAsync(puntoVenta.Id, ct);

        // stage-17-presupuestos-y-remitos, Slice 3 (design: Transactions — "RAMA DEL SNAPSHOT",
        // decisión 2): corre SOLO con idPresupuestoOrigen. p1-p6 del design, en orden. Reemplaza,
        // para esta venta, el precio "mostrado por el carrito" por una decisión de servidor
        // ANTERIOR (la del presupuesto), nunca por lo que el request diga — la autoridad de
        // precio sigue siendo el servidor (fact 1 de design: Technical Approach).
        Presupuesto? presupuestoOrigen = null;
        DateOnly? hoyEnZonaDelPuntoVenta = null;
        IReadOnlyList<ItemPresupuesto>? itemsPresupuestoOrigen = null;

        // judgment-day slice-3 ronda 2 (juez A, MAJOR): resolución de cliente CONDICIONAL — con
        // idPresupuestoOrigen presente, el cliente correcto lo resuelve la rama del snapshot
        // (p4/p6, desde presupuesto.IdCliente, comparando contra solicitud.IdCliente SIN resolver
        // primero) inmediatamente abajo. Resolverlo acá también, incondicional, era (a) una query
        // EF desperdiciada en TODA conversión exitosa (el resultado se pisaba con la asignación de
        // la rama) y (b) devolvía 404 "no existe el cliente" para un idCliente inexistente en la
        // solicitud, en vez del 400 cliente_no_coincide que p4 exige (p4 compara ids crudos, nunca
        // resueltos). ValidarComprobanteAsociado (más abajo) queda DESPUÉS de esta resolución a
        // propósito — es el primer uso de cliente.Id aguas abajo (PlanDeVenta lo vuelve a leer
        // después), y necesita el valor ya definitivo de cualquiera de las dos ramas.
        Cliente cliente;

        if (solicitud.IdPresupuestoOrigen is { } idPresupuestoOrigen)
        {
            (presupuestoOrigen, itemsPresupuestoOrigen, hoyEnZonaDelPuntoVenta, cliente) =
                await ResolverConversionDesdePresupuestoAsync(
                    idPresupuestoOrigen, puntoVenta.Id, tipo.Signo, solicitud.IdCliente, momento, ct);

            // p6: lineas := items del presupuesto (IdLote null: FEFO se resuelve abajo, sin
            // cambios) — reemplaza el resultado vacío de ExigirSinLineas de arriba.
            lineas = itemsPresupuestoOrigen
                .Select(i => new LineaDeVenta(i.IdArticulo, i.Cantidad, CodigoBarra: null))
                .ToList();
        }
        else
        {
            cliente = await ResolverClienteAsync(solicitud.IdCliente, ct);
        }

        // Mismo criterio que el pago a cuenta de ServicioDeCuentaCorriente: todo cliente salvo el Consumidor Final tiene
        // cuenta corriente.
        if (solicitud.ExcedenteComoPagoACuenta && cliente.EsConsumidorFinal)
        {
            throw new ErrorDominio(
                "pago_a_cuenta_sin_cuenta_corriente",
                "El Consumidor Final no tiene cuenta corriente: lo que se cobró de más no puede quedar a cuenta.",
                400);
        }

        var reenvioDeVentaYaEmitida = solicitud.NumeroPreasignado is { } numeroDelReenvio
            && await db.ComprobantesVenta.AnyAsync(
                c => c.IdPuntoVenta == puntoVenta.Id && c.IdTipoComprobante == tipo.Id && c.Numero == numeroDelReenvio, ct);

        // Una venta con número pre-asignado ya se cobró en la caja, que validó el cliente y su domicilio contra su
        // instantánea (decisión del dueño 2026-10-21, como la cuenta corriente offline): si el domicilio se borró después,
        // la venta se registra igual, sin dirección de entrega, en vez de quedar rechazada para siempre. La confianza cubre toda
        // la regla, también la de Consumidor Final.
        if (solicitud.ConEnvio && solicitud.NumeroPreasignado is null)
        {
            ReglaDeEnvio.ExigirClienteConDomicilio(cliente.EsConsumidorFinal, cliente.Domicilio);
        }

        var asociado = solicitud.IdComprobanteAsociado is { } idAsociado
            ? await db.ComprobantesVenta.FirstOrDefaultAsync(c => c.Id == idAsociado, ct)
            : null;

        var codigoTipoDelAsociado = asociado is null
            ? null
            : await db.TiposComprobante.Where(t => t.Id == asociado.IdTipoComprobante).Select(t => t.Codigo).FirstOrDefaultAsync(ct);

        ReglaDeComprobantes.ValidarComprobanteAsociado(
            tipo.Signo, solicitud.IdComprobanteAsociado, asociado, codigoTipoDelAsociado, puntoVenta.Id, cliente.Id);

        // Devolución: lo que se devuelve y por cuánto lo decide el ticket de origen (qué vendió, a qué importe y qué ya devolvieron las
        // otras notas de crédito), nunca la lista de hoy. Se resuelve ANTES que los artículos y los precios: un artículo que el ticket
        // no vendió se rechaza acá con 409, y la lista de precios no interviene. El plan lleva lo leído para re-juzgarlo bajo el lock del
        // ticket, dentro de la transacción (ExigirDevolucionVigenteBajoLockAsync).
        var devolucion = asociado is not null
            ? await ResolverDevolucionDelTicketAsync(asociado.Id, lineas, ct)
            : null;

        // 7 consultas (ServicioDeOfertas.ResolverAsync, design: Technical Approach) — la
        // autoridad de precio ÚNICA, nunca lo que mostró el carrito (design decisión 3). Con
        // idPresupuestoOrigen, la resolución YA está congelada en items_presupuesto — este
        // llamado se salta entero (decisión 2: "resolucion ←→ sintetizada desde items_presupuesto").
        var lineasDeResolucion = lineas
            .Select(l => new LineaDeResolucion(l.IdArticulo, puntoVenta.IdEmpresa, cliente.IdListaPrecio, l.Cantidad, l.Importe))
            .ToList();
        // La devolución reembolsa el importe de la línea por importe tal cual: el precio de la venta original ya lleva
        // el porcentaje de la lista derivada y aplicarlo otra vez reembolsaría menos de lo cobrado. La venta offline tampoco
        // re-deriva con la lista de hoy lo que el dispositivo ya cobró: solo aplica la lista (para auditar la discrepancia)
        // cuando la línea por importe trae el precio que cobró la caja.
        var aplicarListaAlImporte = tipo.Signo > 0
            && (solicitud.NumeroPreasignado is null
                || lineas.Any(l => l.Importe is not null && l.PrecioUnitario is not null));
        // Una devolución no consulta precios ni ofertas: cada unidad se acredita por lo que cobró el ticket de origen.
        var resolucion = presupuestoOrigen is not null
            ? null
            : devolucion is not null
                ? lineas.Select(l => new ResultadoDeResolucion(l.IdArticulo, cliente.IdListaPrecio, null, null, 0m, [])).ToList()
                : aplicarListaAlImporte
                    ? await servicioDeOfertas.ResolverDocumentoAsync(lineasDeResolucion, momento, ct)
                    : await servicioDeOfertas.ResolverDocumentoConImporteCobradoAsync(lineasDeResolucion, momento, ct);

        // 2 consultas: snapshot de articulos + alicuotas (design: The Sale Transaction). Sin
        // segunda validación de existencia de articulo — ResolverAsync ya la hizo (400
        // referencia_invalida) antes de llegar acá; si un id no aparece en el diccionario es un
        // bug de esta clase, no un caso de negocio alcanzable.
        var idsArticulo = lineas.Select(l => l.IdArticulo).Distinct().ToList();
        var articuloPorId = await db.Articulos
            .Where(a => idsArticulo.Contains(a.Id))
            .ToDictionaryAsync(a => a.Id, ct);

        // Quedan fuera la venta que un dispositivo ya cobró offline (con número pre-asignado), la
        // que sale de un presupuesto ya emitido y la devolución (signo negativo): las tres registran
        // cantidades que se aceptaron antes de esta regla.
        if (solicitud.NumeroPreasignado is null && presupuestoOrigen is null && tipo.Signo > 0)
        {
            ExigirCantidadesAdmitidasPorUnidadDeVenta(lineas, articuloPorId);
        }

        // Un artículo de uso interno no se vende ni al convertir un presupuesto viejo (su precio queda congelado, pero
        // la regla de venta es del artículo, no del precio). Quedan fuera lo ya cobrado offline y la devolución de lo
        // que se vendió, que no se reescriben.
        if (solicitud.NumeroPreasignado is null && tipo.Signo > 0)
        {
            ReglaDeArticuloVendible.Exigir(articuloPorId.Values);
        }

        // La conversión de un presupuesto trae sus líneas congeladas, sin importe: no se le exige uno de nuevo.
        if (presupuestoOrigen is null)
        {
            ExigirImporteEnLosArticulosPorImporte(lineas, articuloPorId);
        }

        var idsAlicuota = articuloPorId.Values.Select(a => a.IdAlicuotaIva).Distinct().ToList();
        var porcentajePorAlicuota = await db.AlicuotasIva
            .Where(a => idsAlicuota.Contains(a.Id))
            .ToDictionaryAsync(a => a.Id, a => a.Porcentaje, ct);

        // stage-17-presupuestos-y-remitos, Slice 3 (design decisión 3, fact 2): con
        // idPresupuestoOrigen, MaterializarItems NO puede reusarse — lee IdAlicuotaIva/
        // porcentaje_iva de HOY, ambos parte de la promesa congelada. MaterializarItemsDesdePresupuesto
        // es un materializador PRIVADO SEPARADO, MaterializarItems (:1007 y siguientes) queda
        // literalmente intacto — el de la venta común corre CalculadorDeTotales.Calcular y el del
        // presupuesto suma los importes ya guardados (TotalesGuardados).
        // Combos (D1-D8 del feature combos): se detectan en toda venta de signo positivo que el servidor precia o
        // audita. Quedan fuera la conversión de un presupuesto (precios congelados) y la devolución (signo
        // negativo). En la venta online la detección se APLICA; en la venta offline con NumeroPreasignado se graba
        // lo que el dispositivo calculó y la detección del servidor solo sirve para comparar (auditoría de
        // discrepancias). Todo lo que se decide acá viaja en el plan: la lambda reintentable no vuelve a detectar.
        var combosDetectados = presupuestoOrigen is null && tipo.Signo > 0
            ? await DetectarCombosAsync(puntoVenta.IdEmpresa, lineas, resolucion!, articuloPorId, ct)
            : SinCombos;

        // Un id de combo que trae el dispositivo y que el tenant nunca tuvo no se puede grabar (la FK lo rechazaría
        // y la venta, que ya ocurrió, quedaría varada): se conservan los importes, id_combo queda en null y se
        // audita. Un combo dado de baja después de que el dispositivo lo sincronizó SÍ existe (baja lógica): la
        // venta conserva su id.
        var combosOfflineExistentes = await ResolverCombosOfflineExistentesAsync(lineas, ct);

        // Los tramos de la devolución por línea: de qué item del ticket sale cada unidad y cuánto se acredita por ella.
        var tramosDeDevolucion = devolucion?.TramosPorLinea ?? SinTramosDeDevolucion;

        // 1 consulta batcheada (stage-12, design decisión 2): tolerancia_pago + lotes_habilitado + importe_envio,
        // + margen_minimo_costo_porcentaje (piso de costo), resueltas directo (sin el pre-chequeo de pertenencia de
        // ServicioDeParametros.ResolverAsync — puntoVenta ya se resolvió arriba, así que
        // idEmpresa ya es de confianza). `lotesHabilitado` alimenta el plan FEFO de slice 7,
        // inmediatamente abajo; `importeEnvio` solo importa con ConEnvio, pero va en la misma consulta
        // para que una venta sin envío no pague nada extra. `vuelto_maximo` YA NO se resuelve acá (decisión del dueño
        // 2026-09-16): dejó de ser consumido por ValidadorDePagos para
        // ventas en efectivo, y no tiene sentido seguir pagando la fila extra sin usarla — sigue
        // siendo autoritativo para ValidadorDePagoACuenta (pago a cuenta corriente), resuelto ahí
        // por separado (ServicioDeCuentaCorriente).
        var (toleranciaPago, lotesHabilitado, importeEnvio, margenMinimoCosto) =
            await ResolverParametrosDeVentaAsync(puntoVenta.IdEmpresa, puntoVenta.Id, puntoVenta.IdSucursal, ct);

        // El envío es una línea más de la venta: con importe_envio en cero no hay línea (la validación del cliente y la
        // dirección de entrega igual aplican). La alícuota se busca solo cuando hay línea que armar.
        // En una venta con número pre-asignado manda el importe que cobró la caja; sin él (un dispositivo anterior) o en
        // una venta online, el del parámetro.
        var importeDeLaLinea = solicitud.ImporteEnvio ?? importeEnvio;
        var lineaDeEnvio = solicitud.ConEnvio && importeDeLaLinea > 0m
            ? await ResolverLineaDeEnvioAsync(importeDeLaLinea, ct)
            : (LineaDeEnvio?)null;

        var (items, totales, lineaDeItem) = presupuestoOrigen is null
            ? MaterializarItems(
                tipo.Signo, lineas, resolucion!, articuloPorId, porcentajePorAlicuota, cliente.IdListaPrecio,
                combosDetectados, combosOfflineExistentes, tramosDeDevolucion, solicitud.NumeroPreasignado is not null,
                lineaDeEnvio, margenMinimoCosto)
            : ConLineaDeOrigenIdentidad(MaterializarItemsDesdePresupuesto(itemsPresupuestoOrigen!, articuloPorId));

        // Aserción de fidelidad de totales (design decisión 4, mutation target 30, CONFLICT #4 —
        // presupuesto_inconsistente): la suma de los importes guardados de los items del snapshot
        // congelado tiene que coincidir EXACTO con el header ya guardado del
        // presupuesto — un raw UPDATE que desincroniza presupuestos.total de sus items nunca
        // produce una venta silenciosamente distinta, produce este 409.
        if (presupuestoOrigen is not null
            && (totales.Subtotal != presupuestoOrigen.Subtotal
                || totales.DescuentoTotal != presupuestoOrigen.DescuentoTotal
                || totales.Total != presupuestoOrigen.Total))
        {
            throw new ErrorDominio(
                "presupuesto_inconsistente",
                "El presupuesto está inconsistente con sus items; no se puede convertir.", 409);
        }

        // stage-12 slice 7 (design: "Write site 1", decide phase) — decidir si hay línea
        // lote-efectiva es GRATIS: articuloPorId ya está cargado arriba (MaterializarItems),
        // lotesHabilitado ya resolvió en la query batcheada de arriba. Cero queries de sondeo.
        var lineasConLote = items
            .Select((item, indice) => (Item: item, Indice: indice))
            .Where(x => x.Item.EsProducto
                && ReglaDeLotes.ControlEfectivo(articuloPorId[x.Item.IdArticulo!.Value].ControlaLote, lotesHabilitado))
            .ToList();

        // dto-contract-honesty (WARNING 4 del judgment-day de esta slice): un idLote en una línea
        // SIN lote efectivo no tiene destino — antes se ignoraba en silencio. Un cliente que lo
        // manda ahí está en un error real (artículo no controla lote, o el módulo está apagado),
        // así que se rechaza con el mismo código que un idLote inválido, en vez de tragárselo.
        var indicesConLoteEfectivo = lineasConLote.Select(x => lineaDeItem[x.Indice]).ToHashSet();
        for (var indice = 0; indice < lineas.Count; indice++)
        {
            if (!indicesConLoteEfectivo.Contains(indice) && lineas[indice].IdLote is not null)
            {
                throw new ErrorDominio(
                    "lote_invalido",
                    $"El artículo {lineas[indice].IdArticulo} no tiene lote efectivo; no admite idLote.",
                    400);
            }
        }

        // Un idLote explícito en una devolución tiene que ser uno de los que el ticket de origen vendió de ese artículo: las unidades
        // vuelven a un lote de donde salieron, nunca a uno que el ticket no tocó.
        if (devolucion is not null)
        {
            foreach (var linea in lineas.Where(l => l.IdLote is not null))
            {
                if (!devolucion.Vendidos.Any(v => v.IdArticulo == linea.IdArticulo && v.IdLote == linea.IdLote))
                {
                    throw new ErrorDominio(
                        "lote_invalido",
                        $"El lote {linea.IdLote} no es uno de los que vendió el ticket original del artículo {linea.IdArticulo}.",
                        400);
                }
            }
        }

        if (lineasConLote.Count > 0)   // ← la ÚNICA query nueva del camino caliente: 16 → 17 (spec
                                       // lotes-y-vencimientos: "Module on with a lot-controlled
                                       // articulo nets zero round-trip change")
        {
            var idsArticuloConLote = lineasConLote.Select(x => x.Item.IdArticulo!.Value).Distinct().ToList();
            var idsLotePedidos = lineasConLote
                .Select(x => lineas[lineaDeItem[x.Indice]].IdLote ?? (tipo.Signo < 0 ? x.Item.IdLote : null))
                .Where(idLote => idLote is not null)
                .Select(idLote => idLote!.Value)
                .Distinct()
                .ToList();

            var saldos = await servicioDeLotes.LeerSaldosAsync(puntoVenta.Id, idsArticuloConLote, idsLotePedidos, ct);
            var saldosPorArticulo = saldos.ToLookup(s => s.IdArticulo);

            // Honestidad documental: "hoy" acá es UTC naive (interino por diseño, mismo criterio
            // que ServicioDeCompras.EjecutarConfirmarAsync / ServicioDeLotes.ListarAsync/CrearAsync
            // — slice 3), no la zona_horaria del PV. LoteVencido es un warning de decisión 12,
            // nunca un bloqueo.
            var hoy = DateOnly.FromDateTime(momento.UtcDateTime);
            var itemsResueltos = items.ToList();

            foreach (var (item, indice) in lineasConLote)
            {
                // Solo una línea de producto llega acá: la de concepto libre (envío) no tiene lote efectivo.
                var idArticulo = item.IdArticulo!.Value;
                var saldosDelArticulo = saldosPorArticulo[idArticulo].ToList();
                // Una devolución no usa FEFO: "el más viejo primero" no significa nada para mercadería que VUELVE. Las unidades
                // vuelven al lote del que salieron (el del item del ticket de origen que cubre ese tramo) o, si el cliente manda un
                // idLote (validado arriba contra los que vendió el ticket), a ese. Si el ticket vendió la unidad sin lote, vuelve al
                // lote sin identificar.
                var idLoteDelCliente = lineas[lineaDeItem[indice]].IdLote;

                // Cada tramo vuelve al lote de SU item original: un idLote del cliente que no es el de este tramo no se reparte
                // sobre todos los tramos de la línea.
                if (devolucion is not null && idLoteDelCliente is not null && idLoteDelCliente != item.IdLote)
                {
                    throw new ErrorDominio(
                        "lote_invalido",
                        $"El lote {idLoteDelCliente} no es el del item del ticket original que cubre estas unidades del artículo {idArticulo}.",
                        400);
                }

                var idLotePedido = idLoteDelCliente ?? (tipo.Signo < 0 ? item.IdLote : null);

                // El lote de donde salió la unidad pudo darse de baja después de la venta (el filtro de EF ya no lo ve): la
                // devolución no queda bloqueada para siempre, vuelve al lote sin identificar. Solo vale para el lote que sale
                // del ticket: uno que manda el cliente y no existe sigue siendo 400 lote_invalido.
                var loteDeOrigenDadoDeBaja = idLoteDelCliente is null
                    && idLotePedido is { } deOrigen
                    && !saldosDelArticulo.Any(s => s.IdLote == deOrigen);

                SaldoDeLote loteResuelto;
                if (idLotePedido is { } idLote && !loteDeOrigenDadoDeBaja)
                {
                    // Un idLote provisto se valida contra `saldos` (existe, es del artículo, no
                    // borrado — el filtro global de EF sobre Lotes ya excluye soft-deleted, así
                    // que un id borrado simplemente no aparece acá) o se rechaza (spec
                    // lotes-y-vencimientos: "An invalid supplied idLote is rejected").
                    var posicion = saldosDelArticulo.FindIndex(s => s.IdLote == idLote);
                    if (posicion < 0)
                    {
                        throw new ErrorDominio(
                            "lote_invalido",
                            $"El lote {idLote} no existe, no pertenece al artículo {item.IdArticulo} o fue eliminado.",
                            400);
                    }

                    loteResuelto = saldosDelArticulo[posicion];
                }
                else if (tipo.Signo > 0 && ReglaDeLotes.ElegirFefo(saldosDelArticulo, hoy) is { } elegido)
                {
                    loteResuelto = elegido;
                }
                else
                {
                    // Ningún lote con saldo positivo (design decisión 7), o una devolución de una unidad que el ticket
                    // vendió sin lote o de un lote dado de baja — get-or-create perezoso del lote sin identificar, statement crudo, invisible al
                    // contador de presupuesto (misma familia que EscritorDeStock).
                    var conexionParaLotes = await ObtenerConexionAbiertaAsync(ct);
                    var idSinIdentificar = await ServicioDeLotes.ResolverSinIdentificarAsync(
                        conexionParaLotes, transaccion: null, idTenant, idArticulo, momento, ct);

                    loteResuelto = new SaldoDeLote(
                        idArticulo, idSinIdentificar, ReglaDeLotes.CodigoSinIdentificar,
                        EsSinIdentificar: true, FechaVencimiento: null, Cantidad: 0m);
                }

                itemsResueltos[indice] = item with
                {
                    IdLote = loteResuelto.IdLote,
                    CodigoLote = loteResuelto.Codigo,
                    LoteVencido = ReglaDeLotes.EstaVencido(loteResuelto.FechaVencimiento, hoy)
                };
            }

            items = itemsResueltos;
        }

        // 1 consulta: medios de pago pedidos.
        var idsMedioPago = pagos.Select(p => p.IdMedioPago).Distinct().ToList();
        var medioPorId = await db.MediosPago
            .Where(m => idsMedioPago.Contains(m.Id))
            .ToDictionaryAsync(m => m.Id, ct);

        var idsMedioFaltantes = idsMedioPago.Except(medioPorId.Keys).ToList();
        if (idsMedioFaltantes.Count > 0)
        {
            throw new ErrorDominio("referencia_invalida", $"No existe el medio de pago {idsMedioFaltantes[0]}.", 400);
        }

        // E3-T2: un medio con proveedor se cobra con una orden del proveedor. La forma del pago se juzga acá, sin tocar el cobro; el
        // cobro mismo se lee y se valida más abajo, bajo su lock, dentro de la transacción.
        foreach (var pago in pagos)
        {
            ReglaDeCobroEnVenta.ExigirFormaDelPago(
                medioPorId[pago.IdMedioPago].Proveedor, pago.IdCobroMercadoPago, pago.Referencia,
                traeNumeroPreasignado: solicitud.NumeroPreasignado is not null, esDevolucion: tipo.Signo <= 0,
                aprobacionManualSinVerificar: pago.AprobacionManualSinVerificar);
        }

        ReglaDeCobroEnVenta.ExigirUnSoloCobro(
            pagos.Where(p => p.IdCobroMercadoPago is not null).Select(p => p.IdCobroMercadoPago!.Value));

        // La referencia que exige un medio es la que tipea el cajero; el pago con cobro la toma del pago de Mercado Pago, así que el
        // validador no la reclama.
        var pagosAValidar = pagos
            .Select(p =>
            {
                var medio = medioPorId[p.IdMedioPago];
                return new PagoAValidar(
                    p.IdMedioPago, medio.Comportamiento, medio.AdmiteVuelto, medio.RequiereReferencia,
                    p.Importe, p.Vuelto, ReferenciaParaValidar(p), medio.Nombre);
            })
            .ToList();

        // El reenvío de una venta offline que ya se emitió no vuelve a juzgarse contra el límite: el
        // saldo actual ya incluye su propio consumo, y la regla 6 rechazaría a la misma venta que el
        // servidor ya aceptó. La guarda de idempotencia de abajo la devuelve tal cual, o la rechaza
        // si el contenido difiere; un comprobante nunca se borra, así que no hay inserción nueva
        // posible por este camino. Por lo mismo tampoco se le aplica la regla 9: una venta emitida antes de esa regla con un
        // excedente quedaría rechazada por su propio reenvío. La primera sincronización de una venta offline sí la cumple.
        try
        {
            ValidadorDePagos.Validar(
                totales.Total, pagosAValidar, toleranciaPago,
                cliente.EsConsumidorFinal, cliente.Saldo, cliente.LimiteCredito, cliente.CreditoIlimitado,
                exigirLimiteDeCredito: !solicitud.LimiteDeCreditoNoValidado && !reenvioDeVentaYaEmitida,
                exigirCobroSinExcedente: !reenvioDeVentaYaEmitida && !solicitud.ExcedenteComoPagoACuenta);
        }
        catch (ErrorDominio error) when (error.Codigo == "devolucion_reintegro_invalido")
        {
            // El cliente de una devolución no calcula el reparto por unidades acumuladas del ticket: el rechazo le dice cuánto
            // es el reintegro de lo que pidió, para que lo muestre y lo reenvíe.
            throw new ErrorDominioConDatos(
                error.Codigo, error.Message, error.EstadoHttp, new Dictionary<string, object?> { ["reintegro"] = -totales.Total });
        }

        // Con el excedente a cuenta, la venta conserva cobros por exactamente su total y lo que sobra pasa a un recibo del
        // cliente con los mismos medios: el cierre del turno cuenta los cobros del recibo como los de la venta, así que cada
        // peso queda en uno solo de los dos.
        IReadOnlyList<PagoDeCuenta> pagosACuenta = [];
        if (solicitud.ExcedenteComoPagoACuenta)
        {
            var excedente = RepartoDeExcedente.Repartir(
                totales.Total,
                pagos.Select(p => new PagoARepartir(
                        p.Importe, p.Vuelto, medioPorId[p.IdMedioPago].AdmiteVuelto,
                        Divisible: medioPorId[p.IdMedioPago].Comportamiento != ComportamientoMedioPago.CuentaCorriente
                            && medioPorId[p.IdMedioPago].Proveedor is null
                            && p.IdCobroMercadoPago is null
                            && !p.AprobacionManualSinVerificar))
                    .ToList());

            var pagosPedidos = pagos;
            pagosACuenta = excedente.PagosACuenta
                .Select(c => new PagoDeCuenta(
                    pagosPedidos[c.IndiceDelPago].IdMedioPago, c.Importe, pagosPedidos[c.IndiceDelPago].Referencia, Vuelto: 0m))
                .ToList();
            ValidadorDePagoACuenta.Validar(pagosACuenta
                .Select(p =>
                {
                    var medio = medioPorId[p.IdMedioPago];
                    return new PagoAValidar(
                        p.IdMedioPago, medio.Comportamiento, medio.AdmiteVuelto, medio.RequiereReferencia,
                        p.Importe, p.Vuelto, p.Referencia);
                })
                .ToList());

            var importesDeLaVenta = excedente.ImportesDeLaVenta;
            pagos = pagos
                .Select((p, indice) => p with { Importe = importesDeLaVenta[indice] })
                .Where(p => p.Importe > 0m)
                .ToList();

            ValidadorDePagos.Validar(
                totales.Total,
                pagos.Select(p =>
                    {
                        var medio = medioPorId[p.IdMedioPago];
                        return new PagoAValidar(
                            p.IdMedioPago, medio.Comportamiento, medio.AdmiteVuelto, medio.RequiereReferencia,
                            p.Importe, p.Vuelto, ReferenciaParaValidar(p), medio.Nombre);
                    })
                    .ToList(),
                toleranciaPago, cliente.EsConsumidorFinal, cliente.Saldo, cliente.LimiteCredito, cliente.CreditoIlimitado);
        }

        var pagosDelPlan = pagos
            .Select(p => new PagoDelPlan(
                p.IdMedioPago, medioPorId[p.IdMedioPago].Comportamiento, p.Importe, p.Referencia, p.Vuelto, p.IdCobroMercadoPago,
                p.AprobacionManualSinVerificar))
            .ToList();

        var plan = new PlanDeVenta(
            idTenant, idEmpleado, tipo.Id, tipo.Codigo, momento, puntoVenta.Id, turno.Id, cliente.Id,
            solicitud.IdComprobanteAsociado, items, totales.Subtotal, totales.DescuentoTotal,
            totales.DescuentoManualTotal, totales.RecargoManualTotal, totales.Total,
            pagosDelPlan, cliente.LimiteCredito, cliente.CreditoIlimitado,
            DireccionDeEntrega(solicitud, cliente), NormalizarOpcional(solicitud.Observaciones),
            presupuestoOrigen?.Id, hoyEnZonaDelPuntoVenta, solicitud.LimiteDeCreditoNoValidado, solicitud.ForzarFactura,
            Devolucion: devolucion, AjustePorPisoTotal: totales.AjustePorPisoTotal, LotesHabilitado: lotesHabilitado);

        // Corrección de esta slice al decisión 2 original (ver el doc-comment de
        // VentasAtomicidadYConcurrenciaTests): la numeración se reserva y COMITEA en su PROPIA
        // transacción, separada de la que escribe el resto de la venta — así "el número se
        // consume aunque falle el resto" (design: Failure Semantics) es literal, no una
        // aproximación que un ROLLBACK conjunto desmentía. Un commit ambiguo sobre ESTA
        // transacción es inofensivo: si en verdad comiteó, el contador ya avanzó; si el cliente
        // reintenta (execution strategy), reservar de nuevo solo vuelve a avanzarlo — nunca
        // duplica una fila (design decisión 2: "gaps are accepted", nunca duplicados).
        // stage-pos-reserva-de-numeracion (DB CHANGE GATE aprobado): con NumeroPreasignado el
        // contador YA avanzó al reservar el bloque (ServicioDeReservasDeNumeracion) — acá solo se
        // LEE pertenencia (ExigirNumeroPreasignadoPropioAsync — ver su doc-comment sobre qué
        // garantiza exactamente esa lectura y qué no), nunca se vuelve a asignar.
        // judgment-day (WARNING, ronda 1): la estrategia de numeración se construye ACÁ ADENTRO,
        // solo en el branch que la usa — antes se declaraba afuera, sin uso, también en el branch
        // de NumeroPreasignado, nomás para que EscriturasSinReintentoEstructuralesTests contara la
        // expresión sobre el cuerpo entero del método; el test se adaptó para auditar la forma
        // nueva en vez de forzar la vieja.
        var numero = solicitud.NumeroPreasignado is { } numeroPreasignado
            ? await ExigirNumeroPreasignadoPropioAsync(numeroPreasignado, plan.IdPuntoVenta, plan.CodigoTipoComprobante, ct)
            : await db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
                await AsignadorDeNumeroComprobante.AsignarComprometidoAsync(db, plan.IdTenant, plan.IdPuntoVenta, plan.CodigoTipoComprobante, ct));

        // El recibo del excedente reserva su número igual que la venta, en su propia transacción y antes de la que escribe.
        // Un reintento de la venta reusa este mismo número: venta y recibo comitean juntos, así que la guarda de idempotencia
        // de la venta también cubre al recibo.
        if (pagosACuenta.Count > 0)
        {
            var tipoRc = await ResolverTipoRcAsync(ct);
            var numeroRc = await db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
                await AsignadorDeNumeroComprobante.AsignarComprometidoAsync(db, plan.IdTenant, plan.IdPuntoVenta, tipoRc.Codigo, ct));
            plan = plan with
            {
                PagoACuenta = new PagoACuentaDelPlan(
                    tipoRc.Id, numeroRc, pagosACuenta.Sum(p => p.Importe), pagosACuenta, medioPorId,
                    $"Excedente de la venta {NumeroDeComprobante.Formatear(plan.IdPuntoVenta, numero)}")
            };
        }

        // ADR-16 (mismo trámite que ServicioDeAprovisionamiento/ServicioDeOfertas): la
        // transacción se abre ACÁ ADENTRO — EnableRetryOnFailure exige que la apertura viva
        // dentro de ExecuteAsync. El plan de arriba es el ÚNICO dato de negocio que cruza hacia
        // la lambda: cada entidad de EF se construye de cero en cada intento (retry contract).
        //
        // FORMA (a) del skill ef-retry-safe-writes — este paso SÍ reintenta, y son DOS piezas las
        // que lo vuelven seguro:
        //
        //  1) db.ChangeTracker.Clear() es la PRIMERA sentencia de la lambda. Sin él, las
        //     entidades Added del intento N (comprobante, ítems, pagos) sobreviven en el tracker
        //     y el intento N+1 agrega un SEGUNDO set: el SaveChangesAsync final insertaría los
        //     dos. Con el Clear, cada intento arranca con el tracker vacío y reconstruye todo.
        //     Descartarlo no pierde nada pendiente: lo que se cargó ANTES de la lambda (tipo,
        //     punto de venta, turno, cliente, artículos, medios de pago) se leyó solo para armar
        //     el PlanDeVenta —un record de primitivos— y NINGUNA de esas entidades se muta acá
        //     adentro; stock, saldo de cliente y cuenta corriente se escriben por ADO crudo, y el
        //     re-chequeo del turno bajo FOR SHARE también (ExigirTurnoAbiertoBajoLockAsync).
        //
        //  2) BuscarPorNumeroComprometidoAsync corre DESPUÉS del Clear y ANTES de reinsertar. El
        //     número ya está comprometido y comiteado en su propia transacción: es la clave de
        //     idempotencia de este paso. Ante un commit ambiguo (el servidor comiteó y el ACK se
        //     perdió al cortarse la conexión), el reintento re-entra con el MISMO número, la
        //     guarda encuentra el comprobante ya emitido y lo devuelve en vez de reinsertarlo
        //     contra ux_comprobantes_venta_numero.
        //
        // Por eso este sitio NO usa FabricaDeEstrategiaSinReintento, a diferencia de AnularAsync:
        // el reintento automático es el consumidor PRINCIPAL de esa clave de idempotencia para un
        // actor SIN NumeroPreasignado (web, o dispositivo online) — sin él, un commit ambiguo
        // saldría como 500 con el carrito intacto, el cajero volvería a apretar Cobrar, y ese
        // reenvío (una SolicitudDeVenta nueva) pasaría otra vez por la numeración: como esa
        // asignación siempre avanza, sortearía un número NUEVO y emitiría un SEGUNDO comprobante
        // completo, con su segundo descuento de stock, su segundo movimiento de caja y su segundo
        // movimiento de cuenta corriente.
        //
        // stage-pos-reserva-de-numeracion: un actor CON NumeroPreasignado reenvía el MISMO número
        // en cada resend manual (nunca se vuelve a sortear), así que BuscarPorNumeroComprometidoAsync
        // ya lo protege de un duplicado silencioso aunque este sitio no reintentara solo —la
        // ganancia del reintento automático para ESE actor es más chica: evita que un commit
        // ambiguo transitorio le devuelva un 500 espurio sobre una venta que en verdad sí quedó
        // emitida. La clave (punto de venta + tipo + número) es lo único que esa guarda compara —
        // judgment-day (CRITICAL, ronda 1): ExigirMismoContenido, más abajo, es lo que impide que
        // un reenvío MANUAL con un carrito DISTINTO bajo ese mismo número reciba en silencio el
        // comprobante de la primera venta.
        var estrategia = db.Database.CreateExecutionStrategy();

        return await estrategia.ExecuteAsync(async () =>
        {
            db.ChangeTracker.Clear();

            var existente = await BuscarPorNumeroComprometidoAsync(plan.IdPuntoVenta, plan.IdTipoComprobante, numero, ct);
            if (existente is null)
            {
                return await EjecutarTransaccionAsync(plan, numero, ct);
            }

            // judgment-day (CRITICAL, ronda 1): BuscarPorNumeroComprometidoAsync compara solo la
            // CLAVE (punto de venta + tipo + número), nunca el contenido — para el reintento
            // INTERNO de EnableRetryOnFailure eso alcanza, porque reenvía el MISMO plan (closure
            // de esta lambda), nunca uno distinto. Para NumeroPreasignado no alcanza: ahí el
            // número lo trae un reenvío MANUAL del dispositivo, dos requests HTTP independientes
            // sin ninguna garantía de que traigan el mismo carrito. Por eso el chequeo de
            // contenido corre SOLO en ese camino (es el único con dos llamadores reales
            // distintos) — el camino server-asignado nunca reutiliza un número entre requests,
            // así que no puede llegar acá con un plan distinto bajo el mismo número.
            if (solicitud.NumeroPreasignado is not null)
            {
                ExigirMismoContenido(
                    existente, plan, solicitud.ImporteEnvio, await LeerCobrosOriginalesReemplazadosAsync(existente.Id, ct),
                    await LaAprobacionManualLigoUnCobroAsync(existente, plan, ct));
            }

            return existente;
        });
    }

    /// <summary>Cuánto vale una devolución, por el mismo camino que la emisión (<see cref="ResolverDevolucionDelTicketAsync"/> y
    /// <see cref="DevolucionDeTicket"/>) y con los mismos rechazos (líneas, ticket de otro punto de venta, tope, factura fiscal). Solo lee y no
    /// toma locks: la emisión vuelve a juzgar todo bajo el lock del ticket. Un ticket o punto de venta inexistente o de otro tenant es 404.</summary>
    public async Task<PrevisualizacionDeDevolucion> PrevisualizarDevolucionAsync(
        SolicitudDePrevisualizacionDeDevolucion solicitud, CancellationToken ct = default)
    {
        var lineas = ExigirLineasValidas(solicitud.Lineas, numeroPreasignado: null);
        ExigirLineasDeDevolucionSinAjuste(lineas);

        var tipo = await ResolverTipoComprobanteAsync(ReglaDeComprobantes.CodigoDeNotaDeCreditoDeVenta, ct);
        var puntoVenta = await ResolverPuntoVentaAsync(solicitud.IdPuntoVenta, ct);

        var asociado = await db.ComprobantesVenta.AsNoTracking().FirstOrDefaultAsync(c => c.Id == solicitud.IdComprobanteAsociado, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el comprobante {solicitud.IdComprobanteAsociado}.");
        var codigoTipoDelAsociado = await db.TiposComprobante
            .Where(t => t.Id == asociado.IdTipoComprobante).Select(t => t.Codigo).FirstOrDefaultAsync(ct);

        ReglaDeComprobantes.ValidarComprobanteAsociado(
            tipo.Signo, asociado.Id, asociado, codigoTipoDelAsociado, puntoVenta.Id, asociado.IdCliente);

        var resultadoDeLaFactura = await db.ComprobantesVenta
            .Where(c => c.IdVentaOrigen == asociado.Id && c.IdComprobanteAsociado == null)
            .Select(c => c.ResultadoFiscal)
            .FirstOrDefaultAsync(ct);
        var decisionPendiente = asociado.FacturacionDecididaEn is null
            || await db.FacturacionesDeVenta.AnyAsync(
                f => f.IdComprobanteVenta == asociado.Id && f.IdFacturacionOrigen == null
                    && f.Estado == EstadoFacturacionDeVenta.Pendiente, ct);
        ReglaDeDevoluciones.ExigirDevolvible(asociado.Estado, [asociado.ResultadoFiscal, resultadoDeLaFactura], decisionPendiente);

        var devolucion = await ResolverDevolucionDelTicketAsync(asociado.Id, lineas, ct);
        var previsualizadas = lineas
            .Select((linea, indice) => new LineaPrevisualizadaDeDevolucion(
                linea.IdArticulo, linea.Cantidad, devolucion.Tramos[indice].Sum(t => t.Credito)))
            .ToList();

        return new PrevisualizacionDeDevolucion(previsualizadas, previsualizadas.Sum(l => l.Credito));
    }

    private static readonly IReadOnlyDictionary<int, ComboEnLinea> SinCombos = new Dictionary<int, ComboEnLinea>();

    private static readonly IReadOnlyDictionary<int, IReadOnlyList<TramoDeDevolucion>> SinTramosDeDevolucion =
        new Dictionary<int, IReadOnlyList<TramoDeDevolucion>>();

    /// <summary>Lo que decide una devolución contra su ticket de origen (<see cref="DevolucionDeTicket"/>): los items que vendió, lo que
    /// pidió cada línea y de qué item sale cada unidad con su crédito. Viaja en el plan para re-juzgarlo bajo el lock del ticket.</summary>
    private sealed record DevolucionDelTicket(
        int IdTicket,
        IReadOnlyList<ItemVendido> Vendidos,
        IReadOnlyList<LineaDevuelta> Lineas,
        IReadOnlyList<IReadOnlyList<TramoDeDevolucion>> Tramos)
    {
        /// <summary>Los tramos por índice de línea del pedido.</summary>
        public IReadOnlyDictionary<int, IReadOnlyList<TramoDeDevolucion>> TramosPorLinea =>
            Tramos.Select((tramos, indice) => (tramos, indice)).ToDictionary(x => x.indice, x => x.tramos);
    }

    /// <summary>Reparte las líneas de una nota de crédito entre los items del ticket de origen y las topa contra lo que ya devolvieron las
    /// otras notas emitidas (409 <c>devolucion_excede_lo_vendido</c>). Cuesta DOS consultas, solo en una nota de crédito. Es una
    /// lectura sin lock: la verdad la fija <see cref="ExigirDevolucionVigenteBajoLockAsync"/> dentro de la transacción.</summary>
    private async Task<DevolucionDelTicket> ResolverDevolucionDelTicketAsync(
        int idTicket, IReadOnlyList<LineaDeVenta> lineas, CancellationToken ct)
    {
        var vendidos = await LectorDeDevolucionesDelTicket.LeerVendidosAsync(db, idTicket, ct);
        ExigirImportesDeLaVentaAsociada(lineas, vendidos);

        var yaDevueltas = await LectorDeDevolucionesDelTicket.LeerYaDevueltasAsync(db, idTicket, ct);
        var devueltas = lineas.Select(l => new LineaDevuelta(l.IdArticulo, l.Cantidad, l.Importe)).ToList();

        return new DevolucionDelTicket(idTicket, vendidos, devueltas, DevolucionDeTicket.Repartir(vendidos, yaDevueltas, devueltas));
    }

    private static (IReadOnlyList<LineaDelPlan> Items, TotalesCalculados Totales, IReadOnlyList<int> LineaDeItem)
        ConLineaDeOrigenIdentidad((IReadOnlyList<LineaDelPlan> Items, TotalesCalculados Totales) materializado) =>
        (materializado.Items, materializado.Totales, [.. Enumerable.Range(0, materializado.Items.Count)]);

    /// <summary>Detecta los combos de una venta ya resuelta por ofertas, con el mismo camino que la vista previa del
    /// carrito (<see cref="CombosEnVenta.DetectarAsync"/>): UNA consulta, y ninguna si las líneas que entran a combos
    /// son todas de artículos por unidad y suman menos de dos unidades.</summary>
    private async Task<IReadOnlyDictionary<int, ComboEnLinea>> DetectarCombosAsync(
        int idEmpresa,
        IReadOnlyList<LineaDeVenta> lineas,
        IReadOnlyList<ResultadoDeResolucion> resolucion,
        IReadOnlyDictionary<int, Articulo> articuloPorId,
        CancellationToken ct)
    {
        var lineasParaCombos = lineas
            .Select((linea, i) =>
            {
                var articulo = articuloPorId[linea.IdArticulo];

                return new LineaDeVentaParaCombos(
                    linea.IdArticulo, articulo.IdFamilia, articulo.UnidadVenta, linea.Cantidad,
                    resolucion[i].PrecioOriginal, resolucion[i].DescuentoUnitario);
            })
            .ToList();

        var porcentajeDeLista = ServicioDeOfertas.PorcentajeDeListaDelDocumento(resolucion);

        return (await CombosEnVenta.DetectarAsync(db, idEmpresa, lineasParaCombos, porcentajeDeLista, ct)).Lineas;
    }

    private static IReadOnlyDictionary<string, object?>? ProyectarComboAuditado(ComboDeAuditoria? combo) =>
        combo is null
            ? null
            : new Dictionary<string, object?>
            {
                ["unidades"] = combo.Unidades,
                ["ahorro"] = combo.Ahorro,
                ["id_combo"] = combo.IdCombo,
                ["inexistente"] = combo.Inexistente
            };

    private static bool TraeComboOffline(LineaDeVenta linea) =>
        linea.UnidadesConsumidasPorCombo is not null || linea.AhorroDeCombo is not null || linea.IdCombo is not null;

    /// <summary>Los ids de combo que traen las líneas de una venta offline y que existen en el tenant (incluidos los
    /// dados de baja: la baja es lógica y la fila sigue ahí). Cuesta UNA consulta solo si alguna línea trae un
    /// <c>idCombo</c>; si no, devuelve el conjunto vacío sin tocar la base.</summary>
    private async Task<IReadOnlySet<int>> ResolverCombosOfflineExistentesAsync(
        IReadOnlyList<LineaDeVenta> lineas, CancellationToken ct)
    {
        var ids = lineas.Where(l => l.IdCombo is not null).Select(l => l.IdCombo!.Value).Distinct().ToList();
        if (ids.Count == 0)
        {
            return new HashSet<int>();
        }

        var existentes = await db.Combos
            .IgnoreQueryFilters(["BajaLogica"])
            .Where(c => ids.Contains(c.Id))
            .Select(c => c.Id)
            .ToListAsync(ct);

        return existentes.ToHashSet();
    }

    /// <summary>judgment-day (CRITICAL, ronda 2): guarda de IDENTIDAD del camino
    /// NumeroPreasignado — sin esto, un reenvío bajo el mismo número pre-asignado con un carrito,
    /// cliente, comprobante asociado o composición de pagos DISTINTOS recibía en silencio el
    /// comprobante de la PRIMERA venta. Compara identidad, nunca dinero derivado: el conjunto
    /// (idArticulo, cantidad, ajusteManualPorcentaje, precio unitario si es por importe) de líneas, idCliente, idComprobanteAsociado y
    /// la composición de pagos (idMedioPago, importe, referencia) — nunca el total ni el precio de
    /// ningún item de lista (ver el comentario dentro del método), y tampoco <c>Observaciones</c> (idem, ver
    /// el comentario dentro del método: es metadata, no identidad). El porcentaje de ajuste manual
    /// SÍ entra: lo tipeó el operador, no lo deriva el servidor, y dos envíos con porcentajes
    /// distintos son dos ventas distintas; lo mismo el precio de una línea por importe, que en una venta con número
    /// pre-asignado es el que cobró la caja (el que mandó el dispositivo, o el importe tipeado si no mandó precio) y nunca
    /// se vuelve a derivar con la lista de hoy (el precio de una línea de lista, en cambio, se deriva y no entra).
    /// Compara contra los propios items/pagos ya persistidos del comprobante encontrado.</summary>
    private static void ExigirMismoContenido(
        ComprobanteEmitido existente, PlanDeVenta plan, decimal? importeEnvioDelDispositivo,
        IReadOnlyList<PagoParaIdentidad> cobrosOriginalesReemplazados, bool aprobacionManualLigoUnCobro = false)
    {
        var lineasExistentes = existente.Items
            .Select(i => (i.IdArticulo, i.Cantidad, i.AjusteManualPorcentaje, ImporteTipeado: i.PorImporte ? i.PrecioUnitario : (decimal?)null))
            .OrderBy(l => l.IdArticulo)
            .ThenBy(l => l.Cantidad)
            .ThenBy(l => l.AjusteManualPorcentaje)
            .ThenBy(l => l.ImporteTipeado)
            .ToList();

        var lineasSolicitadas = plan.Items
            .Select(i => (i.IdArticulo, i.Cantidad, i.AjusteManualPorcentaje, i.PorImporte ? i.PrecioUnitario : (decimal?)null))
            .OrderBy(l => l.Item1)
            .ThenBy(l => l.Item2)
            .ThenBy(l => l.Item3)
            .ThenBy(l => l.Item4)
            .ToList();

        // La referencia entra en la identidad y observaciones no, aunque las dos sean texto:
        // ValidadorDePagos la exige para los medios con RequiereReferencia, o sea que identifica
        // una transaccion bancaria concreta. Dos transferencias del mismo importe con
        // autorizaciones distintas son dos cobros distintos, no el mismo reenviado.
        //
        // El cobro de Mercado Pago también identifica el pago: otro cobro es otra transacción. Su referencia la pone el servidor (el
        // id del pago de Mercado Pago) y el pedido no la trae, así que en un pago con cobro la referencia no se compara.
        //
        // E5: la aprobación manual sin verificar también identifica el pago (la referencia que tipeó el cajero ya entra arriba): el
        // mismo carrito aprobado a mano y cobrado con Mercado Pago son dos ventas distintas, no el mismo reenvío.
        var pagosExistentes = Ordenados(existente.Pagos.Select(p => new PagoParaIdentidad(
            p.IdMedioPago, p.Importe, ReferenciaQueIdentifica(p.IdCobroMercadoPago, p.Referencia), p.IdCobroMercadoPago,
            VerificacionDePagoMercadoPago.NacioDeAprobacionManual(p.VerificacionMercadoPago))));

        var pagosSolicitados = Ordenados(plan.Pagos.Select(p => new PagoParaIdentidad(
            p.IdMedioPago, p.Importe, ReferenciaQueIdentifica(p.IdCobroMercadoPago, p.Referencia), p.IdCobroMercadoPago,
            p.AprobacionManualSinVerificar)));

        // Una venta cuyos medios se cambiaron después de ingerirla (ServicioDeCambioDeMedios) ya no tiene vivos los cobros que
        // mandó el dispositivo: su reenvío coincide con los cobros originales, los que el cambio dio de baja.
        var pagosOriginales = Ordenados(cobrosOriginalesReemplazados);
        var mismosPagos = pagosExistentes.SequenceEqual(pagosSolicitados)
            || (pagosOriginales.Count > 0 && pagosOriginales.SequenceEqual(pagosSolicitados))
            || (aprobacionManualLigoUnCobro && SonElMismoPagoSalvoElCobroLigado(pagosExistentes, pagosSolicitados));

        // El total queda AFUERA de esta comparación a propósito: es server-derived
        // (servicioDeOfertas.ResolverAsync lo recalcula en cada request, a precio/oferta del
        // momento), así que puede legítimamente cambiar entre dos intentos del MISMO pedido —
        // comparar dinero convertiría un resync legítimo (p.ej. un dispositivo offline que
        // sincroniza horas después, ya con otro precio vigente) en un 409 espurio sobre TODA su
        // cola. Lo que distingue una venta ajena de un reenvío del mismo pedido es su identidad,
        // no lo que costó: mismas líneas, mismo cliente, mismo comprobante asociado y misma
        // composición de pagos. El porcentaje de ajuste manual de cada línea es la excepción y SÍ
        // entra en la comparación de líneas: a diferencia del total y del precio no se deriva en el
        // servidor, es una decisión que tipeó el operador, y reenviar el mismo número con otro
        // porcentaje cobra otra cosa — no es un reenvío del mismo pedido.
        // TODO(offline-sale/outbox, no implementado acá): sacar el total de esta guarda no cierra
        // un gap distinto y más profundo — el servidor re-precia al momento del sync, así que una
        // venta offline sincronizada después queda registrada al precio ACTUAL en vez del
        // impreso en el ticket del cliente; esa solicitud va a tener que viajar con los precios
        // que cobró. Anotado como pendiente en docs/10-modelo-de-datos.md §9.2.
        //
        // Observaciones tampoco entra: a diferencia de idCliente/idComprobanteAsociado/líneas/pagos
        // —que SON el contenido de la venta (quién, qué, cómo pagó)— es una nota de texto libre,
        // metadata incidental sobre el pedido, no un rasgo que distinga un pedido de otro. Un
        // reenvío MANUAL (dos requests HTTP independientes, ver el comentario de arriba) puede
        // perfectamente traer la nota retipeada o corregida sin que eso signifique "esta es otra
        // venta" — comparar texto libre por igualdad exacta reproduciría el mismo modo de falla
        // que ya se descartó para el total: rechazar la MISMA venta por una diferencia que no hace
        // a su sustancia.
        //
        // LimiteDeCreditoNoValidado tampoco entra, y no puede: no se persiste en el comprobante. No
        // describe qué se vendió sino si el dispositivo pudo consultar el límite antes de encolar,
        // y el outbox reenvía siempre la misma solicitud guardada, así que un reenvío legítimo trae
        // el mismo valor. El reenvío tampoco depende del límite: EmitirAsync saltea la regla 6 para
        // un número que ya tiene comprobante.
        // El importe del envío entra solo cuando lo fijó el dispositivo (SolicitudDeVenta.ImporteEnvio): es lo que cobró
        // la caja, así que otro importe es otra venta. Los pagos no alcanzan para delatarlo porque se comparan por el
        // importe pedido, y una diferencia dentro de tolerancia_pago pasa la validación con los mismos pagos. Sin ese
        // campo (un dispositivo anterior) el importe sale del parámetro, que puede cambiar entre dos reenvíos del mismo
        // pedido, y por eso no se compara, igual que el total. La línea Envío es la única sin artículo.
        // ForzarFactura SÍ entra: lo tipeó el cajero y decide si el ticket sale facturado, así que reenviar el mismo
        // número con otro valor no es un reenvío del mismo pedido.
        if (existente.IdCliente != plan.IdCliente
            || existente.IdComprobanteAsociado != plan.IdComprobanteAsociado
            || existente.FacturaForzada != plan.ForzarFactura
            || !lineasExistentes.SequenceEqual(lineasSolicitadas)
            || !mismosPagos
            || (importeEnvioDelDispositivo is not null
                && ImporteDeEnvio(existente.Items.Where(i => i.IdArticulo is null).Select(i => i.PrecioUnitario))
                    != ImporteDeEnvio(plan.Items.Where(i => i.IdArticulo is null).Select(i => i.PrecioUnitario))))
        {
            throw new ErrorDominio(
                "numero_preasignado_con_otro_contenido",
                $"El número {existente.Numero} ya tiene un comprobante emitido con contenido distinto.",
                409);
        }
    }

    /// <summary>Los cobros con los que la venta se ingirió, si un cambio de medios los reemplazó: los dados de baja que nacieron con
    /// el comprobante (misma marca de creación). Una sola consulta, solo en el reenvío de un número pre-asignado que ya tiene
    /// comprobante; vacía si los medios nunca se cambiaron.</summary>
    private async Task<IReadOnlyList<PagoParaIdentidad>> LeerCobrosOriginalesReemplazadosAsync(
        int idComprobante, CancellationToken ct) =>
        (await (
                from p in db.Cobros.IgnoreQueryFilters(["BajaLogica"])
                join c in db.ComprobantesVenta.SinEspejosFiscales() on p.IdComprobanteVenta equals c.Id
                where p.IdComprobanteVenta == idComprobante && p.DeletedAt != null && p.CreatedAt == c.CreatedAt
                select new { p.IdMedioPago, p.Importe, p.Referencia, p.IdCobroMercadoPago, p.VerificacionMercadoPago })
            .ToListAsync(ct))
        .Select(p => new PagoParaIdentidad(
            p.IdMedioPago, p.Importe, ReferenciaQueIdentifica(p.IdCobroMercadoPago, p.Referencia), p.IdCobroMercadoPago,
            VerificacionDePagoMercadoPago.NacioDeAprobacionManual(p.VerificacionMercadoPago)))
        .ToList();

    /// <summary>Lo que identifica un pago en el reenvío de una venta con número preasignado: medio, importe, la referencia que cuenta,
    /// el cobro de Mercado Pago y si se aprobó a mano.</summary>
    private readonly record struct PagoParaIdentidad(
        int IdMedioPago, decimal Importe, string? Referencia, int? IdCobroMercadoPago, bool ManualSinVerificar);

    /// <summary>¿La venta ya emitida nació de una aprobación manual a la que el servidor le ligó el cobro aprobado del mismo número? Solo
    /// se pregunta (una consulta a la auditoría) cuando el reenvío pide una aprobación manual y la venta guardada tiene un pago con
    /// cobro: el rastro <see cref="AccionAuditada.VentaAprobacionManualMercadoPago"/> con <c>id_cobro_mercadopago_ligado</c> es lo que la
    /// distingue de una venta cobrada con un cobro explícito, que reenviada como aprobación manual sigue siendo otro contenido.</summary>
    private async Task<bool> LaAprobacionManualLigoUnCobroAsync(ComprobanteEmitido existente, PlanDeVenta plan, CancellationToken ct)
    {
        if (!plan.Pagos.Any(p => p.AprobacionManualSinVerificar) || !existente.Pagos.Any(p => p.IdCobroMercadoPago is not null))
        {
            return false;
        }

        var accion = AccionAuditada.VentaAprobacionManualMercadoPago;
        var rastros = await db.Auditoria
            .AsNoTracking()
            .Where(a => a.Accion == accion.Accion && a.Entidad == accion.Entidad && a.IdEntidad == existente.Id)
            .Select(a => a.ValorNuevo)
            .ToListAsync(ct);

        return rastros.Any(valor =>
        {
            using var documento = System.Text.Json.JsonDocument.Parse(valor);
            return documento.RootElement.TryGetProperty("id_cobro_mercadopago_ligado", out var ligado)
                && ligado.ValueKind == System.Text.Json.JsonValueKind.Number;
        });
    }

    /// <summary>El reenvío de una venta cuya aprobación manual el servidor convirtió en pago con cobro: el pedido sigue diciendo "aprobación
    /// manual" y la venta guardada tiene el cobro. Se tratan como el mismo pago comparando medio e importe, sin la referencia que tipeó el
    /// cajero (la venta guardó la del pago de Mercado Pago).</summary>
    private static bool SonElMismoPagoSalvoElCobroLigado(
        IReadOnlyList<PagoParaIdentidad> existentes, IReadOnlyList<PagoParaIdentidad> solicitados)
    {
        static PagoParaIdentidad ComoManual(PagoParaIdentidad p) =>
            p with { Referencia = null, IdCobroMercadoPago = null, ManualSinVerificar = true };

        // Un pedido con otro cobro explícito sigue siendo otra transacción: solo el pago pedido como manual se equipara al ligado.
        return Ordenados(existentes.Select(p => p.IdCobroMercadoPago is not null || p.ManualSinVerificar ? ComoManual(p) : p))
            .SequenceEqual(Ordenados(solicitados.Select(p => p.ManualSinVerificar ? ComoManual(p) : p)));
    }

    private static List<PagoParaIdentidad> Ordenados(IEnumerable<PagoParaIdentidad> pagos) =>
        pagos
            .OrderBy(p => p.IdMedioPago)
            .ThenBy(p => p.Importe)
            .ThenBy(p => p.Referencia, StringComparer.Ordinal)
            .ThenBy(p => p.IdCobroMercadoPago)
            .ThenBy(p => p.ManualSinVerificar)
            .ToList();

    /// <summary>La referencia de un pago que cuenta para la identidad de la venta: la que tipeó el cajero, o ninguna si el pago lo
    /// cobró Mercado Pago (la referencia la fija el servidor desde el cobro, que ya identifica al pago).</summary>
    private static string? ReferenciaQueIdentifica(int? idCobroMercadoPago, string? referencia) =>
        idCobroMercadoPago is null ? referencia : null;

    private static decimal? ImporteDeEnvio(IEnumerable<decimal> preciosDeLineasSinArticulo) =>
        preciosDeLineasSinArticulo.Select(p => (decimal?)p).SingleOrDefault();

    /// <summary>Detección de idempotencia (ver el comentario de <see cref="EmitirAsync"/> sobre
    /// el commit ambiguo): <c>null</c> ⇒ el número todavía no tiene comprobante, esta es la
    /// primera vez que se corre la mitad transaccional para él. Firma en primitivos (no recibe
    /// <see cref="PlanDeVenta"/> entero) a propósito: es la pieza que
    /// <c>VentasAtomicidadYConcurrenciaTests</c> ejercita por reflexión para probar la detección
    /// en aislamiento, sin tener que construir un <see cref="PlanDeVenta"/> completo (privado,
    /// sin constructor público) desde el test.</summary>
    private async Task<ComprobanteEmitido?> BuscarPorNumeroComprometidoAsync(
        int idPuntoVenta, int idTipoComprobante, long numero, CancellationToken ct)
    {
        var comprobante = await db.ComprobantesVenta.FirstOrDefaultAsync(
            c => c.IdPuntoVenta == idPuntoVenta && c.IdTipoComprobante == idTipoComprobante && c.Numero == numero, ct);

        if (comprobante is null)
        {
            return null;
        }

        var items = await db.ItemsComprobanteVenta
            .Where(i => i.IdComprobanteVenta == comprobante.Id)
            .OrderBy(i => i.Orden)
            .ToListAsync(ct);

        var pagos = await db.Cobros
            .Where(p => p.IdComprobanteVenta == comprobante.Id)
            .ToListAsync(ct);

        return Proyectar(comprobante, items, pagos);
    }

    /// <summary>
    /// stage-17-presupuestos-y-remitos, Slice 8 (OD10 — judgment slice 6, juez A; design T11;
    /// comprobantes-venta/spec.md: "shows all N lines, sourced from items_remito, not from
    /// items_comprobante_venta"). Un <c>TXR</c> nace itemless por construcción (precedente
    /// <c>RC</c>) — <c>items_comprobante_venta</c> siempre devolvería 0 filas para él, así que su
    /// detalle leído/impreso viene de las líneas CONGELADAS de <c>items_remito</c> de los remitos
    /// que consolida (<c>Remito.IdComprobanteVenta == id</c>), nunca de la tabla de items del
    /// comprobante. Cualquier otro tipo sigue el camino de siempre.</summary>
    public async Task<ComprobanteEmitido> ObtenerAsync(int id, CancellationToken ct = default)
    {
        var comprobante = await BuscarComprobanteAsync(id, ct);

        var pagos = await db.Cobros
            .Where(p => p.IdComprobanteVenta == id)
            .ToListAsync(ct);

        var items = await db.ItemsComprobanteVenta
            .Where(i => i.IdComprobanteVenta == id)
            .OrderBy(i => i.Orden)
            .ToListAsync(ct);

        // judgment-day slice-8 ronda 2 (juez A, WARNING): la consulta de TiposComprobante queda
        // GATEADA detrás de items.Count == 0 — un comprobante ordinario SIEMPRE tiene items
        // (ExigirLineasValidas lo exige en EmitirAsync), un TXR nace itemless por construcción
        // (precedente RC), así que items.Count == 0 es el gate natural: solo ese caso raro paga la
        // query nueva, el camino ordinario (16→15 en slice 3, mismo criterio del MAJOR de juez A)
        // no suma ningún round trip.
        if (items.Count == 0)
        {
            var tipo = await db.TiposComprobante.AsNoTracking()
                .FirstAsync(t => t.Id == comprobante.IdTipoComprobante, ct);

            if (tipo.Codigo == "TXR")
            {
                var itemsTxr = await ObtenerItemsDeTxrAsync(id, ct);
                return Proyectar(comprobante, itemsTxr, pagos);
            }
        }

        return Proyectar(comprobante, items, pagos);
    }

    /// <summary>OD10: junta <c>items_remito</c> de TODOS los remitos ligados a este <c>TXR</c>,
    /// ordenados por remito (número visible, <c>Id</c> como desempate estable) y, dentro de cada
    /// uno, por su propio <c>Orden</c> — renumerado 1..N de forma CONTINUA para el detalle
    /// combinado (<c>ItemEmitido.Orden</c> es la posición mostrada, nunca la del remito de
    /// origen). <c>IdArea</c> se resuelve del artículo VIGENTE hoy — <c>items_remito</c> no lo
    /// congela, es un campo de agrupación visual/no monetario, a diferencia de precio/descuento/
    /// IVA que sí vienen congelados de la línea. <c>CodigoBarra</c> y los campos de lote quedan
    /// sin snapshot de escaneo (un remito nunca capturó un código de barras), salvo
    /// <c>IdLote</c>, que items_remito sí congela.</summary>
    private async Task<IReadOnlyList<ItemEmitido>> ObtenerItemsDeTxrAsync(int idComprobante, CancellationToken ct)
    {
        var remitos = await db.Remitos.AsNoTracking()
            .Where(r => r.IdComprobanteVenta == idComprobante)
            .OrderBy(r => r.Numero)
            .ThenBy(r => r.Id)
            .ToListAsync(ct);

        if (remitos.Count == 0)
        {
            return [];
        }

        var idsRemito = remitos.Select(r => r.Id).ToList();
        var ordenPorRemito = remitos
            .Select((r, indice) => (r.Id, indice))
            .ToDictionary(x => x.Id, x => x.indice);

        var items = await db.ItemsRemito.AsNoTracking()
            .Where(i => idsRemito.Contains(i.IdRemito))
            .ToListAsync(ct);

        var idsArticulo = items.Select(i => i.IdArticulo).Distinct().ToList();
        var articuloPorId = await db.Articulos.AsNoTracking()
            .Where(a => idsArticulo.Contains(a.Id))
            .ToDictionaryAsync(a => a.Id, ct);

        var ordenados = items
            .OrderBy(i => ordenPorRemito[i.IdRemito])
            .ThenBy(i => i.Orden)
            .ToList();

        var resultado = new List<ItemEmitido>(ordenados.Count);
        for (var indice = 0; indice < ordenados.Count; indice++)
        {
            var item = ordenados[indice];
            var idArea = articuloPorId.TryGetValue(item.IdArticulo, out var articulo) ? articulo.IdArea : 0;

            resultado.Add(new ItemEmitido(
                indice + 1, item.IdArticulo, item.Descripcion, CodigoBarra: null, idArea, item.IdListaPrecio,
                item.IdOferta, item.IdAlicuotaIva, item.PorcentajeIva, item.Cantidad, item.PrecioUnitario,
                item.Descuento, AjusteManualPorcentaje: null, AjusteManual: 0m, item.Total, item.IdLote));
        }

        return resultado;
    }

    public async Task<PaginaDeVentas> ListarAsync(
        int? idPuntoVenta = null,
        DateTimeOffset? desde = null,
        DateTimeOffset? hasta = null,
        int? idCliente = null,
        EstadoComprobante? estado = null,
        int pagina = 1,
        int tamanio = 25,
        CancellationToken ct = default)
    {
        pagina = Math.Max(pagina, 1);
        tamanio = Math.Clamp(tamanio, 1, 200);

        var query = ConstruirQuery(idPuntoVenta, desde, hasta, idCliente, estado);

        var total = await query.CountAsync(ct);

        var crudos = await query
            .OrderByDescending(c => c.Fecha)
            .Skip((pagina - 1) * tamanio)
            .Take(tamanio)
            .Select(c => new
            {
                c.Id, c.Numero, c.Estado, c.Fecha, c.IdPuntoVenta, c.IdCliente, c.Total,
                c.DescuentoManualTotal, c.RecargoManualTotal
            })
            .ToListAsync(ct);

        // NumeroDeComprobante.Formatear no traduce a SQL: se arma en memoria, después de traer
        // la página ya paginada/filtrada (nunca antes — evita materializar todo el listado).
        var items = crudos
            .Select(c => new ComprobanteListado(
                c.Id, c.Numero, NumeroDeComprobante.Formatear(c.IdPuntoVenta, c.Numero), c.Estado, c.Fecha,
                c.IdPuntoVenta, c.IdCliente, c.Total, c.DescuentoManualTotal, c.RecargoManualTotal))
            .ToList();

        return new PaginaDeVentas(items, total, pagina, tamanio);
    }

    /// <summary>
    /// stage-11-exportacion-reportes (Slice 3, design decisión 7): mismo <see cref="ConstruirQuery"/>
    /// que <see cref="ListarAsync"/>, nunca un predicado redeclarado — <c>Contar → refuse →
    /// lectura única con <c>.Take(topeDeFilas + 1)</c></c>, jamás paginada. El segundo
    /// <see cref="GuardaDeTope.Exigir"/> es el backstop de carrera: si la lectura trae
    /// <c>topeDeFilas + 1</c> filas, el <c>COUNT(*)</c> de arriba quedó desactualizado (una fila
    /// se insertó entre las dos consultas) y esta exportación rechaza en vez de devolver un
    /// archivo truncado (mutation-proof-tests: "no truncated file can escape even in that
    /// window").
    /// </summary>
    public async Task<IReadOnlyList<ComprobanteListado>> ListarParaExportacionAsync(
        int? idPuntoVenta,
        DateTimeOffset? desde,
        DateTimeOffset? hasta,
        int? idCliente,
        EstadoComprobante? estado,
        int topeDeFilas,
        CancellationToken ct = default)
    {
        var query = ConstruirQuery(idPuntoVenta, desde, hasta, idCliente, estado);

        var cantidad = await query.CountAsync(ct);
        GuardaDeTope.Exigir(cantidad, topeDeFilas);

        var crudos = await query
            .OrderByDescending(c => c.Fecha)
            .Take(topeDeFilas + 1)
            .Select(c => new
            {
                c.Id, c.Numero, c.Estado, c.Fecha, c.IdPuntoVenta, c.IdCliente, c.Total,
                c.DescuentoManualTotal, c.RecargoManualTotal
            })
            .ToListAsync(ct);

        GuardaDeTope.Exigir(crudos.Count, topeDeFilas);

        return crudos
            .Select(c => new ComprobanteListado(
                c.Id, c.Numero, NumeroDeComprobante.Formatear(c.IdPuntoVenta, c.Numero), c.Estado, c.Fecha,
                c.IdPuntoVenta, c.IdCliente, c.Total, c.DescuentoManualTotal, c.RecargoManualTotal))
            .ToList();
    }

    /// <summary>Filtro compartido de <see cref="ListarAsync"/> y
    /// <see cref="ListarParaExportacionAsync"/> (design decisión 7): un solo lugar declara el
    /// predicado, nunca dos copias que puedan derivar.</summary>
    private IQueryable<ComprobanteVenta> ConstruirQuery(
        int? idPuntoVenta, DateTimeOffset? desde, DateTimeOffset? hasta, int? idCliente, EstadoComprobante? estado)
    {
        // La factura espejo de una venta no es otra venta: el ticket ya está en el listado.
        var query = db.ComprobantesVenta.SinEspejosFiscales();

        if (idPuntoVenta is { } pv)
        {
            query = query.Where(c => c.IdPuntoVenta == pv);
        }

        if (desde is { } d)
        {
            query = query.Where(c => c.Fecha >= d);
        }

        if (hasta is { } h)
        {
            query = query.Where(c => c.Fecha <= h);
        }

        if (idCliente is { } ic)
        {
            query = query.Where(c => c.IdCliente == ic);
        }

        if (estado is { } e)
        {
            query = query.Where(c => c.Estado == e);
        }

        return query;
    }

    /// <summary>Ventas de UN turno para la pantalla "Ventas del turno" del POS de escritorio —
    /// <see cref="VentaDeTurnoListado"/>, no <see cref="ComprobanteListado"/>: acá sí hace falta
    /// cliente/medios de pago, y el conjunto está acotado por turno (nunca sin cota, a diferencia
    /// de <see cref="ListarAsync"/>), así que las consultas extra indexadas por los ids ya traídos
    /// —NUNCA una por fila— no son un N+1; una de ellas trae el estado fiscal de cada venta
    /// (<see cref="VentaDeTurnoListado.EstadoFiscal"/>). Incluye anulados (orden newest-first) para que el
    /// cajero vea que la anulación surtió efecto sin salir de la pantalla. Tenant scoping es
    /// implícito (mismo criterio que <see cref="ListarAsync"/>): <see cref="IWaysDbContext"/> ya
    /// filtra por tenant, acá no hace falta un <c>idTenant</c> explícito.</summary>
    public Task<IReadOnlyList<VentaDeTurnoListado>> ListarPorTurnoAsync(int idTurno, CancellationToken ct = default) =>
        LeerVentasDelTurnoAsync(db, idTurno, ct);

    /// <summary>La proyección de <see cref="ListarPorTurnoAsync"/> para cualquier turno, abierto o cerrado: el detalle
    /// de un turno cerrado (Caja Z) la reusa tal cual, así los dos listados no pueden diferir. El nombre de cada medio
    /// sale del catálogo aunque esté dado de baja (los cobros son historia: el medio realmente usado conserva su nombre).</summary>
    public static async Task<IReadOnlyList<VentaDeTurnoListado>> LeerVentasDelTurnoAsync(
        IWaysDbContext db, int idTurno, CancellationToken ct = default)
    {
        var crudos = await db.ComprobantesVenta
            .Where(c => c.IdTurnoCaja == idTurno)
            .OrderByDescending(c => c.Fecha).ThenByDescending(c => c.Id)
            .Select(c => new
            {
                c.Id, c.Numero, c.Estado, c.Fecha, c.IdPuntoVenta, c.IdCliente, c.Total,
                c.DescuentoManualTotal, c.RecargoManualTotal,
                c.IdVentaOrigen, c.FacturacionDecididaEn
            })
            .ToListAsync(ct);

        if (crudos.Count == 0)
        {
            return [];
        }

        var idsComprobante = crudos.Select(c => c.Id).ToList();
        var idsCliente = crudos.Select(c => c.IdCliente).Distinct().ToList();

        var nombrePorCliente = await db.Clientes.AsNoTracking()
            .Where(cl => idsCliente.Contains(cl.Id))
            .Select(cl => new { cl.Id, cl.Nombre, cl.Apellido, cl.RazonSocial })
            .ToDictionaryAsync(cl => cl.Id, cl => cl.RazonSocial ?? $"{cl.Nombre} {cl.Apellido}".Trim(), ct);

        var pagos = await db.Cobros.AsNoTracking()
            .Where(p => idsComprobante.Contains(p.IdComprobanteVenta))
            .Select(p => new { p.IdComprobanteVenta, p.IdMedioPago, p.Importe, p.Vuelto })
            .ToListAsync(ct);

        var estadoDeDecision = await db.FacturacionesDeVenta.AsNoTracking()
            .Where(f => idsComprobante.Contains(f.IdComprobanteVenta) && f.IdFacturacionOrigen == null)
            .ToDictionaryAsync(f => f.IdComprobanteVenta, f => f.Estado, ct);

        var estadoDeNotaDeCredito = await db.FacturacionesDeVenta.AsNoTracking()
            .Where(f => idsComprobante.Contains(f.IdComprobanteVenta) && f.IdFacturacionOrigen != null)
            .ToDictionaryAsync(f => f.IdComprobanteVenta, f => f.Estado, ct);

        var idsMedioPago = pagos.Select(p => p.IdMedioPago).Distinct().ToList();
        var nombrePorMedioPago = await db.MediosPago.AsNoTracking().IgnoreQueryFilters(["BajaLogica"])
            .Where(m => idsMedioPago.Contains(m.Id))
            .ToDictionaryAsync(m => m.Id, m => m.Nombre, ct);

        // Agrupado por (comprobante, medio) — nunca solo por comprobante: dos pagos del MISMO medio
        // en el mismo comprobante (ej. dos tramos en efectivo) se consolidan en un único monto neto,
        // en vez de aparecer como dos filas separadas o (peor) pisarse entre sí. El neto es
        // Σimporte − Σvuelto DEL GRUPO, no por pago individual — un vuelto que superase el importe
        // de un pago puntual pero se compensa con otro pago del mismo medio sigue neteando bien. El importe lleva el signo del
        // comprobante (el de una nota de crédito es plata que sale del cajón: el cobro se guarda positivo), el mismo que usa
        // LectorDeMovimientosDelTurno, así el total por medio del listado coincide con el esperado del arqueo.
        var signoPorComprobante = crudos.ToDictionary(c => c.Id, c => c.Total < 0m ? -1m : 1m);
        var mediosPorComprobante = pagos
            .GroupBy(p => p.IdComprobanteVenta)
            .ToDictionary(
                g => g.Key,
                g => (IReadOnlyList<MedioDeVentaNeto>)g
                    .GroupBy(p => p.IdMedioPago)
                    .Select(gm => new MedioDeVentaNeto(
                        gm.Key,
                        nombrePorMedioPago.GetValueOrDefault(gm.Key, "?"),
                        signoPorComprobante[g.Key] * gm.Sum(p => p.Importe - p.Vuelto)))
                    .ToList());

        return crudos
            .Select(c => new VentaDeTurnoListado(
                c.Id, c.Numero, NumeroDeComprobante.Formatear(c.IdPuntoVenta, c.Numero), c.Estado, c.Fecha,
                c.IdCliente, nombrePorCliente.GetValueOrDefault(c.IdCliente, "-"), c.Total,
                c.DescuentoManualTotal, c.RecargoManualTotal,
                mediosPorComprobante.GetValueOrDefault(c.Id, (IReadOnlyList<MedioDeVentaNeto>)[]),
                estadoDeDecision.TryGetValue(c.Id, out var estadoFiscal)
                    ? EstadosFiscalesDeVenta.De(estadoFiscal)
                    : EstadosFiscalesDeVenta.SinFila(c.IdVentaOrigen, c.FacturacionDecididaEn),
                estadoDeNotaDeCredito.TryGetValue(c.Id, out var estadoNota) ? EstadosFiscalesDeVenta.De(estadoNota) : null))
            .ToList();
    }

    // ---- Anulación (Slice 5, design: Protection Rules — "A comprobante is anulado at most
    // once"; spec: comprobantes-venta / Anulación Reverses Stock and CC, Never Restores by
    // Editing) --------------------------------------------------------------------------------

    /// <summary>Anula un comprobante emitido: revierte stock y cuenta corriente en LA MISMA
    /// transacción que la transición de estado — nunca un <c>restaurar</c> (doc 10 principio 6,
    /// ese endpoint no existe ni existirá). A diferencia de <see cref="EmitirAsync"/>, acá no hay
    /// nada que decidir por fuera de la transacción (ni precios, ni ofertas, ni validación de
    /// pagos): todo lo que esta operación escribe es la INVERSA exacta de lo que
    /// <see cref="EjecutarTransaccionAsync"/> ya escribió, tomada del ledger original
    /// (<c>movimientos_stock</c>/<c>movimientos_cuenta_corriente</c>), nunca recalculada desde
    /// <c>items_comprobante_venta</c> — así una línea de servicio (<c>EsProducto = false</c>, que
    /// nunca generó movimiento) automáticamente no genera tampoco su reversa, sin tener que
    /// re-consultar el catálogo.</summary>
    public async Task<ComprobanteEmitido> AnularAsync(int id, CancellationToken ct = default)
    {
        var idTenant = ExigirTenantDeLaSesion();
        var idEmpleado = contexto.UsuarioId;
        var momento = reloj.Ahora;

        // Sin reintento automático (ver el doc-comment de
        // FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento): una anulación es humana y
        // manual, sin clave de idempotencia — un reintento de EnableRetryOnFailure sobre un
        // commit ambiguo re-correría el UPDATE condicional del paso 1, que ya no matchea
        // 'emitido' tras el commit real, y devolvería 409 comprobante_ya_anulado a una solicitud
        // que en verdad tuvo éxito. Un reintento manual del operador que vea ese 409 está viendo
        // información correcta: el comprobante ya está anulado.
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);
        return await estrategia.ExecuteAsync(async () => await EjecutarAnulacionAsync(id, idTenant, idEmpleado, momento, ct));
    }

    private async Task<ComprobanteEmitido> EjecutarAnulacionAsync(
        int id, int idTenant, int idEmpleado, DateTimeOffset momento, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        // Defensa en profundidad (design: Domain rules first, mismo criterio que
        // ValidarSignoDeLineas dentro de MaterializarItems): valida la transición contra el
        // estado pre-leído ANTES del UPDATE atómico del paso 1, que sigue siendo la única
        // autoridad race-safe — si otra anulación gana la carrera entre este SELECT y ese UPDATE,
        // la rama `idPuntoVentaAnulacion is null` de abajo la sigue atrapando sin depender de
        // este pre-chequeo.
        // AsNoTracking(): el UPDATE de abajo es SQL crudo, no pasa por el change tracker de EF —
        // sin esto, la entidad quedaría trackeada con el estado VIEJO y el ObtenerAsync() del
        // final devolvería ese mismo objeto stale desde el identity map, en vez de re-consultar.
        var comprobantePreLectura = await db.ComprobantesVenta.AsNoTracking().FirstOrDefaultAsync(c => c.Id == id, ct);
        if (comprobantePreLectura is not null)
        {
            ReglaDeComprobantes.ValidarAnulacionDeVenta(comprobantePreLectura);
            ReglaDeComprobantes.ValidarTransicionAEstado(comprobantePreLectura.Estado, EstadoComprobante.Anulado);

            // La pre-lectura alcanza sin conjunción en el UPDATE del paso 1: los dos estados que
            // dejan anular (sin resultado fiscal y rechazado) son terminales — ningún escritor los
            // cambia después —, así que una carrera solo puede llevar de pendiente a terminal, y
            // pendiente ya se rechaza acá.
            ReglaDeComprobantes.ValidarAnulacionFiscal(comprobantePreLectura.ResultadoFiscal);
        }

        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // 0. Guard del turno (design decisión 4; Slice 5 task 5.3): SELECT ... FOR SHARE OF t
        // ANTES del UPDATE atómico del paso 1 — un EXISTS embebido en el WHERE de ese UPDATE
        // leería el turno SIN lock, dejando pasar una anulación concurrente a un cierre que ya
        // derivó el arqueo. 0 filas (el comprobante tiene id_turno_caja NULL, era stage-5) deja
        // pasar sin lanzar (spec: Stage-5 NULL-turno comprobante stays anulable).
        await ExigirTurnoNoCerradoAsync(conexion, transaccionCruda, idTenant, id, ct);

        // 1. Transición atómica emitido → anulado — un único UPDATE ... WHERE estado = 'emitido'
        // RETURNING id_punto_venta (stage-14-auditoria-trazabilidad, Slice 3, design decisión 8 —
        // mismo criterio que ServicioDeTurnos.MarcarCerradoAsync). Sigue siendo la única autoridad
        // race-safe para "¿pasó la transición?", y ahora también contesta "¿en qué PV?" sin una
        // lectura extra. Dos anulaciones concurrentes del mismo comprobante se serializan acá:
        // Postgres toma el row lock de la primera, la segunda espera y, al retomarlo, re-evalúa
        // el WHERE contra el estado YA COMITEADO por la primera — 'anulado' no matchea 'emitido',
        // 0 filas, nunca un 500 ni una condición de carrera silenciosa.
        var resultadoAnulacion = await MarcarAnuladoAsync(conexion, transaccionCruda, idTenant, id, ct);

        if (resultadoAnulacion is null)
        {
            // ADR-8: mismo 404 para "no existe" y "es de otro tenant" (filtro de EF + RLS ya
            // deja invisible un comprobante ajeno) — solo si NINGUNA fila visible tiene ese id
            // es 404; si la fila existe pero ya estaba anulada, es 409 (spec: "idempotent-safe
            // against double-anulación").
            var existe = await db.ComprobantesVenta.AnyAsync(c => c.Id == id, ct);
            if (!existe)
            {
                throw ErrorDominio.NoEncontrado($"No existe el comprobante {id}.");
            }

            throw new ErrorDominio("comprobante_ya_anulado", "El comprobante ya está anulado.", 409);
        }

        var (idPuntoVentaAnulacion, codigoTipoAnulado) = resultadoAnulacion.Value;

        // Una venta con devoluciones emitidas no se anula: la anulación revertiría el stock y la cuenta corriente de lo que la
        // devolución ya devolvió. Se juzga ACÁ, con la fila de la venta ya bloqueada por el UPDATE de arriba: una devolución que
        // la esté tomando como origen (FOR UPDATE, ExigirDevolucionVigenteBajoLockAsync) o ya comiteó y esta lectura la ve, o
        // todavía no tomó el lock y, al tomarlo, ve la venta anulada y se rechaza. El throw revierte la transición. Anular
        // la nota de crédito misma sí se puede (libera lo que había devuelto).
        if (codigoTipoAnulado == ReglaDeComprobantes.CodigoDeVenta)
        {
            await ExigirSinDevolucionesEmitidasAsync(conexion, transaccionCruda, idTenant, id, ct);
        }

        // La facturación de la venta se resuelve ACÁ, con la fila de la venta ya bloqueada por el UPDATE de arriba, y no en la
        // pre-lectura. Ese lock garantiza una sola cosa: no puede nacer un espejo nuevo, porque crearlo bloquea la venta y exige
        // que siga emitida. La resolución de un espejo que ya existe NO toma el lock de la venta (bloquea la serie, el espejo y la
        // decisión), así que puede comitear en medio de la anulación. Es seguro porque 'pendiente' es el único estado no terminal y
        // se rechaza con 409: si la lectura ve 'pendiente' no se escribe nada (el reintento verá el estado terminal), y si ve un
        // estado terminal ese estado ya no cambia hasta el commit. Con la factura aprobada la anulación solo decide la nota de
        // crédito (el proceso fiscal la emite después, con su propia serie): nunca toca las series fiscales, porque el paso A del
        // proceso toma la serie ANTES que la venta.
        var efectoFiscal = ReglaDeComprobantes.ResolverEfectoFiscalDeAnulacion(
            await LeerResultadoDeLaFacturaAsync(conexion, transaccionCruda, id, ct));
        switch (efectoFiscal)
        {
            case EfectoFiscalDeAnulacion.EmitirNotaDeCredito:
                await DecidirNotaDeCreditoAsync(conexion, transaccionCruda, idTenant, id, momento, ct);
                break;
            case EfectoFiscalDeAnulacion.LiquidarFacturaRechazada:
                await (facturacion ?? throw new InvalidOperationException(
                    "Anular una venta con la factura rechazada exige el servicio de facturación de ventas."))
                    .LiquidarFacturaRechazadaDeVentaAnuladaAsync(id, ct);
                break;
        }

        // stage-17-presupuestos-y-remitos, Slice 6 (design: Transactions — "ANULAR VENTA", decisión
        // 4/7, mutation targets 55/56/58): POSICIÓN 1.6 — inmediatamente DESPUÉS de MarcarAnuladoAsync
        // (paso 1) y ANTES de la auditoría (paso 1.5, preexistente) — nunca después del loop de stock
        // ni de cuenta corriente (design: "posición 2, nunca después de stock/clientes"). El `if` de
        // abajo es ESTRUCTURAL (mutation target 56): para una anulación ordinaria (`codigoTipoAnulado
        // != "TXR"`) esto es CERO statements extra — mismo criterio que la rama del snapshot de la
        // conversión (Slice 3, `if (plan.IdPresupuestoOrigen is { } ...)`). `codigoTipoAnulado` sale
        // del scalar subquery ensanchado de `MarcarAnuladoAsync` (mutation target 55) — nunca un
        // `SELECT` separado, que agregaría un statement extra a TODA anulación, no solo a la de un
        // TXR.
        if (codigoTipoAnulado == "TXR")
        {
            await EscriturasDeRemito.DesligarAsync(conexion, transaccionCruda, idTenant, id, momento, ct);
        }

        // 1.5. Auditoría (stage-14-auditoria-trazabilidad, Slice 3; spec auditoria-de-operaciones;
        // design call site 7) — MISMA transacción cruda, MISMA constante EstadoComprobante.Emitido
        // que ligó el WHERE del UPDATE de arriba, así que valor_anterior no puede divergir del
        // predicado que realmente lo autorizó. id_punto_venta sale del RETURNING recién leído,
        // nunca de comprobantePreLectura (AsNoTracking, tomado ANTES del UPDATE bajo otro filtro).
        // ServicioDeAuditoria se instancia local con los mismos db/reloj/contexto de este servicio
        // — el binding verify criterion de esta etapa restringe el diff de este archivo a las
        // líneas de EjecutarAnulacionAsync/MarcarAnuladoAsync, así que el constructor de
        // ServicioDeVentas (y VentasCheckoutTests, que lo instancia directo) queda intacto.
        var servicioDeAuditoriaAnulacion = new Ways.Application.Auditoria.ServicioDeAuditoria(db, reloj, contexto);
        var (valorAnteriorVentaAnulacion, valorNuevoVentaAnulacion) =
            Ways.Domain.Auditoria.PayloadDeAuditoria.AnulacionDeVenta(EstadoComprobante.Emitido, EstadoComprobante.Anulado);
        await servicioDeAuditoriaAnulacion.RegistrarAsync(
            conexion, transaccionCruda,
            new Ways.Domain.Auditoria.RegistroDeAuditoria(
                idTenant, idPuntoVentaAnulacion, Ways.Domain.Auditoria.AccionAuditada.VentaAnulacion, id,
                valorAnteriorVentaAnulacion, valorNuevoVentaAnulacion),
            ct);

        // 1.7. E7-S2: libera las aplicaciones de cobro del comprobante, sea el recibo o la venta, con una fila de
        // auditoría por cada una (id_entidad = el recibo). Corre con la fila del comprobante ya bloqueada por el UPDATE del
        // paso 1 y ANTES de stock y cuenta corriente; ServicioDeCobros toma el FOR UPDATE de los dos comprobantes antes de
        // tocar una aplicación, así que nunca espera una fila de aplicaciones_cobro que esta anulación tenga tomada.
        var liberadas = await Ways.Application.CuentaCorriente.EscriturasDeAplicacionesDeCobro.LiberarDelComprobanteAsync(
            conexion, transaccionCruda, idTenant, id, momento, ct);
        foreach (var liberada in liberadas)
        {
            var (anteriorDesaplicacion, nuevoDesaplicacion) = Ways.Domain.Auditoria.PayloadDeAuditoria.DesaplicacionDeCobro(
                liberada.IdAplicacion, liberada.IdComprobanteVenta, liberada.Importe, idComprobanteAnulado: id);
            await servicioDeAuditoriaAnulacion.RegistrarAsync(
                conexion, transaccionCruda,
                new Ways.Domain.Auditoria.RegistroDeAuditoria(
                    idTenant, liberada.IdPuntoVentaDelRecibo, Ways.Domain.Auditoria.AccionAuditada.CobroDesaplicacion,
                    liberada.IdComprobanteCobro, anteriorDesaplicacion, nuevoDesaplicacion),
                ct);
        }

        // 2. Movimientos de stock inversos — uno por cada movimiento ORIGINAL de motivo = venta
        // de este comprobante (nunca recalculado desde items: ver el doc-comment de
        // AnularAsync), escritos en el orden de locks de EscritorDeStock, el mismo del paso 5 de
        // EjecutarTransaccionAsync. `id_lote` viaja YA en el movimiento original — etapa 12, slice 8,
        // task 8.3: la reversa lo copia estructuralmente (design: "Exactness is structural, not
        // derived"), sin re-derivar desde items_comprobante_venta ni volver a resolver FEFO. La
        // reversa firma con la caja guardada en cada movimiento original y vuelve a su sucursal guardada, o
        // a la que la absorbió si se fusionó, nunca a la sucursal que el punto de venta tenga hoy.
        var movimientosOriginales = await db.MovimientosStock
            .Where(m => m.IdComprobanteVenta == id && m.Motivo == MotivoStock.Venta)
            .ToListAsync(ct);
        var sucursalDeReversa = await EscritorDeStock.ResolverSucursalesDeReversaAsync(
            conexion, transaccionCruda, movimientosOriginales.Select(m => m.IdPuntoVenta),
            movimientosOriginales.Select(m => m.IdSucursal), ct);

        await EscritorDeStock.AsentarAsync(
            conexion, transaccionCruda,
            movimientosOriginales.Select(original => new AsientoDeStock(
                idTenant, sucursalDeReversa[original.IdSucursal], original.IdPuntoVenta, original.IdArticulo, -original.Cantidad,
                MotivoStock.Anulacion, idEmpleado, momento)
            {
                IdLote = original.IdLote,
                IdComprobanteVenta = id
            }),
            ct);

        // 3. Contramovimiento de cuenta corriente — uno por cada consumo/pago ORIGINAL de este
        // comprobante (spec: consumo-cuenta-corriente / Anulación Produces A Contramovimiento;
        // pagos-a-cuenta / Anulación Reverses The Pago Movement; Movimiento Schema At Rest: "tipo
        // = ajuste-shaped inverse rows used as the anulación contramovimiento", nunca tipo =
        // consumo/pago). stage-7-cuenta-corriente (Slice 2, task 2.6, design decisión 5 — el
        // widening de 3 líneas): el filtro se abre a Pago (una RC solo puede producir un
        // movimiento Pago, nunca un Consumo, así que un comprobante siempre cae en una sola de
        // las dos ramas de abajo) y -consumo.Importe/-movimiento.Importe restaura la deuda sin
        // rama de signo (un Pago ya es negativo, así que su reversa da positiva sola).
        var movimientosCcOriginales = await db.MovimientosCuentaCorriente
            .Where(m => m.IdComprobanteVenta == id
                && (m.Tipo == TipoMovimientoCc.Consumo || m.Tipo == TipoMovimientoCc.Pago))
            .ToListAsync(ct);

        // stage-7-cuenta-corriente (Slice 3, task 3.13, judgment-day slice-2 finding, judge A):
        // el guard de abajo NO puede confiar en IdMovimientoActualizacion tal como lo trajo el
        // ToListAsync de arriba — esa lectura corre SIN lock, así que una reliquidación
        // concurrente podría comitear su marcador justo ENTRE esa lectura y el commit de esta
        // anulación, produciendo un estado irrepresentable ("revertido y reliquidado" a la vez).
        // El lock del cliente cierra la ventana: ServicioDeReliquidacion toma el MISMO lock
        // (SELECT ... FOR UPDATE) como el PRIMER statement de su transacción — si esta anulación
        // lo toma primero, la reliquidación concurrente queda bloqueada hasta que esta transacción
        // termine; si la reliquidación ya lo tenía, esta anulación espera acá y retoma el lock
        // DESPUÉS de su commit, así que el re-chequeo de abajo, ya bajo el lock, ve el marcador
        // recién comiteado y falla cerrado con el mismo 409. Todos los movimientos de un mismo
        // comprobante comparten el mismo cliente (un comprobante tiene un único IdCliente), así
        // que un solo lock alcanza para todo el foreach — orden total sin cambios (turnos_caja →
        // clientes → ledger): el guard de turno (paso 0, arriba) ya corrió antes que este lock.
        if (movimientosCcOriginales.Count > 0)
        {
            await BloquearClienteAsync(conexion, transaccionCruda, idTenant, movimientosCcOriginales[0].IdCliente, ct);
        }

        foreach (var movimiento in movimientosCcOriginales)
        {
            // Re-chequeo BAJO el lock recién tomado — nunca el valor materializado por el
            // ToListAsync sin lock de arriba, que es justamente la lectura vulnerable al TOCTOU
            // que este método cierra (spec: pagos-a-cuenta / Anulación Reverses The Pago Movement
            // no lo pide, pero el consumo reliquidado sí — cierra el leak de anular un consumo ya
            // cubierto por una reliquidación, que dejaría el delta de ActualizacionPrecios en el
            // aire sin el Consumo que lo originó).
            var idMovimientoActualizacion = await LeerMarcadorDeReliquidacionAsync(
                conexion, transaccionCruda, idTenant, movimiento.Id, ct);
            if (idMovimientoActualizacion is not null)
            {
                throw new ErrorDominio(
                    "consumo_reliquidado", "El consumo ya fue reliquidado; no se puede anular.", 409);
            }

            // Un Consumo siempre trae id_cobro (EjecutarTransaccionAsync paso 6 lo
            // setea siempre); un Pago (RC) nunca lo trae (RegistrarPagoAsync lo inserta con
            // id_cobro NULL, design decisión 1) — invariante de escritura por tipo,
            // forzarlo acá es defensa en profundidad, no un caso de negocio alcanzable.
            var idCobro = movimiento.Tipo == TipoMovimientoCc.Consumo
                ? movimiento.IdCobro
                    ?? throw new InvalidOperationException(
                        $"El movimiento de consumo {movimiento.Id} no tiene id_cobro — invariante de escritura violado.")
                : (int?)null;

            var nuevoSaldo = await EscriturasDeCuentaCorriente.ActualizarSaldoClienteAsync(
                conexion, transaccionCruda, idTenant, movimiento.IdCliente, -movimiento.Importe, ct);

            await EscriturasDeCuentaCorriente.InsertarMovimientoCcAsync(
                conexion, transaccionCruda, idTenant, movimiento.IdCliente, momento, movimiento.IdPuntoVenta, idEmpleado,
                TipoMovimientoCc.Ajuste, id, idCobro, -movimiento.Importe, nuevoSaldo, detalle: null, ct);
        }

        await transaccion.CommitAsync(ct);

        return await ObtenerAsync(id, ct);
    }

    /// <summary>409 <c>venta_con_devoluciones</c> si alguna nota de crédito EMITIDA tiene a la venta como origen. El espejo de una nota de
    /// crédito fiscal (<c>id_venta_origen</c>) se asocia a la factura, no a la venta, y no cuenta.</summary>
    private static async Task ExigirSinDevolucionesEmitidasAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idVenta, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT EXISTS (SELECT 1 FROM comprobantes_venta " +
            "WHERE id_comprobante_asociado = $1 AND id_tenant = $2 AND estado = $3 AND id_venta_origen IS NULL)";
        ParametrosDeComando.Agregar(comando, idVenta);
        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, EstadoComprobante.Emitido);

        if (await comando.ExecuteScalarAsync(ct) is true)
        {
            throw new ErrorDominio(
                "venta_con_devoluciones",
                "La venta tiene devoluciones emitidas: anulá primero las notas de crédito asociadas para poder anularla.",
                409);
        }
    }

    /// <summary>Los movimientos de stock de la venta, todos en una sola pasada de <see cref="EscritorDeStock"/>: las líneas de
    /// producto y, por cada línea de un artículo compuesto, lo que consume o repone de sus componentes (sumado por artículo
    /// y lote), que además queda guardado por línea.</summary>
    private async Task AsentarStockDeLaVentaAsync(
        DbConnection conexion, DbTransaction? transaccion, PlanDeVenta plan, int idComprobante,
        IReadOnlyList<ItemComprobanteVenta> itemsEntidad, CancellationToken ct)
    {
        var conArticulo = plan.Items
            .Select((item, indice) => (Item: item, Indice: indice))
            .Where(x => x.Item.IdArticulo is not null)
            .ToList();

        if (conArticulo.Count == 0)
        {
            return;
        }

        ConsumosDelDocumento compuestos;
        if (plan.Devolucion is { } devolucion)
        {
            var vendidas = devolucion.Vendidos.ToDictionary(v => v.IdItem, v => v.Cantidad);
            compuestos = await ConsumoDeCompuestos.ReponerAsync(
                db, conexion, transaccion, plan.IdTenant, plan.IdPuntoVenta, devolucion.IdTicket, idComprobante,
                [.. conArticulo
                    .Where(x => x.Item.IdItemDeOrigen is not null)
                    .Select(x => new LineaQueDevuelve(
                        x.Indice, x.Item.IdItemDeOrigen!.Value, -x.Item.Cantidad, vendidas[x.Item.IdItemDeOrigen.Value]))],
                plan.Momento, ct);
        }
        else
        {
            compuestos = await ConsumoDeCompuestos.ConsumirAsync(
                servicioDeLotes, conexion, transaccion, plan.IdTenant, plan.IdPuntoVenta,
                [.. conArticulo.Select(x => new LineaConArticulo(x.Indice, x.Item.IdArticulo!.Value, x.Item.Cantidad))],
                () => Task.FromResult(plan.LotesHabilitado), plan.Momento, ct);
        }

        if (compuestos.Consumos.Count > 0)
        {
            db.ItemsComprobanteVentaConsumos.AddRange(compuestos.Consumos.Select(c => new ItemComprobanteVentaConsumo
            {
                IdTenant = plan.IdTenant,
                IdItemComprobanteVenta = itemsEntidad[c.Indice].Id,
                IdArticulo = c.IdArticulo,
                IdLote = c.IdLote,
                Cantidad = c.Cantidad
            }));
            await db.SaveChangesAsync(ct);
        }

        var signo = plan.Devolucion is null ? -1m : 1m;
        var asientos = conArticulo
            .Where(x => x.Item.EsProducto && !compuestos.LineasCompuestas.Contains(x.Indice))
            .Select(x => (IdArticulo: x.Item.IdArticulo!.Value, x.Item.IdLote, Cantidad: -x.Item.Cantidad))
            .Concat(compuestos.Sumados().Select(c => (c.IdArticulo, c.IdLote, Cantidad: signo * c.Cantidad)))
            .Select(a => new AsientoDeStock(
                plan.IdTenant, compuestos.IdSucursal, plan.IdPuntoVenta, a.IdArticulo, a.Cantidad, MotivoStock.Venta,
                plan.IdEmpleado, plan.Momento)
            {
                IdLote = a.IdLote,
                IdComprobanteVenta = idComprobante
            });

        await EscritorDeStock.AsentarAsync(conexion, transaccion, asientos, ct);
    }

    /// <summary>Toma el <c>FOR UPDATE</c> del ticket de origen de una devolución y juzga, ya bajo ese lock, lo que pudo cambiar desde
    /// que se armó el plan: que el ticket siga emitido y sin factura fiscal aprobada o en trámite (el espejo de una factura nace
    /// con el lock de la venta, así que no puede aparecer mientras esta transacción lo tiene), y lo que las demás notas de crédito
    /// ya devolvieron. Lo ya devuelto se relee DESPUÉS del lock y se repite el reparto: si el pedido excede lo que queda, 409
    /// <c>devolucion_excede_lo_vendido</c>; si el reparto cambió (otra nota movió el consumo de los items), 409
    /// <c>devolucion_desactualizada</c> porque los importes del plan ya no son los que corresponden. Dos devoluciones del mismo ticket
    /// se serializan acá: la segunda ve lo que comiteó la primera. El ticket no se rastrea en EF (sin entidad que mutar): la
    /// lectura del estado y la del consumo son por proyección y ocurren después del lock.</summary>
    private async Task ExigirDevolucionVigenteBajoLockAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, DevolucionDelTicket devolucion, CancellationToken ct)
    {
        EstadoComprobante estado;
        ResultadoFiscal? resultadoDelTicket;
        bool decisionDebida;

        await using (var comando = conexion.CreateCommand())
        {
            comando.Transaction = transaccion;
            comando.CommandText =
                "SELECT estado::text, resultado_fiscal::text, facturacion_decidida_en IS NULL FROM comprobantes_venta " +
                "WHERE id_comprobante_venta = $1 AND id_tenant = $2 FOR UPDATE";
            ParametrosDeComando.Agregar(comando, devolucion.IdTicket);
            ParametrosDeComando.Agregar(comando, idTenant);

            await using var lector = await comando.ExecuteReaderAsync(ct);
            if (!await lector.ReadAsync(ct))
            {
                throw new ErrorDominio("comprobante_asociado_invalido", "El comprobante asociado no existe.", 404);
            }

            estado = lector.GetString(0) == "emitido" ? EstadoComprobante.Emitido : EstadoComprobante.Anulado;
            resultadoDelTicket = lector.IsDBNull(1) ? null : ResultadoFiscalDeTexto(lector.GetString(1));
            decisionDebida = lector.GetBoolean(2);
        }

        var resultadoDeLaFactura = await LeerResultadoDeLaFacturaAsync(conexion, transaccion, devolucion.IdTicket, ct);
        var decisionPendiente = decisionDebida || await HayDecisionDeFacturacionPendienteAsync(conexion, transaccion, devolucion.IdTicket, ct);
        ReglaDeDevoluciones.ExigirDevolvible(estado, [resultadoDelTicket, resultadoDeLaFactura], decisionPendiente);

        var yaDevueltas = await LectorDeDevolucionesDelTicket.LeerYaDevueltasAsync(db, devolucion.IdTicket, ct);
        var tramos = DevolucionDeTicket.Repartir(devolucion.Vendidos, yaDevueltas, devolucion.Lineas);

        if (!tramos.SelectMany(t => t).SequenceEqual(devolucion.Tramos.SelectMany(t => t)))
        {
            throw new ErrorDominio(
                "devolucion_desactualizada",
                "Otra devolución del mismo ticket cambió lo que queda por devolver mientras se emitía esta: volvé a intentarla.",
                409);
        }
    }

    /// <summary>¿Hay una decisión de facturar el ticket en <c>pendiente</c> (la de la factura, no la de una nota de crédito)? El espejo
    /// de esa factura se arma después con TODOS los items del ticket (<c>ServicioDeFacturacionDeVentas.CrearEspejoAsync</c>, que toma
    /// el lock de la venta y exige que siga emitida), así que lo ya devuelto quedaría facturado. Una decisión debida (marca en
    /// <c>NULL</c>) la cubre la columna del propio ticket.</summary>
    private static async Task<bool> HayDecisionDeFacturacionPendienteAsync(
        DbConnection conexion, DbTransaction? transaccion, int idVenta, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT EXISTS (SELECT 1 FROM facturaciones_de_venta WHERE id_comprobante_venta = $1 " +
            "AND id_facturacion_origen IS NULL AND estado = 'pendiente'::estado_facturacion_venta)";
        ParametrosDeComando.Agregar(comando, idVenta);

        return await comando.ExecuteScalarAsync(ct) is true;
    }

    private static ResultadoFiscal ResultadoFiscalDeTexto(string valor) => valor switch
    {
        "pendiente" => ResultadoFiscal.Pendiente,
        "aprobado" => ResultadoFiscal.Aprobado,
        "aprobado_con_observaciones" => ResultadoFiscal.AprobadoConObservaciones,
        "rechazado" => ResultadoFiscal.Rechazado,
        _ => throw new InvalidOperationException($"Resultado fiscal desconocido: {valor}.")
    };

    /// <summary>Bloquea y valida los cobros de Mercado Pago que nombran los pagos del plan (<see cref="EscriturasDeCobroMercadoPago"/>).
    /// Vacío, sin tocar la base, si ningún pago trae cobro. Un pago con cobro solo existe en una venta con número preasignado
    /// (<c>ReglaDeCobroEnVenta.ExigirFormaDelPago</c>), y ese número es el que el cobro tiene que traer.</summary>
    private static async Task<CobrosDeLaVenta> ReservarCobrosDeMercadoPagoAsync(
        DbConnection conexion, DbTransaction? transaccion, PlanDeVenta plan, long numero, CancellationToken ct)
    {
        var pedidos = plan.Pagos
            .Where(p => p.IdCobroMercadoPago is not null)
            .Select(p => (p.IdCobroMercadoPago!.Value, p.IdMedioPago, p.Importe))
            .ToList();

        var manuales = plan.Pagos
            .Select((p, indice) => (Pago: p, Indice: indice))
            .Where(x => x.Pago.AprobacionManualSinVerificar)
            .Select(x => new PagoManualPedido(x.Indice, x.Pago.IdMedioPago, x.Pago.Importe))
            .ToList();

        // Una aprobación manual no mira el cobro que el dispositivo no conoce, pero el servidor sí: bajo el lock de los cobros del número,
        // si el dinero ya entró por Mercado Pago la venta liga ese cobro en lugar de registrarlo dos veces, y cualquier otro cobro del
        // número queda en conflicto para auditarlo. Los explícitos y los del número se bloquean juntos, en un solo orden ascendente.
        IReadOnlyList<CobroDelNumero> delNumero = manuales.Count == 0
            ? []
            : await EscriturasDeCobroMercadoPago.LeerDelNumeroBloqueadoAsync(
                conexion, transaccion, plan.IdTenant, plan.IdPuntoVenta, numero, pedidos.Select(p => p.Item1).ToList(), ct);

        var reservados = pedidos.Count == 0
            ? new Dictionary<int, EscriturasDeCobroMercadoPago.CobroReservado>()
            : new Dictionary<int, EscriturasDeCobroMercadoPago.CobroReservado>(
                await EscriturasDeCobroMercadoPago.ReservarYValidarAsync(
                    conexion, transaccion, plan.IdTenant, plan.IdPuntoVenta, numero, pedidos, ct));

        if (manuales.Count == 0)
        {
            return new CobrosDeLaVenta(plan, reservados, [], []);
        }

        var resolucion = ReglaDeCobroEnVenta.ResolverAprobacionManual(delNumero, manuales, reservados.Keys.ToList());

        var planResuelto = plan;
        if (resolucion.IdCobroALigar is { } idCobro && resolucion.IndiceDelPagoALigar is { } indice)
        {
            reservados[idCobro] = new EscriturasDeCobroMercadoPago.CobroReservado(
                idCobro, delNumero.First(c => c.IdCobro == idCobro).IdPagoMercadoPago!);

            var pagos = plan.Pagos.ToList();
            pagos[indice] = pagos[indice] with { IdCobroMercadoPago = idCobro, AprobacionManualSinVerificar = false };
            planResuelto = plan with { Pagos = pagos };
        }

        return new CobrosDeLaVenta(
            planResuelto, reservados, resolucion.IdsEnConflicto,
            manuales.Select(m => (m.Indice, Ligado: m.Indice == resolucion.IndiceDelPagoALigar ? resolucion.IdCobroALigar : null)).ToList());
    }

    /// <summary>Los cobros de Mercado Pago de la venta ya resueltos: el plan (con la aprobación manual que ligó un cobro aprobado convertida
    /// en pago con cobro), los cobros reservados, los cobros del número en conflicto con una aprobación manual y cada aprobación manual
    /// pedida con el cobro que ligó, si ligó alguno.</summary>
    private sealed record CobrosDeLaVenta(
        PlanDeVenta Plan,
        IReadOnlyDictionary<int, EscriturasDeCobroMercadoPago.CobroReservado> Reservados,
        IReadOnlyList<int> IdsEnConflicto,
        IReadOnlyList<(int Indice, int? Ligado)> Manuales);

    /// <summary>Guard de turno (design decisión 4; Slice 5 task 5.3) — <c>FOR SHARE OF t</c>
    /// contra el turno del comprobante, ANTES del UPDATE atómico de <see cref="MarcarAnuladoAsync"/>:
    /// mismo criterio que <c>ServicioDeTurnos.ExigirTurnoAbiertoBajoLockAsync</c>, un
    /// <c>FOR SHARE</c> propio en vez de un <c>EXISTS</c> sin lock embebido en el WHERE del
    /// UPDATE. 0 filas (el join no matchea — comprobante con <c>id_turno_caja NULL</c>) deja
    /// pasar sin lanzar; <c>'cerrado'</c> lanza <c>409 turno_cerrado</c>; <c>'abierto'</c> deja
    /// pasar.</summary>
    private static async Task ExigirTurnoNoCerradoAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idComprobanteVenta, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT t.estado::text FROM turnos_caja t " +
            "JOIN comprobantes_venta c ON c.id_turno_caja = t.id_turno_caja AND c.id_tenant = t.id_tenant " +
            "WHERE c.id_comprobante_venta = $1 AND c.id_tenant = $2 " +
            "FOR SHARE OF t";

        ParametrosDeComando.Agregar(comando, idComprobanteVenta);
        ParametrosDeComando.Agregar(comando, idTenant);

        var estado = (string?)await comando.ExecuteScalarAsync(ct);
        if (estado == "cerrado")
        {
            throw new ErrorDominio("turno_cerrado", "El turno de este comprobante está cerrado.", 409);
        }
    }

    /// <summary>El resultado fiscal de la factura de la venta, o <c>null</c> si no tiene: el del espejo de la factura (el de una nota
    /// de crédito, con <c>id_comprobante_asociado</c>, no cuenta) o, sin espejo, <c>rechazado</c> si la decisión de la factura quedó
    /// rechazada, porque el espejo que ARCA rechaza se libera y no queda en pie. Una decisión pendiente sin espejo no es una
    /// factura: tampoco tiene resultado. Se lee con la venta bloqueada, que impide solo que nazca un espejo nuevo; las transiciones
    /// del espejo existente no toman ese lock, pero la única no terminal (<c>pendiente</c>) se rechaza al anular.</summary>
    private static async Task<ResultadoFiscal?> LeerResultadoDeLaFacturaAsync(
        DbConnection conexion, DbTransaction? transaccion, int idVenta, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT COALESCE(" +
            "(SELECT resultado_fiscal::text FROM comprobantes_venta WHERE id_venta_origen = $1 AND id_comprobante_asociado IS NULL), " +
            "(SELECT 'rechazado' FROM facturaciones_de_venta " +
            "WHERE id_comprobante_venta = $1 AND id_facturacion_origen IS NULL AND estado = 'rechazada'::estado_facturacion_venta))";

        ParametrosDeComando.Agregar(comando, idVenta);

        return (await comando.ExecuteScalarAsync(ct) as string) switch
        {
            null => null,
            "pendiente" => ResultadoFiscal.Pendiente,
            "aprobado" => ResultadoFiscal.Aprobado,
            "aprobado_con_observaciones" => ResultadoFiscal.AprobadoConObservaciones,
            "rechazado" => ResultadoFiscal.Rechazado,
            var otro => throw new InvalidOperationException($"Resultado fiscal desconocido: {otro}.")
        };
    }

    /// <summary>Inserta la decisión de la nota de crédito de la factura de la venta: <c>pendiente</c>, sin aportes (no mueve
    /// saldos), con la empresa, el motivo y el período de la decisión de la factura y enlazada a ella. La decisión de la factura
    /// se bloquea antes (orden de locks: la venta, ya bloqueada, y después la decisión). Un espejo aprobado sin decisión de
    /// factura no existe: es una invariante rota.</summary>
    private static async Task DecidirNotaDeCreditoAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idVenta, DateTimeOffset momento, CancellationToken ct)
    {
        int idDecision;
        int idEmpresa;
        string motivo;
        DateOnly periodo;
        await using (var lectura = conexion.CreateCommand())
        {
            lectura.Transaction = transaccion;
            lectura.CommandText =
                "SELECT id_facturacion_venta, id_empresa, motivo::text, periodo FROM facturaciones_de_venta " +
                "WHERE id_comprobante_venta = $1 AND id_facturacion_origen IS NULL FOR UPDATE";
            ParametrosDeComando.Agregar(lectura, idVenta);

            await using var lector = await lectura.ExecuteReaderAsync(ct);
            if (!await lector.ReadAsync(ct))
            {
                throw new InvalidOperationException(
                    $"La venta {idVenta} tiene el espejo de su factura aprobado y ninguna decisión de facturar.");
            }

            idDecision = lector.GetInt32(0);
            idEmpresa = lector.GetInt32(1);
            motivo = lector.GetString(2);
            periodo = lector.GetFieldValue<DateOnly>(3);
        }

        await using var insercion = conexion.CreateCommand();
        insercion.Transaction = transaccion;
        insercion.CommandText =
            "INSERT INTO facturaciones_de_venta (id_tenant, id_empresa, id_comprobante_venta, motivo, estado, aportes, " +
            "periodo, intentos, id_facturacion_origen, created_at, updated_at) " +
            "VALUES ($1, $2, $3, $4::motivo_facturacion, 'pendiente'::estado_facturacion_venta, '[]'::jsonb, $5, 0, $6, $7, $7)";
        ParametrosDeComando.Agregar(insercion, idTenant);
        ParametrosDeComando.Agregar(insercion, idEmpresa);
        ParametrosDeComando.Agregar(insercion, idVenta);
        ParametrosDeComando.Agregar(insercion, motivo);
        ParametrosDeComando.Agregar(insercion, periodo);
        ParametrosDeComando.Agregar(insercion, idDecision);
        ParametrosDeComando.Agregar(insercion, momento);
        await insercion.ExecuteNonQueryAsync(ct);
    }

    /// <summary>task 3.13: lock del cliente ANTES de re-chequear el marcador de reliquidación de
    /// cada movimiento — mismo criterio "lock primero, decide después" que design decisión 4
    /// (<c>ServicioDeReliquidacion</c>, paso 1, el mismo <c>SELECT ... FOR UPDATE</c>).</summary>
    private static async Task BloquearClienteAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idCliente, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText = "SELECT 1 FROM clientes WHERE id_cliente = $1 AND id_tenant = $2 FOR UPDATE";

        ParametrosDeComando.Agregar(comando, idCliente);
        ParametrosDeComando.Agregar(comando, idTenant);

        await comando.ExecuteScalarAsync(ct);
    }

    /// <summary>task 3.13: re-lee <c>id_movimiento_actualizacion</c> directo de la base, bajo el
    /// lock del cliente ya tomado por <see cref="BloquearClienteAsync"/> — nunca el valor
    /// materializado por el <c>ToListAsync</c> sin lock de <see cref="EjecutarAnulacionAsync"/>,
    /// que es la lectura vulnerable al TOCTOU que este método cierra.</summary>
    private static async Task<int?> LeerMarcadorDeReliquidacionAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idMovimiento, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "SELECT id_movimiento_actualizacion FROM movimientos_cuenta_corriente " +
            "WHERE id_movimiento = $1 AND id_tenant = $2";

        ParametrosDeComando.Agregar(comando, idMovimiento);
        ParametrosDeComando.Agregar(comando, idTenant);

        var resultado = await comando.ExecuteScalarAsync(ct);
        return resultado is null or DBNull ? null : Convert.ToInt32(resultado);
    }

    /// <summary>Único UPDATE atómico de la transición de estado — ver el doc-comment de
    /// <see cref="EjecutarAnulacionAsync"/> sobre por qué esto alcanza para serializar dos
    /// anulaciones concurrentes sin ningún lock explícito. stage-14-auditoria-trazabilidad, Slice
    /// 3 (design decisión 8, precedente exacto <c>ServicioDeTurnos.MarcarCerradoAsync</c>):
    /// <c>RETURNING id_punto_venta</c> en vez de <c>id_comprobante_venta</c> — el mismo lock que
    /// ya decide "¿pasó la transición?" contesta también "¿en qué PV?", sin una lectura extra ni
    /// confiar en el pre-read <c>AsNoTracking()</c>.
    ///
    /// stage-17-presupuestos-y-remitos, Slice 6 (design decisión 7, mutation target 55):
    /// <c>RETURNING</c> ensanchado con un SUBQUERY ESCALAR — <c>(SELECT t.codigo FROM
    /// tipos_comprobante t WHERE t.id_tipo_comprobante = comprobantes_venta.id_tipo_comprobante)</c>,
    /// nunca una columna nueva — el mismo <c>UPDATE</c> guardado que ya decide la transición
    /// también contesta "¿de qué tipo es?", sin un <c>SELECT</c> separado que agregaría un
    /// statement extra a TODA anulación (no solo a la de un <c>TXR</c>). El llamador usa
    /// <c>codigoTipo</c> para el guard estructural de la posición 1.6 (¿hay que desligar
    /// remitos?).</summary>
    private static async Task<(int IdPuntoVenta, string CodigoTipo)?> MarcarAnuladoAsync(
        DbConnection conexion, DbTransaction? transaccion, int idTenant, int idComprobanteVenta, CancellationToken ct)
    {
        await using var comando = conexion.CreateCommand();
        comando.Transaction = transaccion;
        comando.CommandText =
            "UPDATE comprobantes_venta SET estado = $1 " +
            "WHERE id_comprobante_venta = $2 AND id_tenant = $3 AND estado = $4 " +
            "RETURNING id_punto_venta, " +
            "(SELECT t.codigo FROM tipos_comprobante t WHERE t.id_tipo_comprobante = comprobantes_venta.id_tipo_comprobante)";

        ParametrosDeComando.Agregar(comando, EstadoComprobante.Anulado);
        ParametrosDeComando.Agregar(comando, idComprobanteVenta);
        ParametrosDeComando.Agregar(comando, idTenant);
        ParametrosDeComando.Agregar(comando, EstadoComprobante.Emitido);

        await using var lector = await comando.ExecuteReaderAsync(ct);
        if (!await lector.ReadAsync(ct))
        {
            return null;
        }

        return (lector.GetInt32(0), lector.GetString(1));
    }

    // ---- La transacción (design: The Sale Transaction, orden de statements pineado) ----------

    private async Task<ComprobanteEmitido> EjecutarTransaccionAsync(PlanDeVenta plan, long numero, CancellationToken ct)
    {
        await using var transaccion = await db.Database.BeginTransactionAsync(ct);

        // 0. Turno — re-chequeo bajo FOR SHARE, PRIMER statement (design decisiones 1 y 11;
        // Slice 5 task 5.2): el turno ya vino resuelto como abierto arriba, ANTES de esta
        // transacción — sin este re-chequeo, una venta concurrente a un cierre podría comitear
        // dentro de un turno cuyo arqueo YA se derivó. Reusa
        // ServicioDeTurnos.ExigirTurnoAbiertoBajoLockAsync tal cual (mismo criterio que
        // ServicioDePagos.InsertarPagoAsync) — el IWaysDbContext es el mismo por scope de DI,
        // así que ve esta misma transacción recién abierta.
        await servicioDeTurnos.ExigirTurnoAbiertoBajoLockAsync(plan.IdTurnoCaja, ct);

        // stage-17-presupuestos-y-remitos, Slice 3 (design decisión 6): conexión/transacción
        // cruda obtenidas ACÁ — antes de esta slice se obtenían recién antes del paso 5 (stock);
        // el paso 1.5 de abajo las necesita ANTES del INSERT del comprobante. El cuerpo de los
        // pasos 5/6 más abajo queda byte-idéntico, solo reusa estas mismas variables en vez de
        // redeclararlas.
        var conexion = await ObtenerConexionAbiertaAsync(ct);
        var transaccionCruda = db.Database.CurrentTransaction?.GetDbTransaction();

        // 0.5. Devolución (solo en una nota de crédito): FOR UPDATE del ticket de origen, SEGUNDO lock de la transacción —
        // después del turno, antes que cualquier fila de la propia nota—. Es el mismo orden que la anulación (turno y después
        // el comprobante), y serializa a las devoluciones del mismo ticket entre sí y con su anulación y su facturación. Bajo
        // ese lock se re-juzga el ticket (que siga emitido y sin factura fiscal) y lo ya devuelto por las demás notas.
        if (plan.Devolucion is { } devolucionDelPlan)
        {
            await ExigirDevolucionVigenteBajoLockAsync(conexion, transaccionCruda, plan.IdTenant, devolucionDelPlan, ct);
        }

        // 1.5. Conversión de presupuesto (design decisión 6) — POSICIÓN 1.5, entre el turno (paso
        // 0) y el INSERT del comprobante (paso 2). Honestidad documental (judgment-day slice-3,
        // juez B, targets 34/35 — re-documentado): la POSICIÓN no es lo que garantiza que el
        // perdedor de una carrera de conversión no escriba nada — el juez movió este bloque a
        // justo antes del COMMIT ("pre-commit") y la suite completa, incluida la carrera
        // convertir×convertir bajo interceptor, siguió en verde. Lo que realmente lo garantiza es
        // la ATOMICIDAD de la transacción (si el UPDATE guardado de abajo devuelve 0 filas, el
        // throw revierte TODO lo que esta transacción ya escribió, sin importar en qué línea esté
        // el throw) más el índice único parcial ux_comprobantes_venta_presupuesto_origen (backstop
        // de base de datos contra dos comprobantes ligados al mismo presupuesto). La posición 1.5
        // es FAIL-FAST DEFENSIVO — ahorra materializar items/stock/cuenta corriente y el tiempo de
        // lock que esas escrituras tomarían, para una conversión que de todos modos va a fallar —
        // nunca una cuestión de correctitud. ServicioDeVentasPosicionDeConversionTests.cs (source
        // de texto, mismo criterio que EscriturasDeOrdenDeCompraLockOrderTests) pinea esta posición
        // por su motivo real, sin afirmar una correctitud que la posición no otorga. Para una venta
        // común (idPresupuestoOrigen null), esto sigue siendo CERO statements extra — guard
        // ESTRUCTURAL del `if` de abajo (nunca el conteo de 16 consultas de ContadorDeComandos, que
        // es ciego a SQL crudo vía ExecuteScalarAsync: ver el doc-comment de
        // ServicioDeVentasConversionTests.UnaVentaComunSigueEmitiendoDieciseisConsultasConLaRamaDelSnapshotPresente
        // y ServicioDeVentasPosicionDeConversionTests.LaLlamadaAMarcarConvertidoAsyncNuncaOcurreFueraDelGuardNuloDeIdPresupuestoOrigen).
        if (plan.IdPresupuestoOrigen is { } idPresupuestoOrigenDelPlan)
        {
            var convertido = await EscriturasDePresupuesto.MarcarConvertidoAsync(
                conexion, transaccionCruda, plan.IdTenant, idPresupuestoOrigenDelPlan, plan.IdPuntoVenta,
                plan.HoyDelPuntoVenta!.Value, plan.Momento, ct);

            if (!convertido)
            {
                // 0 filas: reclasifica bajo FOR UPDATE en la causa precisa (404/409/400) — nunca
                // sigue de largo hacia el INSERT del comprobante.
                await EscriturasDePresupuesto.ExigirCausaDelRechazoAsync(
                    conexion, transaccionCruda, plan.IdTenant, idPresupuestoOrigenDelPlan, plan.IdPuntoVenta,
                    plan.HoyDelPuntoVenta!.Value, ct);
            }
        }

        // 1. Numeración — YA reservada y comprometida por AsignarNumeroComprometidoAsync, en su
        // propia transacción (ver el comentario de EmitirAsync). Esta transacción arranca
        // directo en el paso 2: el número que recibe como parámetro es un dato de solo lectura
        // acá, nunca se vuelve a pedir.
        //
        // 1.6. Cobros de Mercado Pago (E3-T2): FOR UPDATE de cada cobro y su única lectura, bajo ese lock, ANTES del INSERT del
        // comprobante (fail-fast: una venta que va a fallar no escribe nada, y de todos modos la atomicidad la revierte). Dos ventas del
        // mismo cobro se serializan acá; la segunda lo ve ligado y responde cobro_mercadopago_ya_usado. Sin pagos con cobro son CERO
        // statements extra.
        var cobrosResueltos = await ReservarCobrosDeMercadoPagoAsync(conexion, transaccionCruda, plan, numero, ct);
        plan = cobrosResueltos.Plan;
        var cobrosDeMercadoPago = cobrosResueltos.Reservados;

        // 2. Comprobante.
        var comprobante = new ComprobanteVenta
        {
            IdTipoComprobante = plan.IdTipoComprobante,
            Numero = numero,
            Fecha = plan.Momento,
            IdPuntoVenta = plan.IdPuntoVenta,
            IdTurnoCaja = plan.IdTurnoCaja,
            IdEmpleado = plan.IdEmpleado,
            IdCliente = plan.IdCliente,
            IdComprobanteAsociado = plan.IdComprobanteAsociado,
            IdPresupuestoOrigen = plan.IdPresupuestoOrigen,
            Subtotal = plan.Subtotal,
            DescuentoTotal = plan.DescuentoTotal,
            DescuentoManualTotal = plan.DescuentoManualTotal,
            RecargoManualTotal = plan.RecargoManualTotal,
            AjustePorPisoTotal = plan.AjustePorPisoTotal,
            Total = plan.Total,
            DireccionEntrega = plan.DireccionEntrega,
            Observaciones = plan.Observaciones,
            FacturaForzada = plan.ForzarFactura,
            Estado = EstadoComprobante.Emitido,
            CreatedAt = plan.Momento,
            UpdatedAt = plan.Momento
        };
        db.ComprobantesVenta.Add(comprobante);
        await db.SaveChangesAsync(ct);

        if (cobrosDeMercadoPago.Count > 0)
        {
            await EscriturasDeCobroMercadoPago.LigarAsync(
                conexion, transaccionCruda, plan.IdTenant, comprobante.Id, cobrosDeMercadoPago.Keys, plan.Momento, ct);
        }

        // 3 + 4. Items y pagos, en un único SaveChanges (sin FK entre ellos, así que el orden
        // relativo entre las dos tablas no importa acá — solo necesitaban el Id del
        // comprobante, ya generado arriba).
        var orden = 1;
        var itemsEntidad = plan.Items
            .Select(i => new ItemComprobanteVenta
            {
                IdComprobanteVenta = comprobante.Id,
                Orden = orden++,
                IdArticulo = i.IdArticulo,
                Descripcion = i.Descripcion,
                CodigoBarra = i.CodigoBarra,
                IdArea = i.IdArea,
                IdListaPrecio = i.IdListaPrecio,
                IdOferta = i.IdOferta,
                IdCombo = i.IdCombo,
                IdAlicuotaIva = i.IdAlicuotaIva,
                PorcentajeIva = i.PorcentajeIva,
                Cantidad = i.Cantidad,
                PrecioUnitario = i.PrecioUnitario,
                Descuento = i.Descuento,
                AjusteManualPorcentaje = i.AjusteManualPorcentaje,
                AjusteManual = i.AjusteManual,
                AjustePorPiso = i.AjustePorPiso,
                Total = i.Total,
                CostoUnitario = i.CostoUnitario,
                // Etapa 12, slice 8, task 8.2 (design: "Item snapshot"): congelado desde el plan
                // FEFO ya resuelto en la fase de decisión (Slice 7) — nunca re-derivado, legal
                // bajo "Snapshot Immutability of Items" porque se agrega AL snapshot y no existe
                // endpoint de edición.
                IdLote = i.IdLote,
                PorImporte = i.PorImporte,
                IdItemComprobanteVentaOrigen = i.IdItemDeOrigen,
                CreatedAt = plan.Momento,
                UpdatedAt = plan.Momento
            })
            .ToList();
        db.ItemsComprobanteVenta.AddRange(itemsEntidad);

        var pagosEntidad = plan.Pagos
            .Select(p => new Cobro
            {
                IdComprobanteVenta = comprobante.Id,
                IdMedioPago = p.IdMedioPago,
                Importe = p.Importe,
                Referencia = p.IdCobroMercadoPago is { } idCobro ? cobrosDeMercadoPago[idCobro].IdPagoMercadoPago : p.Referencia,
                Vuelto = p.Vuelto,
                IdCobroMercadoPago = p.IdCobroMercadoPago,
                VerificacionMercadoPago = VerificacionDePagoMercadoPago.Resolver(p.IdCobroMercadoPago, p.AprobacionManualSinVerificar),
                CreatedAt = plan.Momento,
                UpdatedAt = plan.Momento
            })
            .ToList();
        db.Cobros.AddRange(pagosEntidad);

        await db.SaveChangesAsync(ct);

        // 4.4. E5: rastro de cada aprobación manual de Mercado Pago (quién, cuánto, con qué referencia y desde qué dispositivo) y del
        // choque con un cobro del mismo número. Nunca un bloqueo: la venta ya se cobró en el dispositivo.
        foreach (var (indice, ligado) in cobrosResueltos.Manuales)
        {
            var pago = plan.Pagos[indice];
            await servicioDeAuditoria.RegistrarAsync(
                conexion, transaccionCruda,
                new RegistroDeAuditoria(
                    plan.IdTenant, plan.IdPuntoVenta, AccionAuditada.VentaAprobacionManualMercadoPago, comprobante.Id,
                    valorAnterior: null,
                    valorNuevo: new Dictionary<string, object?>
                    {
                        ["numero_visible"] = NumeroDeComprobante.Formatear(comprobante.IdPuntoVenta, comprobante.Numero),
                        ["id_medio_pago"] = pago.IdMedioPago,
                        ["importe"] = pago.Importe,
                        ["referencia"] = pago.Referencia,
                        ["id_dispositivo"] = contexto.IdDispositivo,
                        ["id_cobro_mercadopago_ligado"] = ligado
                    }),
                ct);
        }

        if (cobrosResueltos.IdsEnConflicto.Count > 0)
        {
            await servicioDeAuditoria.RegistrarAsync(
                conexion, transaccionCruda,
                new RegistroDeAuditoria(
                    plan.IdTenant, plan.IdPuntoVenta, AccionAuditada.VentaMercadoPagoDobleCobro, comprobante.Id,
                    valorAnterior: null,
                    valorNuevo: new Dictionary<string, object?>
                    {
                        ["numero_visible"] = NumeroDeComprobante.Formatear(comprobante.IdPuntoVenta, comprobante.Numero),
                        ["ids_cobro_mercadopago"] = cobrosResueltos.IdsEnConflicto.ToList(),
                        ["id_dispositivo"] = contexto.IdDispositivo
                    }),
                ct);
        }

        // 4.5. stage-pos-venta-offline-backend: rastro auditable (nunca un bloqueo, nunca una
        // recomputación silenciosa del comprobante) de cada línea offline cuyo precio congelado
        // no coincide con lo que ResolverAsync hubiera cobrado HOY — ver
        // MaterializarItems/CalculadorDeTotales.NetoDeLinea. Decisión explícita (docs/10 §9.2, ítem cerrado por esta
        // etapa): auditoria en vez de una columna nueva en items_comprobante_venta — cero DB
        // CHANGE GATE, reusa el writer/lector ya existentes (GET /api/auditoria), y "warning,
        // nunca bloqueo" es exactamente el criterio que ya tiene ItemComprobanteVenta.LoteVencido.
        // UNA fila por comprobante (nunca una por línea): valor_nuevo.items lleva la lista
        // completa de líneas afectadas.
        var lineasDiscrepantes = plan.Items
            .Where(i => i.PrecioDiscrepante || i.ComboDelDispositivo is { Inexistente: true })
            .ToList();
        if (lineasDiscrepantes.Count > 0)
        {
            var payload = new Dictionary<string, object?>
            {
                ["numero_comprobante"] = comprobante.Numero,
                ["numero_visible"] = NumeroDeComprobante.Formatear(comprobante.IdPuntoVenta, comprobante.Numero),
                ["items"] = lineasDiscrepantes
                    .Select(i => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
                    {
                        ["id_articulo"] = i.IdArticulo,
                        ["cantidad"] = i.Cantidad,
                        ["precio_cobrado"] = i.PrecioUnitario,
                        ["descuento_cobrado"] = i.Descuento,
                        ["ajuste_manual_porcentaje"] = i.AjusteManualPorcentaje,
                        ["ajuste_manual"] = i.AjusteManual,
                        ["ajuste_por_piso"] = i.AjustePorPiso,
                        ["total_cobrado"] = i.Total,
                        ["precio_esperado"] = i.PrecioEsperado,
                        ["descuento_esperado"] = i.DescuentoEsperado,
                        ["combo_cobrado"] = ProyectarComboAuditado(i.ComboDelDispositivo),
                        ["combo_esperado"] = ProyectarComboAuditado(i.ComboEsperado)
                    })
                    .ToList()
            };

            await servicioDeAuditoria.RegistrarAsync(
                conexion, transaccionCruda,
                new RegistroDeAuditoria(
                    plan.IdTenant, plan.IdPuntoVenta, AccionAuditada.VentaDiscrepanciaDePrecio, comprobante.Id,
                    valorAnterior: null, valorNuevo: payload),
                ct);
        }

        // 5. Stock — ORDEN ASCENDENTE por (id_sucursal, id_articulo, id_lote NULLS FIRST), el de
        // EscritorDeStock.EnOrdenDeLocks (design decisión 2/8/9, no negociable): cada upsert toma su
        // propio row lock de forma implícita, así que dos ventas que comparten artículos/lotes en
        // orden distinto se deadlockearían sin este orden total. Un artículo con
        // EsProducto = false es un servicio (doc 10 §3: "false = servicio: no toca stock") — se
        // salta ENTERO, ni movimiento ni upsert, en vez de escribir un movimiento sin sentido para
        // algo que nunca tuvo una fila en stock. La línea de concepto libre del envío (sin artículo) cae en el mismo
        // filtro: EsProducto = false. El upsert agregado (`stock`, id_lote NULL) corre
        // SIEMPRE, primero; el upsert de `stock_lotes` solo cuando el item resolvió un lote.
        // El stock es de la sucursal de la caja, resuelta acá, dentro de la transacción; EscritorDeStock aplica el orden.
        // Una línea de un artículo compuesto no mueve su propio stock: mueve el de sus componentes. Corre después de
        // insertar los items, cuyas FK ya bloquearon las filas de articulos (ver ConsumoDeCompuestos).
        await AsentarStockDeLaVentaAsync(conexion, transaccionCruda, plan, comprobante.Id, itemsEntidad, ct);

        // 6. Cuenta corriente — un pago por vez, en el orden pedido (raw ADO: un
        // `cliente.Saldo += x` trackeado por EF duplicaría el incremento en un reintento, ver
        // el Retry contract de design).
        decimal? saldoAntesDeLaVenta = null;
        decimal? saldoDespuesDeLaVenta = null;
        for (var i = 0; i < plan.Pagos.Count; i++)
        {
            var pago = plan.Pagos[i];
            if (pago.Comportamiento != ComportamientoMedioPago.CuentaCorriente)
            {
                continue;
            }

            var nuevoSaldo = await EscriturasDeCuentaCorriente.ActualizarSaldoClienteAsync(
                conexion, transaccionCruda, plan.IdTenant, plan.IdCliente, pago.Importe, ct);

            // Los saldos del rastro salen del propio UPDATE ... RETURNING bajo su lock de fila,
            // nunca del cliente leído antes de la transacción.
            saldoAntesDeLaVenta ??= nuevoSaldo - pago.Importe;
            saldoDespuesDeLaVenta = nuevoSaldo;

            if (!plan.LimiteDeCreditoNoValidado && !plan.ClienteCreditoIlimitado && nuevoSaldo > plan.ClienteLimiteCredito)
            {
                // Backstop de concurrencia (spec: Credit-Limit Evaluation) — el pre-chequeo de
                // ValidadorDePagos ya corrió AFUERA de esta transacción contra el saldo de ese
                // momento; esto atrapa una venta concurrente del MISMO cliente que subió el
                // saldo entre el pre-chequeo y este commit (test 4.10).
                throw new ErrorDominio("limite_credito_excedido", "El pago supera el límite de crédito del cliente.", 400);
            }

            await EscriturasDeCuentaCorriente.InsertarMovimientoCcAsync(
                conexion, transaccionCruda, plan.IdTenant, plan.IdCliente, plan.Momento, plan.IdPuntoVenta,
                plan.IdEmpleado, TipoMovimientoCc.Consumo, comprobante.Id, pagosEntidad[i].Id, pago.Importe, nuevoSaldo,
                detalle: null, ct);
        }

        // Venta offline registrada sin validar el límite: nunca se rechaza, pero si el saldo
        // resultante lo supera queda el rastro para la administración. Se escribe en esta misma
        // transacción, así que un intento revertido no deja fila y el reintento la vuelve a armar
        // de cero desde el plan.
        if (plan.LimiteDeCreditoNoValidado
            && !plan.ClienteCreditoIlimitado
            && saldoDespuesDeLaVenta is { } saldoFinal
            && saldoFinal > plan.ClienteLimiteCredito)
        {
            var payload = new Dictionary<string, object?>
            {
                ["numero_comprobante"] = comprobante.Numero,
                ["numero_visible"] = NumeroDeComprobante.Formatear(comprobante.IdPuntoVenta, comprobante.Numero),
                ["id_cliente"] = plan.IdCliente,
                ["saldo_anterior"] = saldoAntesDeLaVenta,
                ["saldo_nuevo"] = saldoFinal,
                ["limite_credito"] = plan.ClienteLimiteCredito
            };

            await servicioDeAuditoria.RegistrarAsync(
                conexion, transaccionCruda,
                new RegistroDeAuditoria(
                    plan.IdTenant, plan.IdPuntoVenta, AccionAuditada.VentaExcedioLimiteSinValidar, comprobante.Id,
                    valorAnterior: null, valorNuevo: payload),
                ct);
        }

        // 7. Recibo del excedente: después del paso 6, así el orden de locks sigue siendo turno, comprobantes, cliente. Sin
        // aplicaciones, como un pago a cuenta sin ventas elegidas.
        PagoACuentaEmitido? pagoACuentaEmitido = null;
        if (plan.PagoACuenta is { } pagoACuenta)
        {
            var recibo = new ReciboAEscribir(
                plan.IdTenant, plan.IdEmpleado, plan.Momento, pagoACuenta.IdTipoComprobante, pagoACuenta.Numero,
                plan.IdPuntoVenta, plan.IdTurnoCaja, plan.IdCliente, pagoACuenta.ImporteAplicado, pagoACuenta.Observaciones);
            var (reciboEmitido, _) = await EscriturasDeRecibo.InsertarAsync(db, recibo, pagoACuenta.Pagos, pagoACuenta.MedioPorId, ct);
            await EscriturasDeRecibo.AcreditarAsync(conexion, transaccionCruda, recibo, reciboEmitido.Id, ct);

            pagoACuentaEmitido = new PagoACuentaEmitido(
                reciboEmitido.Id, NumeroDeComprobante.Formatear(reciboEmitido.IdPuntoVenta, reciboEmitido.Numero),
                pagoACuenta.ImporteAplicado);
        }

        await transaccion.CommitAsync(ct);

        return Proyectar(comprobante, itemsEntidad, pagosEntidad, plan.Items) with { PagoACuenta = pagoACuentaEmitido };
    }

    // ---- Resolución de datos, fuera de la transacción ----------------------------------------

    private async Task<TipoComprobante> ResolverTipoRcAsync(CancellationToken ct) =>
        await db.TiposComprobante.FirstOrDefaultAsync(t => t.Codigo == "RC", ct)
            ?? throw new InvalidOperationException("El tenant actual no tiene el tipo de comprobante RC sembrado.");

    private async Task<TipoComprobante> ResolverTipoComprobanteAsync(string codigo, CancellationToken ct)
    {
        var tipo = await db.TiposComprobante.FirstOrDefaultAsync(t => t.Codigo == codigo, ct);

        // El POS solo emite tipos de venta no fiscales (TX/NCX, design: "neither of which is
        // fiscal") — un código de factura/nota real (fiscal) queda afuera de este camino a
        // propósito, no solo por no existir el flujo de facturación electrónica todavía.
        // stage-17-presupuestos-y-remitos, Slice 3 (design decisión 1, net 2 — la segunda red,
        // independiente de la desactivación del catálogo/data statement 1): incondicional sobre
        // afecta_stock, nunca condicionado a si la solicitud trae líneas de producto — un PRE
        // itemless (o cualquier otro tipo activo con afecta_stock=false, incluso fuera de banda)
        // ya no puede colarse por este resolver. RC nunca pasa por acá (tiene su propio
        // ResolverTipoRcAsync, ServicioDeCuentaCorriente.cs).
        if (tipo is null || !tipo.Activo || tipo.Clase != ClaseComprobante.Venta || tipo.EsFiscal || !tipo.AfectaStock)
        {
            throw new ErrorDominio(
                "tipo_comprobante_invalido", $"'{codigo}' no es un tipo de comprobante válido para el POS.", 400);
        }

        return tipo;
    }

    /// <summary>stage-pos-reserva-de-numeracion (DB CHANGE GATE aprobado): el número YA está
    /// comprometido — el bloque que lo contiene avanzó <c>numeraciones_comprobante</c> al
    /// reservarse (<c>ServicioDeReservasDeNumeracion</c>). Acá solo se verifica PERTENENCIA,
    /// nunca se vuelve a tocar el contador. 409, no 400: el número está bien formado, lo que
    /// falta es CUALQUIER reserva de este dispositivo/punto de venta/tipo que lo haya contenido.
    ///
    /// judgment-day (CRITICAL, ronda 1): a propósito NO exige <c>AbandonadaAt IS NULL</c> — ver el
    /// doc-comment de <see cref="AsignadorDeNumeroComprobante.ReservarBloqueAsync"/>. Abandonar un
    /// bloque gobierna de qué bloque este dispositivo puede sacar números NUEVOS, nunca cuáles
    /// acepta el servidor: un número que en verdad se reservó para este dispositivo sigue siendo
    /// suyo aunque esa reserva ya no esté vigente, porque el ticket físico ya pudo haber quedado
    /// en manos del cliente antes de que el bloque se abandonara. Las otras tres cláusulas
    /// (dispositivo, punto de venta, tipo) SÍ siguen siendo de aislamiento — no las toca este
    /// cambio (ver los tests de <c>ReservaDeNumeracionEndpointsTests</c> que aíslan cada una).
    ///
    /// judgment-day (WARNING, ronda 1, juez B): esta es una LECTURA SIN LOCK que corre ANTES de
    /// abrir ninguna transacción de escritura y nunca se re-chequea al momento del INSERT — no es
    /// una verificación atómica con la emisión. Eso ya no es una carrera peligrosa: como
    /// abandonar un bloque no invalida ningún número (párrafo anterior), no hay ningún estado que
    /// pueda cambiar entre esta lectura y el INSERT que vuelva incorrecto el resultado ya leído.
    /// El doble uso del número lo previene <c>ux_comprobantes_venta_numero</c> más la guarda de
    /// idempotencia (<see cref="BuscarPorNumeroComprometidoAsync"/>), no este chequeo.</summary>
    private async Task<long> ExigirNumeroPreasignadoPropioAsync(
        long numero, int idPuntoVenta, string codigoTipoComprobante, CancellationToken ct)
    {
        var idDispositivo = contexto.IdDispositivo
            // El guard temprano de EmitirAsync ya lo garantiza (400 numero_preasignado_no_admitido
            // para un actor sin claim de dispositivo) — defensa en profundidad, mismo criterio
            // que ExigirTenantDeLaSesion.
            ?? throw new InvalidOperationException(
                $"{nameof(ExigirNumeroPreasignadoPropioAsync)} requiere un actor de dispositivo.");

        var esPropio = await db.ReservasNumeracion.AnyAsync(
            r => r.IdDispositivo == idDispositivo
                && r.IdPuntoVenta == idPuntoVenta
                && r.TipoComprobante == codigoTipoComprobante
                && numero >= r.Desde
                && numero <= r.Hasta,
            ct);

        if (!esPropio)
        {
            throw new ErrorDominio(
                "numero_preasignado_no_reservado",
                $"El número {numero} no pertenece a ninguna reserva de este dispositivo.",
                409);
        }

        return numero;
    }

    private async Task<PuntoVenta> ResolverPuntoVentaAsync(int idPuntoVenta, CancellationToken ct)
    {
        var puntoVenta = await db.PuntosVenta.FirstOrDefaultAsync(pv => pv.Id == idPuntoVenta, ct)
            // El filtro de EF (+ RLS) ya deja invisible un punto de venta de otro tenant — ADR-8:
            // mismo 404 para "no existe" y "es de otro tenant".
            ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {idPuntoVenta}.");

        // judgment-day ronda 1 (hallazgo BLOCKER 2): regla ÚNICA, extraída a
        // PoliticaDeModoDePuntoVenta — ver su doc-comment para el resto de los emisores que ahora
        // la comparten.
        await PoliticaDeModoDePuntoVenta.ExigirCompatibleConElActorAsync(db, contexto, puntoVenta, ct);

        return puntoVenta;
    }

    private async Task<Cliente> ResolverClienteAsync(int? idCliente, CancellationToken ct)
    {
        if (idCliente is { } id)
        {
            return await db.Clientes.FirstOrDefaultAsync(c => c.Id == id, ct)
                ?? throw ErrorDominio.NoEncontrado($"No existe el cliente {id}.");
        }

        // Spec: "Omitted idCliente defaults to Consumidor Final".
        return await db.Clientes.FirstOrDefaultAsync(c => c.Numero == ReglaDeClientes.NumeroConsumidorFinal, ct)
            // Backfilleado para todo tenant desde InicializadorDeBaseDeDatos — su ausencia es un
            // bug de aprovisionamiento, no un caso de negocio alcanzable.
            ?? throw new InvalidOperationException("El tenant actual no tiene un Consumidor Final sembrado.");
    }

    /// <summary>Las claves que el checkout necesita, en UNA sola query <c>WHERE clave IN (...)</c>
    /// (stage-12, design decisión 2). Antes resolvía también <c>vuelto_maximo</c> acá — dejó de
    /// hacerlo (decisión del dueño 2026-09-16): ese parámetro ya no lo
    /// consume <see cref="ValidadorDePagos"/> para ventas en efectivo, y sigue siendo autoritativo
    /// solo para <see cref="CuentaCorriente.ValidadorDePagoACuenta"/> (resuelto aparte por
    /// <c>ServicioDeCuentaCorriente</c>). Resuelve además <c>importe_envio</c> en la misma consulta: una venta sin envío no
    /// paga ninguna lectura extra.
    ///
    /// <c>ResolucionDeParametros.Resolver</c> filtra los candidatos por punto de venta pero NO
    /// por clave (fue escrita para un candidate set de una sola clave) — pasarle el set
    /// multi-clave completo corrompería la resolución cruzada (una fila de <c>tolerancia_pago</c>
    /// con el mismo <c>id_punto_venta</c> "gana" la resolución de <c>lotes_habilitado</c> también).
    /// El <c>Where(p => p.Clave == c.Clave)</c> de abajo es el target de mutación nombrado por el
    /// design (mutation-proof-tests): borrarlo tiene que tirar en rojo la prueba de
    /// <c>VentasCheckoutTests</c> que mezcla una fila de punto de venta de <c>tolerancia_pago</c>
    /// con una fila solo de empresa de <c>lotes_habilitado</c> (la corrupción se manifiesta como
    /// un <c>JsonException</c> al deserializar el valor de <c>tolerancia_pago</c> como
    /// <c>bool</c>). Evidencia de mutación registrada en ese archivo, junto al test.</summary>
    private async Task<(decimal ToleranciaPago, bool LotesHabilitado, decimal ImporteEnvio, decimal MargenMinimoCosto)> ResolverParametrosDeVentaAsync(
        int idEmpresa, int idPuntoVenta, int idSucursal, CancellationToken ct)
    {
        ParametroConocido[] conocidos =
            [ParametroConocido.ToleranciaPago, ParametroConocido.LotesHabilitado, ParametroConocido.ImporteEnvio,
             ParametroConocido.MargenMinimoCostoPorcentaje];
        var claves = conocidos.Select(c => c.Clave).ToList();

        // Sin viaje extra: las filas de la sucursal del punto de venta viajan en la misma consulta que las de la caja.
        var candidatos = await db.Parametros
            .Where(p => claves.Contains(p.Clave) && p.IdEmpresa == idEmpresa
                && (p.IdPuntoVenta == null || p.IdPuntoVenta == idPuntoVenta)
                && (p.IdSucursal == null || p.IdSucursal == idSucursal))
            .ToListAsync(ct);

        var resueltoPorClave = conocidos.ToDictionary(
            c => c.Clave,
            c => ResolucionDeParametros.Resolver(
                c.Clave,
                candidatos.Where(p => p.Clave == c.Clave).ToList(),
                idPuntoVenta,
                idSucursal));

        return (
            JsonSerializer.Deserialize<decimal>(resueltoPorClave[ParametroConocido.ToleranciaPago.Clave]),
            JsonSerializer.Deserialize<bool>(resueltoPorClave[ParametroConocido.LotesHabilitado.Clave]),
            JsonSerializer.Deserialize<decimal>(resueltoPorClave[ParametroConocido.ImporteEnvio.Clave]),
            JsonSerializer.Deserialize<decimal>(resueltoPorClave[ParametroConocido.MargenMinimoCostoPorcentaje.Clave]));
    }

    /// <summary>La alícuota del 21 % con la que se factura el envío, identificada por su código ARCA
    /// (<see cref="ReglaDeEnvio.CodigoAfipDeLaAlicuota"/>) y snapshoteada como cualquier línea (id y porcentaje). UNA
    /// consulta, solo en una venta con envío. Que la fila no exista es un defecto de aprovisionamiento de la plataforma
    /// (las alícuotas son globales y se siembran al arrancar), no un caso de negocio.</summary>
    private async Task<LineaDeEnvio> ResolverLineaDeEnvioAsync(decimal importe, CancellationToken ct)
    {
        var alicuota = await db.AlicuotasIva
            .Where(a => a.CodigoAfip == ReglaDeEnvio.CodigoAfipDeLaAlicuota)
            .Select(a => new { a.Id, a.Porcentaje })
            .FirstOrDefaultAsync(ct)
            ?? throw new InvalidOperationException(
                "No existe la alícuota de IVA con código ARCA 5 (21 %); es necesaria para la línea de envío.");

        return new LineaDeEnvio(importe, alicuota.Id, alicuota.Porcentaje);
    }

    // ---- stage-17-presupuestos-y-remitos, Slice 3: rama del snapshot (design: Transactions —
    // "RAMA DEL SNAPSHOT") ------------------------------------------------------------------------

    /// <summary>p1-p6 del design, en orden. Corre SOLO cuando <c>SolicitudDeVenta.IdPresupuestoOrigen</c>
    /// llega presente — nunca para una venta común. Devuelve el presupuesto (para la aserción de
    /// fidelidad de totales de más arriba), sus items congelados, el "hoy" YA resuelto en la zona
    /// del punto de venta (decisión 10 — pineado UNA vez, reusado adentro de la transacción por el
    /// UPDATE guardado) y el cliente correcto (el del presupuesto, nunca lo que trajo el
    /// request).</summary>
    private async Task<(Presupuesto Presupuesto, IReadOnlyList<ItemPresupuesto> Items, DateOnly Hoy, Cliente Cliente)>
        ResolverConversionDesdePresupuestoAsync(
            int idPresupuestoOrigen, int idPuntoVenta, short signoTipoComprobante, int? idClienteSolicitado,
            DateTimeOffset momento, CancellationToken ct)
    {
        // p1: leer presupuesto (AsNoTracking) · exigir mismo tenant/PV. El filtro de tenant lo
        // aplica el query filter global de EF (+ RLS) — invisible ⇒ 404, ADR-8.
        var presupuesto = await db.Presupuestos.AsNoTracking().FirstOrDefaultAsync(p => p.Id == idPresupuestoOrigen, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el presupuesto {idPresupuestoOrigen}.");

        if (presupuesto.IdPuntoVenta != idPuntoVenta)
        {
            throw new ErrorDominio(
                "punto_venta_no_coincide", "El presupuesto pertenece a otro punto de venta.", 400);
        }

        // p2: hoy resuelto en la zona del PV (decisión 10) — deliberadamente DISTINTO del hoy
        // UTC-naive que usa el FEFO de más abajo (tensión T4, byte-idéntico, sin cambios).
        var (_, zona) = await ResolverZonaDelPuntoVentaAsync(idPuntoVenta, ct);
        var hoy = DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(momento, zona).DateTime);

        // p3: ReglaDePresupuestos.EsConvertible — PRE-CHEQUEO, NO la autoridad (design decisión
        // 5): la autoridad es el UPDATE guardado de EscriturasDePresupuesto.MarcarConvertidoAsync,
        // dentro de la transacción, en la POSICIÓN 1.5. Mismo orden de causas que
        // EscriturasDePresupuesto.ExigirCausaDelRechazoAsync usa bajo lock.
        if (presupuesto.Estado == EstadoPresupuesto.Convertido)
        {
            throw new ErrorDominio(
                "presupuesto_ya_convertido", "El presupuesto ya fue convertido en una venta.", 409);
        }

        if (presupuesto.Estado != EstadoPresupuesto.Enviado)
        {
            throw new ErrorDominio(
                "presupuesto_no_convertible", "El presupuesto no está en un estado convertible.", 409);
        }

        if (ReglaDePresupuestos.EstaVencido(presupuesto.Estado, presupuesto.Vencimiento, hoy))
        {
            throw new ErrorDominio("presupuesto_vencido", "El presupuesto está vencido.", 409);
        }

        // p4: cliente := el del presupuesto; idCliente en conflicto ⇒ 400 (nunca silenciosamente
        // pisado — un idCliente que el request trae y que no coincide es un error real, no un
        // valor a ignorar).
        if (idClienteSolicitado is { } idClienteEnConflicto && idClienteEnConflicto != presupuesto.IdCliente)
        {
            throw new ErrorDominio(
                "cliente_no_coincide", "El cliente indicado no coincide con el del presupuesto.", 400);
        }

        var cliente = await ResolverClienteAsync(presupuesto.IdCliente, ct);

        // p5: tipo.Signo <= 0 ⇒ 400 — una conversión nunca es una devolución (NCX), el
        // presupuesto congelado no tiene ninguna noción de signo negativo.
        if (signoTipoComprobante <= 0)
        {
            throw new ErrorDominio(
                "conversion_requiere_signo_positivo",
                "El tipo de comprobante de una conversión tiene que ser de signo positivo.", 400);
        }

        // p6: lineas := items del presupuesto — el llamador arma la LineaDeVenta equivalente
        // (IdLote null: FEFO se resuelve más abajo, sin cambios).
        var items = await db.ItemsPresupuesto.AsNoTracking()
            .Where(i => i.IdPresupuesto == idPresupuestoOrigen)
            .OrderBy(i => i.Orden)
            .ToListAsync(ct);

        return (presupuesto, items, hoy, cliente);
    }

    /// <summary>design decisión 10 — "hoy" del vencimiento del presupuesto se resuelve en la zona
    /// del PUNTO DE VENTA. Consulta DIRECTA (sin inyectar <c>ServicioDeParametros</c>: el binding
    /// verify criterion de esta slice acota el diff de esta clase a la rama del snapshot, y un
    /// constructor nuevo rompería los seis sitios de test que instancian <c>ServicioDeVentas</c>
    /// directo — <c>VentasCheckoutTests</c>/<c>VentasAtomicidadYConcurrenciaTests</c>/
    /// <c>PlanDeVentaFefoTests</c>/<c>VentaEscrituraLoteTests</c>/<c>VentasTurnoWiringTests</c>).
    /// Mismo criterio de resolución (<c>ResolucionDeParametros.Resolver</c>, ya importado por
    /// <see cref="ResolverParametrosDeVentaAsync"/>) que <c>ServicioDePresupuestos.ResolverZonaAsync</c>.</summary>
    private async Task<(string ZonaId, TimeZoneInfo Zona)> ResolverZonaDelPuntoVentaAsync(int idPuntoVenta, CancellationToken ct)
    {
        var puntoVenta = await db.PuntosVenta.AsNoTracking()
            .Where(pv => pv.Id == idPuntoVenta)
            .Select(pv => new { pv.IdEmpresa, pv.IdSucursal })
            .FirstOrDefaultAsync(ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el punto de venta {idPuntoVenta}.");

        var candidatos = await db.Parametros
            .Where(p => p.Clave == ParametroConocido.ZonaHoraria.Clave && p.IdEmpresa == puntoVenta.IdEmpresa
                && p.IdPuntoVenta == null && (p.IdSucursal == null || p.IdSucursal == puntoVenta.IdSucursal))
            .ToListAsync(ct);

        var zonaId = JsonSerializer.Deserialize<string>(
            ResolucionDeParametros.Resolver(
                ParametroConocido.ZonaHoraria.Clave, candidatos, idPuntoVenta, puntoVenta.IdSucursal))!;

        return (zonaId, TimeZoneInfo.FindSystemTimeZoneById(zonaId));
    }

    /// <summary>design decisión 3, fact 2: el SEGUNDO materializador privado — <see
    /// cref="MaterializarItems"/> (más abajo) queda literalmente intacto. A diferencia de él, no
    /// recalcula: los importes de cada item y los totales salen de lo guardado en el presupuesto
    /// (<see cref="TotalesGuardados"/>), porque un presupuesto emitido antes del redondeo a peso
    /// entero conserva centavos que la fórmula vigente cambiaría.
    /// <c>precio_unitario</c>/<c>descuento</c>/<c>id_lista_precio</c>/<c>id_oferta</c>/
    /// <c>id_alicuota_iva</c>/<c>porcentaje_iva</c>/<c>descripcion</c> SIEMPRE salen congeladas de
    /// <paramref name="itemsPresupuesto"/> (mutation targets 25-28), nunca re-resueltas contra el
    /// catálogo de hoy — solo <c>costo_unitario</c> sale de <c>articulo.CostoNominal</c> de HOY
    /// (mutation target 29, decisión 4 del proposal: el costo es a la fecha de emisión, no de
    /// cotización).</summary>
    private static (IReadOnlyList<LineaDelPlan> Items, TotalesCalculados Totales) MaterializarItemsDesdePresupuesto(
        IReadOnlyList<ItemPresupuesto> itemsPresupuesto,
        IReadOnlyDictionary<int, Articulo> articuloPorId)
    {
        // OD9/T3: un único id_lista_precio para todo el documento es un invariante DE SERVICIO,
        // nunca una restricción de esquema — items_presupuesto lo carga por línea. Un presupuesto
        // se cotiza siempre contra UNA resolución, así que un desacuerdo acá es un invariante de
        // escritura roto, no un caso de negocio.
        var idsListaPrecio = itemsPresupuesto.Select(i => i.IdListaPrecio).Distinct().ToList();
        if (idsListaPrecio.Count > 1)
        {
            throw new InvalidOperationException(
                $"El presupuesto tiene items con distintas listas de precio ({string.Join(", ", idsListaPrecio)}) " +
                "— invariante de servicio violado (una lista por documento).");
        }

        var itemsGuardados = itemsPresupuesto
            .Select(i => new ItemCalculado(i.Cantidad, i.PrecioUnitario, i.Descuento, i.Total))
            .ToList();

        var totales = TotalesGuardados.Sumar(itemsGuardados);

        // Defensa en profundidad (design: Domain rules first) — un presupuesto nunca es una
        // devolución (p5 arriba ya exige signo positivo), así que esto siempre pasa; si no pasa,
        // es un bug de esta clase.
        ReglaDeComprobantes.ValidarSignoDeLineas(signoTipoComprobante: (short)1, totales.Items.Select(it => it.Cantidad).ToList());

        var items = new List<LineaDelPlan>(itemsPresupuesto.Count);
        for (var i = 0; i < itemsPresupuesto.Count; i++)
        {
            var item = itemsPresupuesto[i];
            var calculado = totales.Items[i];
            var articulo = articuloPorId[item.IdArticulo];

            items.Add(new LineaDelPlan(
                item.IdArticulo, item.Descripcion, CodigoBarra: null, articulo.IdArea,
                item.IdListaPrecio, item.IdOferta, item.IdAlicuotaIva, item.PorcentajeIva,
                calculado.Cantidad, calculado.PrecioUnitario, calculado.Descuento, calculado.Total,
                articulo.EsProducto, articulo.CostoNominal));
        }

        return (items, totales);
    }

    /// <summary>Corre <see cref="CalculadorDeTotales"/> (pura) sobre las líneas ya resueltas y
    /// arma el resto del snapshot de cada item — design decisión 3: <see cref="LineaDeVenta"/>
    /// siempre manda <see cref="LineaDeVenta.Cantidad"/> POSITIVA (el operador piensa en
    /// unidades, no en signo contable); el signo lo aplica esta clase a partir de
    /// <c>tipos_comprobante.signo</c> ANTES de calcular — así <c>CalculadorDeTotales</c> hace la
    /// misma aritmética para TX y NCX, sin rama especial (design: decisión 4, "aritmética
    /// uniforme para ambos signos").
    ///
    /// <para>Una línea devuelta puede dar más de un item del plan: cada tramo que
    /// <paramref name="tramosDeDevolucion"/> toma de un item del ticket de origen es un item con el precio unitario, la
    /// alícuota, la lista, la oferta, el combo y el lote de ese item original, y como descuento la diferencia entre su bruto y
    /// lo que se cobró por esas unidades. Toda unidad de una devolución cae en algún tramo (el tope lo fija
    /// <see cref="DevolucionDeTicket"/>), así que la lista de hoy no interviene. <c>LineaDeItem</c> dice de qué línea de
    /// <paramref name="lineas"/> sale cada item. En una venta hay un item por línea.</para></summary>
    private static (IReadOnlyList<LineaDelPlan> Items, TotalesCalculados Totales, IReadOnlyList<int> LineaDeItem)
        MaterializarItems(
            short signoTipoComprobante,
            IReadOnlyList<LineaDeVenta> lineas,
            IReadOnlyList<ResultadoDeResolucion> resolucion,
            IReadOnlyDictionary<int, Articulo> articuloPorId,
            IReadOnlyDictionary<int, decimal> porcentajePorAlicuota,
            int idListaPrecio,
            IReadOnlyDictionary<int, ComboEnLinea> combosDetectados,
            IReadOnlySet<int> combosOfflineExistentes,
            IReadOnlyDictionary<int, IReadOnlyList<TramoDeDevolucion>> tramosDeDevolucion,
            bool ventaOffline,
            LineaDeEnvio? envio,
            decimal margenMinimoCosto)
    {
        var lineasParaCalcular = new List<LineaParaCalcular>(lineas.Count);
        var origenes = new List<(int Linea, TramoDeDevolucion? Tramo)>(lineas.Count);
        var descuentosSoloMultiplos = DescuentosSoloMultiplosDeLaVenta(
            lineas, resolucion, combosDetectados, tramosDeDevolucion, ventaOffline);

        for (var i = 0; i < lineas.Count; i++)
        {
            var linea = lineas[i];
            var resultado = resolucion[i];
            var cantidadConSigno = signoTipoComprobante > 0 ? linea.Cantidad : -linea.Cantidad;

            // stage-pos-venta-offline-backend (decisión del dueño, no una re-derivación
            // server-side: "la venta offline carga sus precios"): con precioUnitario en la línea
            // (validado ANTES de llegar acá — ExigirPreciosOfflineValidos, todas o ninguna), el
            // precio/descuento que factura la línea son los que el DISPOSITIVO ya cobró, nunca
            // los de ResolverAsync — ni siquiera cuando ResolverAsync no encuentra un precio
            // vigente (el artículo pudo perder su precio entre el momento en que el dispositivo
            // cobró offline y este sync; el ticket que el cliente ya tiene en la mano sigue siendo
            // el contrato). Sin precio offline, sigue siendo el único camino de siempre.
            if (linea.PrecioUnitario is { } precioOffline)
            {
                lineasParaCalcular.Add(new LineaParaCalcular(
                    cantidadConSigno, precioOffline, linea.DescuentoUnitario ?? 0m, linea.AjusteManualPorcentaje,
                    linea.UnidadesConsumidasPorCombo ?? 0m, linea.AhorroDeCombo ?? 0m,
                    linea.DescuentoDeOfertaDeLinea is { } descuentoCobrado ? Math.Sign(cantidadConSigno) * descuentoCobrado : null,
                    AjustePorPisoCobrado: AjustePorPisoDelDispositivo(linea, signoTipoComprobante)));
                origenes.Add((i, null));
                continue;
            }

            // Línea por importe de una venta offline que llega sin precio (un dispositivo con un paquete anterior a la
            // lista derivada): se cobró por el importe tipeado, sin lista, y así se registra. No es una línea con precio
            // offline: no se audita contra el precio de hoy.
            if (ventaOffline && signoTipoComprobante > 0 && linea.Importe is { } importeCobrado)
            {
                lineasParaCalcular.Add(new LineaParaCalcular(
                    cantidadConSigno, importeCobrado, 0m, linea.AjusteManualPorcentaje, 0m, 0m));
                origenes.Add((i, null));
                continue;
            }

            // Devolución: cada tramo se cobra por lo que se pagó por esas unidades en el ticket de origen. El bruto sale del
            // precio unitario del item original y el descuento es la diferencia contra el importe devuelto, con el signo de la
            // cantidad (negativa), así que bruto − descuento = −crédito. El crédito ya incluye el ajuste manual que tuvo el
            // item vendido, así que no se aplica otro: la línea de una devolución no lleva ajuste.
            var cantidadDeTramos = 0m;
            if (tramosDeDevolucion.TryGetValue(i, out var tramos))
            {
                foreach (var tramo in tramos)
                {
                    var cantidadDelTramo = -tramo.Cantidad;
                    var bruto = cantidadDelTramo * tramo.Origen.PrecioUnitario;

                    lineasParaCalcular.Add(new LineaParaCalcular(
                        cantidadDelTramo, tramo.Origen.PrecioUnitario, 0m, null,
                        cantidadDelTramo, bruto + tramo.Credito));
                    origenes.Add((i, tramo));
                    cantidadDeTramos += tramo.Cantidad;
                }

                cantidadConSigno = -(linea.Cantidad - cantidadDeTramos);
                if (cantidadConSigno == 0m)
                {
                    continue;
                }
            }

            if (resultado.PrecioOriginal is null)
            {
                throw new ErrorDominio(
                    "articulo_sin_precio_vigente",
                    $"El artículo {linea.IdArticulo} no tiene un precio vigente en la lista del cliente.",
                    400);
            }

            // El combo es un descuento de línea sobre las unidades que consumió; las demás conservan su
            // oferta unitaria (CalculadorDeTotales). Sin combo en la línea, el cálculo es el de siempre.
            combosDetectados.TryGetValue(i, out var comboDeLaLinea);

            lineasParaCalcular.Add(new LineaParaCalcular(
                cantidadConSigno, resultado.PrecioOriginal.Value, resultado.DescuentoUnitario,
                linea.AjusteManualPorcentaje, comboDeLaLinea.UnidadesConsumidas, comboDeLaLinea.Ahorro,
                descuentosSoloMultiplos[i] is { } descuentoDeLinea ? Math.Sign(cantidadConSigno) * descuentoDeLinea : null,
                PrecioMinimoUnitario: signoTipoComprobante > 0
                    ? ReglaDePisoDeCosto.PrecioMinimoUnitario(articuloPorId[linea.IdArticulo].CostoNominal, margenMinimoCosto)
                    : null));
            origenes.Add((i, null));
        }

        // El envío entra al calculador como una línea más (subtotal, total y neto gravado lo incluyen) y queda AL FINAL:
        // `Proyectar` empareja cada item con el del plan por su orden.
        if (envio is not null)
        {
            lineasParaCalcular.Add(ReglaDeEnvio.LineaParaCalcular(envio.Value.Importe));
            origenes.Add((SinLineaDeOrigen, null));
        }

        var totales = CalculadorDeTotales.Calcular(lineasParaCalcular);

        // Defensa en profundidad (design: Domain rules first) — con el signo ya aplicado arriba,
        // esta llamada siempre debería pasar; si no pasa, es un bug de esta clase, no un caso de
        // negocio alcanzable.
        ReglaDeComprobantes.ValidarSignoDeLineas(signoTipoComprobante, totales.Items.Select(it => it.Cantidad).ToList());

        var items = new List<LineaDelPlan>(origenes.Count);

        for (var k = 0; k < origenes.Count; k++)
        {
            var (i, tramoDeDevolucion) = origenes[k];
            var calculado = totales.Items[k];

            if (i == SinLineaDeOrigen)
            {
                // Concepto libre: sin artículo, área, stock, lote, oferta ni combo; la lista, la del cliente. El costo es 0
                // (no hay mercadería que costear) y no NULL, para que la cobertura de costo no lo cuente como "sin costo".
                items.Add(new LineaDelPlan(
                    IdArticulo: null, ReglaDeEnvio.DescripcionDeLaLinea, CodigoBarra: null, IdArea: null,
                    idListaPrecio, IdOferta: null, envio!.Value.IdAlicuotaIva, envio.Value.PorcentajeIva,
                    calculado.Cantidad, calculado.PrecioUnitario, calculado.Descuento, calculado.Total,
                    EsProducto: false, CostoUnitario: 0m));
                continue;
            }

            var linea = lineas[i];
            var resultado = resolucion[i];
            var articulo = articuloPorId[linea.IdArticulo];

            if (tramoDeDevolucion is { } tramoDevuelto)
            {
                // La alícuota, la lista, la oferta, el combo y el lote son los del item vendido: el artículo pudo cambiar de
                // alícuota desde entonces, y el IVA de lo que se devuelve es el de lo que se cobró; las unidades vuelven al lote
                // de donde salieron.
                items.Add(new LineaDelPlan(
                    articulo.Id, articulo.Nombre, linea.CodigoBarra, articulo.IdArea, tramoDevuelto.Origen.IdListaPrecio,
                    tramoDevuelto.Origen.IdOferta, tramoDevuelto.Origen.IdAlicuotaIva, tramoDevuelto.Origen.PorcentajeIva,
                    calculado.Cantidad, calculado.PrecioUnitario, calculado.Descuento, calculado.Total,
                    articulo.EsProducto, articulo.CostoNominal,
                    IdLote: tramoDevuelto.Origen.IdLote,
                    IdCombo: tramoDevuelto.Origen.IdCombo,
                    PorImporte: tramoDevuelto.Origen.PorImporte,
                    IdItemDeOrigen: tramoDevuelto.Origen.IdItem));
                continue;
            }

            // Solo UNA columna id_oferta por item (esquema): cuando se acumulan varias ofertas
            // en la misma línea, se snapshotea la de mayor prioridad (la primera de la lista que
            // arma ResolvedorDeOfertas) — el descuento total sigue siendo la suma de todas, ese
            // no se pierde.
            var idOferta = resultado.Aplicadas.Count > 0 ? resultado.Aplicadas[0].IdOferta : (int?)null;

            // Combos: una línea cuyas unidades se consumieron TODAS por combos no recibió ninguna oferta
            // (se vendió a lista menos su parte del combo), así que no lleva id_oferta; si le quedan
            // unidades fuera del combo, esas unidades sí tuvieron su oferta y la conserva. id_combo es el
            // combo de menor id entre los que consumieron unidades de la línea. En una línea offline el combo es
            // el que calculó el dispositivo (grabado tal cual); si ese id no existe en el tenant, los importes se
            // conservan, id_combo queda en null y la línea se audita.
            var esLineaOffline = linea.PrecioUnitario is not null;
            var tieneComboDetectado = combosDetectados.TryGetValue(i, out var detectado);

            decimal unidadesDeComboGrabadas;
            int? idComboGrabado;
            var comboInexistente = false;
            if (esLineaOffline)
            {
                unidadesDeComboGrabadas = linea.UnidadesConsumidasPorCombo ?? 0m;
                comboInexistente = linea.IdCombo is { } idDelDispositivo && !combosOfflineExistentes.Contains(idDelDispositivo);
                idComboGrabado = comboInexistente ? null : linea.IdCombo;
            }
            else
            {
                unidadesDeComboGrabadas = tieneComboDetectado ? detectado.UnidadesConsumidas : 0m;
                idComboGrabado = tieneComboDetectado ? detectado.IdCombo : null;
            }

            if (unidadesDeComboGrabadas == linea.Cantidad)
            {
                idOferta = null;
            }

            // stage-pos-venta-offline-backend: "lo que el servidor HUBIERA cobrado" HOY, solo
            // para DETECTAR (nunca bloquear ni recalcular) una discrepancia — nunca se persiste
            // en una columna nueva (DB CHANGE GATE evitado a propósito: el rastro vive en
            // auditoria, ver EjecutarTransaccionAsync/ServicioDeAuditoria). Sin precio vigente HOY
            // (el artículo pudo perder su precio entre el cobro offline y este sync) no hay
            // expectativa que comparar: PrecioDiscrepante queda false, nunca un falso positivo
            // contra un "esperado" inventado. NetoDeLinea reusa CalculadorDeTotales — nunca una segunda
            // autoridad de dinero, esta cuenta no alimenta totales/ValidadorDePagos/persistencia — e incluye los
            // combos que el servidor detecta sobre el carrito offline: un combo bien calculado por el dispositivo
            // no es una discrepancia y uno mal calculado (o ausente) sí. Se compara el neto ANTERIOR al ajuste
            // manual de las dos partes (bruto − descuento): el porcentaje es el mismo dato del
            // request de los dos lados, así que no es una diferencia de precio y no participa de
            // la comparación. Comparar totales ya ajustados la enmascaraba: con −100 % los dos
            // lados dan 0 y con −50 % un centavo de diferencia puede redondear a lo mismo.
            var discrepante = esLineaOffline
                && resultado.PrecioOriginal is not null
                && NetoDeLinea(
                        calculado.Cantidad, resultado.PrecioOriginal.Value, resultado.DescuentoUnitario,
                        detectado.UnidadesConsumidas, detectado.Ahorro,
                        descuentosSoloMultiplos[i] is { } descuentoEsperado
                            ? Math.Sign(calculado.Cantidad) * descuentoEsperado
                            : null)
                    != calculado.Total - calculado.AjusteManual - calculado.AjustePorPiso;

            items.Add(new LineaDelPlan(
                articulo.Id, articulo.Nombre, linea.CodigoBarra, articulo.IdArea, idListaPrecio, idOferta,
                articulo.IdAlicuotaIva, porcentajePorAlicuota[articulo.IdAlicuotaIva],
                calculado.Cantidad, calculado.PrecioUnitario, calculado.Descuento, calculado.Total,
                articulo.EsProducto, articulo.CostoNominal,
                PrecioDiscrepante: discrepante,
                PrecioEsperado: discrepante ? resultado.PrecioOriginal : null,
                DescuentoEsperado: discrepante ? resultado.DescuentoUnitario : null,
                AjusteManualPorcentaje: linea.AjusteManualPorcentaje,
                AjusteManual: calculado.AjusteManual,
                AjustePorPiso: calculado.AjustePorPiso,
                IdCombo: idComboGrabado,
                ComboDelDispositivo: esLineaOffline && TraeComboOffline(linea)
                    ? new ComboDeAuditoria(
                        linea.UnidadesConsumidasPorCombo, linea.AhorroDeCombo, linea.IdCombo, comboInexistente)
                    : null,
                ComboEsperado: (discrepante || comboInexistente) && tieneComboDetectado
                    ? new ComboDeAuditoria(detectado.UnidadesConsumidas, detectado.Ahorro, detectado.IdCombo, false)
                    : null,
                PorImporte: linea.Importe is not null));
        }

        return (items, totales, [.. origenes.Select(o => o.Linea)]);
    }

    /// <summary>El descuento de línea de las ofertas "solo múltiplos" (<see cref="ServicioDeOfertas.DescuentosDeLineaSoloMultiplos"/>)
    /// con la resolución del servidor: las unidades son las de la línea menos las devueltas por tramos de combo y menos
    /// las que consumió un combo detectado por el servidor. En una línea con precio offline es lo que el servidor
    /// ESPERA, que solo usa el diagnóstico de discrepancia (el descuento cobrado es el del dispositivo); como el precio
    /// offline va en todas las líneas de lista o en ninguna, los grupos de familia nunca mezclan las dos clases de línea.
    /// Una línea por importe en una venta offline entra con cero unidades: no cubre nada ni suma a los grupos de una
    /// familia.</summary>
    private static IReadOnlyList<decimal?> DescuentosSoloMultiplosDeLaVenta(
        IReadOnlyList<LineaDeVenta> lineas,
        IReadOnlyList<ResultadoDeResolucion> resolucion,
        IReadOnlyDictionary<int, ComboEnLinea> combosDetectados,
        IReadOnlyDictionary<int, IReadOnlyList<TramoDeDevolucion>> tramosDeDevolucion,
        bool ventaOffline)
    {
        var unidades = new decimal[lineas.Count];
        for (var i = 0; i < lineas.Count; i++)
        {
            var linea = lineas[i];
            if (ventaOffline && linea.Importe is not null)
            {
                continue;
            }

            var devueltasPorTramos = tramosDeDevolucion.TryGetValue(i, out var tramos) ? tramos.Sum(t => t.Cantidad) : 0m;
            var consumidasPorCombo = combosDetectados.GetValueOrDefault(i).UnidadesConsumidas;
            unidades[i] = Math.Max(linea.Cantidad - devueltasPorTramos - consumidasPorCombo, 0m);
        }

        return ServicioDeOfertas.DescuentosDeLineaSoloMultiplos(resolucion, unidades);
    }

    /// <summary>Neto de línea ESPERADO (bruto − descuento de oferta de las unidades fuera de combo − parte del combo),
    /// anterior a cualquier ajuste manual, calculado con <see cref="CalculadorDeTotales.Calcular"/> sobre la línea sola
    /// (design: Checkout Contract): a propósito NUNCA una segunda autoridad de dinero. Solo alimenta el diagnóstico de
    /// discrepancia de precio offline de <see cref="MaterializarItems"/>, nunca
    /// <c>totales</c>/<see cref="ValidadorDePagos"/>/lo que se persiste.</summary>
    private static decimal NetoDeLinea(
        decimal cantidadConSigno, decimal precioUnitario, decimal descuentoUnitario, decimal unidadesConsumidas,
        decimal ahorroDeCombo, decimal? descuentoDeOfertaDeLinea) =>
        CalculadorDeTotales.Calcular(
            [new LineaParaCalcular(
                cantidadConSigno, precioUnitario, descuentoUnitario, null, unidadesConsumidas, ahorroDeCombo,
                descuentoDeOfertaDeLinea)]).Total;

    // ---- Statements crudos de la transacción (ADO.NET, misma convención que
    // AsignadorDeNumeroComprobante) --------------------------------------------------------------

    private async Task<DbConnection> ObtenerConexionAbiertaAsync(CancellationToken ct)
    {
        var conexion = db.Database.GetDbConnection();

        if (conexion.State != ConnectionState.Open)
        {
            await db.Database.OpenConnectionAsync(ct);
        }

        return conexion;
    }

    // ---- Utilidades ---------------------------------------------------------------------------

    /// <summary>Snapshot informativo, nunca clave de negocio (ver doc-comment de
    /// <see cref="LineaDeVenta.CodigoBarra"/>) — el tope solo evita que un payload arbitrariamente
    /// largo llegue a <c>items_comprobante_venta.codigo_barra</c>.</summary>
    private const int LongitudMaximaCodigoBarra = 64;

    private static IReadOnlyList<LineaDeVenta> ExigirLineasValidas(
        IReadOnlyList<LineaDeVenta>? lineas, long? numeroPreasignado)
    {
        if (lineas is null || lineas.Count == 0)
        {
            throw new ErrorDominio("lineas_requeridas", "El carrito tiene que tener al menos una línea.", 400);
        }

        foreach (var linea in lineas)
        {
            if (linea.Cantidad <= 0)
            {
                throw new ErrorDominio(
                    "cantidad_de_linea_invalida", "La cantidad de cada línea tiene que ser mayor a cero.", 400);
            }

            // Máximo 3 decimales (doc 10: cantidad soporta fracción para UnidadVenta.Peso, pero
            // sin precisión ilimitada) — decimal.Round con MidpointRounding.AwayFromZero nunca
            // altera un valor que ya tiene ≤ 3 decimales, así que la comparación detecta
            // exactamente el exceso de precisión sin falsos positivos por redondeo bancario.
            if (decimal.Round(linea.Cantidad, 3, MidpointRounding.AwayFromZero) != linea.Cantidad)
            {
                throw new ErrorDominio(
                    "cantidad_invalida", "La cantidad de cada línea admite hasta 3 decimales.", 400);
            }

            if (linea.CodigoBarra is { Length: > LongitudMaximaCodigoBarra })
            {
                throw new ErrorDominio(
                    "codigo_barra_invalido", $"El código de barra no puede superar los {LongitudMaximaCodigoBarra} caracteres.", 400);
            }

            ReglaDeAjusteManual.Validar(linea.AjusteManualPorcentaje);

            if (linea.Importe is not null && linea.PrecioUnitario is not null && numeroPreasignado is null)
            {
                throw new ErrorDominio(
                    "importe_con_precio_no_admitido",
                    "Una línea por importe solo lleva un precio unitario en una venta offline (con número pre-asignado), " +
                    "que es el precio que cobró el dispositivo; en cualquier otro caso el servidor lo deriva del importe.",
                    400);
            }
        }

        return lineas;
    }

    /// <summary>Un artículo por importe se vende por el monto que tipea el cajero: sin él (400 <c>importe_requerido</c>) nadie
    /// le inventa un precio de lista. Queda fuera la línea que trae el precio ya cobrado por un dispositivo offline: ese
    /// precio es el que el cliente tiene en su ticket. Que un importe sobre un artículo común no se ignore en silencio lo
    /// resuelve <c>ServicioDeOfertas</c> (400 <c>importe_no_admitido</c>).</summary>
    private static void ExigirImporteEnLosArticulosPorImporte(
        IReadOnlyList<LineaDeVenta> lineas, IReadOnlyDictionary<int, Articulo> articuloPorId)
    {
        foreach (var linea in lineas)
        {
            if (linea.Importe is null
                && linea.PrecioUnitario is null
                && articuloPorId[linea.IdArticulo].UnidadVenta == UnidadVenta.Importe)
            {
                throw new ErrorDominio(
                    "importe_requerido",
                    $"El artículo {articuloPorId[linea.IdArticulo].CodigoInterno} se vende por importe: hay que indicar el importe.",
                    400);
            }
        }
    }

    /// <summary>Una nota de crédito asociada devuelve una línea por importe por el monto con que se vendió: el ticket de origen tiene
    /// que tener una línea por importe de ese artículo (cantidad positiva) con ese precio unitario, si no 400
    /// <c>importe_devolucion_inexistente</c>. Lo que se acredita es el total de esa línea del ticket (con su ajuste manual, si lo
    /// tuvo), así que el ajuste no se compara: lo trae el item vendido.</summary>
    private static void ExigirImportesDeLaVentaAsociada(IReadOnlyList<LineaDeVenta> lineas, IReadOnlyList<ItemVendido> vendidos)
    {
        foreach (var linea in lineas.Where(l => l.Importe is null))
        {
            var delArticulo = vendidos.Where(v => v.IdArticulo == linea.IdArticulo).ToList();
            if (delArticulo.Count > 0 && delArticulo.All(v => v.PorImporte))
            {
                throw new ErrorDominio(
                    "importe_requerido",
                    $"El artículo {linea.IdArticulo} se vendió por importe: hay que indicar el importe que se devuelve.",
                    400);
            }
        }

        foreach (var linea in lineas.Where(l => l.Importe is not null))
        {
            if (!vendidos.Any(v => v.PorImporte && v.IdArticulo == linea.IdArticulo && v.PrecioUnitario == linea.Importe))
            {
                throw new ErrorDominio(
                    "importe_devolucion_inexistente",
                    $"El comprobante asociado no tiene una línea del artículo {linea.IdArticulo} vendida por {linea.Importe}.",
                    400);
            }
        }
    }

    /// <summary>El ajuste manual no tiene destino en una devolución (dto-contract-honesty): cada unidad se acredita por lo que cobró el
    /// ticket de origen, que ya incluye el ajuste que tuvo. Se rechaza en vez de aceptarlo y perderlo.</summary>
    private static void ExigirLineasDeDevolucionSinAjuste(IReadOnlyList<LineaDeVenta> lineas)
    {
        if (lineas.Any(l => l.AjusteManualPorcentaje is not null))
        {
            throw new ErrorDominio(
                "ajuste_manual_no_admitido_en_devolucion",
                "Una devolución no admite ajuste manual: cada unidad se devuelve por lo que se cobró en el ticket original.",
                400);
        }
    }

    /// <summary>Un artículo que se vende por <see cref="UnidadVenta.Unidad"/> no admite fracciones
    /// (400 <c>cantidad_entera_requerida</c>). Usa el artículo que <see cref="EmitirAsync"/> ya leyó;
    /// no agrega una lectura.</summary>
    private static void ExigirCantidadesAdmitidasPorUnidadDeVenta(
        IReadOnlyList<LineaDeVenta> lineas, IReadOnlyDictionary<int, Articulo> articuloPorId)
    {
        foreach (var linea in lineas)
        {
            var articulo = articuloPorId[linea.IdArticulo];
            if (!ReglaDeCantidadDeVenta.EsCantidadAdmitida(articulo.UnidadVenta, linea.Cantidad))
            {
                if (articulo.UnidadVenta == UnidadVenta.Importe)
                {
                    throw new ErrorDominio(
                        "cantidad_importe_invalida",
                        $"El artículo {articulo.CodigoInterno} se vende por importe: la cantidad es siempre 1.",
                        400);
                }

                throw new ErrorDominio(
                    "cantidad_entera_requerida",
                    $"El artículo {articulo.CodigoInterno} se vende por unidad: la cantidad tiene que ser entera.",
                    400);
            }
        }
    }

    /// <summary>stage-17-presupuestos-y-remitos, Slice 3 (design: Transactions — ":59", mutation
    /// target 36): la mitad complementaria de <see cref="ExigirLineasValidas"/> — con
    /// <c>idPresupuestoOrigen</c> presente, <c>lineas</c> tiene que llegar vacío/ausente
    /// (<c>dto-contract-honesty</c> regla 1: un campo que el servidor ignoraría en silencio no se
    /// acepta). Devuelve una lista vacía — el valor REAL se resuelve después, en la rama del
    /// snapshot (p6), reasignando la variable del llamador.</summary>
    private static IReadOnlyList<LineaDeVenta> ExigirSinLineas(IReadOnlyList<LineaDeVenta>? lineas)
    {
        if (lineas is { Count: > 0 })
        {
            throw new ErrorDominio(
                "lineas_no_admitidas",
                "Una venta con idPresupuestoOrigen no admite líneas propias: el precio sale del presupuesto.",
                400);
        }

        return [];
    }

    /// <summary>stage-pos-venta-offline-backend: precio de línea SOLO junto a
    /// <see cref="SolicitudDeVenta.NumeroPreasignado"/> (400 <c>precio_offline_no_admitido</c> en
    /// cualquier otro caso — el camino web/online sigue siendo la única autoridad de precio, sin
    /// excepción) y SIEMPRE completo: todas las líneas con precio, o ninguna (400
    /// <c>precio_offline_incompleto</c>) — una mezcla dejaría media venta al precio de HOY y media
    /// al precio congelado del dispositivo, sin ningún significado económico ni una regla que
    /// diga cuál de las dos mitades es la verdad. Las líneas por importe (<see cref="LineaDeVenta.Importe"/>)
    /// quedan fuera de esa cuenta: pueden traer el precio que cobró la caja o no (un paquete anterior de la caja lo omite y
    /// se registran por el importe tipeado), y el resto de la venta sigue siendo todo o nada. Un <c>descuentoUnitario</c> sin
    /// <c>precioUnitario</c> tampoco tiene destino (dto-contract-honesty regla 1): mismo código,
    /// se rechaza en vez de ignorarse. Negativo en cualquiera de los dos ⇒ 400
    /// <c>precio_offline_invalido</c>.
    ///
    /// judgment-day ronda 2 (SUGGESTION, defecto real descubierto al escribir la cobertura de
    /// borde): un <c>descuentoUnitario</c> MAYOR que su <c>precioUnitario</c> también cae en
    /// <c>precio_offline_invalido</c> — sin este chequeo, <c>CalculadorDeTotales.Calcular</c>
    /// persistía un total de línea NEGATIVO (bruto − descuento &lt; 0) y nada aguas abajo lo
    /// rechazaba (<c>ValidadorDePagos</c> regla 2 solo exige que el pago cubra el total; con un
    /// total negativo, un pago de $0 la "cubre"). El camino online nunca puede llegar a esto
    /// (<c>ResolvedorDeOfertas</c> clampea el descuento a <c>[0, precioOriginal]</c>), pero el
    /// offline recibe el precio ya calculado por el dispositivo, sin ese clamp — un descuento
    /// igual al precio SÍ se admite (línea gratis, total 0, caso de negocio válido).</summary>
    private static void ExigirPreciosOfflineValidos(IReadOnlyList<LineaDeVenta> lineas, long? numeroPreasignado)
    {
        if (lineas.Any(l => l.PrecioUnitario is null && (l.DescuentoUnitario is not null || l.DescuentoDeOfertaDeLinea is not null)))
        {
            throw new ErrorDominio(
                "precio_offline_incompleto",
                "descuentoUnitario o descuentoDeOfertaDeLinea sin precioUnitario no tienen destino: toda línea con " +
                "descuento offline tiene que traer también su precio.",
                400);
        }

        if (lineas.Any(l => l.PrecioUnitario is null && l.AjustePorPiso is not null))
        {
            throw new ErrorDominio(
                "precio_offline_incompleto",
                "ajustePorPiso sin precioUnitario no tiene destino: la línea con el piso que cobró el dispositivo trae también su precio.",
                400);
        }

        if (lineas.Any(l => l.PrecioUnitario is null && TraeComboOffline(l)))
        {
            throw new ErrorDominio(
                "combo_offline_no_admitido",
                "Los datos de combo de una línea (unidades, ahorro, idCombo) solo se admiten junto con su precio offline.",
                400);
        }

        if (lineas.All(l => l.PrecioUnitario is null))
        {
            return;
        }

        if (numeroPreasignado is null)
        {
            throw new ErrorDominio(
                "precio_offline_no_admitido",
                "El precio de una línea solo se admite junto con un número pre-asignado (venta offline).",
                400);
        }

        // La línea por importe puede traer o no el precio que cobró la caja (un paquete anterior a la lista derivada no lo
        // manda: se registra por el importe tipeado), así que el todas-o-ninguna se mide solo sobre las demás.
        var deLista = lineas.Where(l => l.Importe is null).ToList();

        if (deLista.Any(l => l.PrecioUnitario is null))
        {
            throw new ErrorDominio(
                "precio_offline_incompleto",
                "Con precio offline, todas las líneas tienen que traer su precio; no se admite una mezcla.",
                400);
        }

        if (lineas.Any(l => l.PrecioUnitario is { } precio
                && (precio < 0 || (l.DescuentoUnitario ?? 0m) < 0 || (l.DescuentoUnitario ?? 0m) > precio)))
        {
            throw new ErrorDominio(
                "precio_offline_invalido",
                "El precio y el descuento offline de cada línea tienen que ser mayores o iguales a cero, " +
                "y el descuento no puede superar al precio (un total de línea negativo no es válido).",
                400);
        }

        foreach (var linea in lineas.Where(TraeComboOffline))
        {
            ExigirComboOfflineValido(linea);
        }

        foreach (var linea in lineas.Where(l => l.AjustePorPiso is not null))
        {
            ExigirAjustePorPisoOfflineValido(linea.AjustePorPiso!.Value);
        }

        foreach (var linea in lineas.Where(l => l.DescuentoDeOfertaDeLinea is not null))
        {
            ExigirDescuentoDeLineaOfflineValido(linea);
        }
    }

    /// <summary>El piso que cobró el dispositivo en una línea offline es un importe de línea no negativo, en pesos enteros
    /// (todo importe de venta calculado lo es) y dentro de <c>numeric(14,2)</c>.</summary>
    private static void ExigirAjustePorPisoOfflineValido(decimal ajustePorPiso)
    {
        if (ajustePorPiso < 0m || decimal.Truncate(ajustePorPiso) != ajustePorPiso || ajustePorPiso >= 1_000_000_000_000m)
        {
            throw new ErrorDominio(
                "precio_offline_invalido",
                "El ajuste por piso de una línea offline tiene que ser un importe en pesos enteros mayor o igual a cero.",
                400);
        }
    }

    /// <summary>El piso que el dispositivo ya cobró en la línea (<c>0</c> si no lo informó, p. ej. un paquete anterior). Una
    /// devolución no lleva piso: informarlo es un error y no se descarta en silencio.</summary>
    private static decimal AjustePorPisoDelDispositivo(LineaDeVenta linea, int signoTipoComprobante)
    {
        if (linea.AjustePorPiso is not { } ajuste)
        {
            return 0m;
        }

        if (signoTipoComprobante <= 0 && ajuste != 0m)
        {
            throw new ErrorDominio(
                "ajuste_por_piso_no_admitido_en_devolucion", "Una devolución no lleva ajuste por piso.", 400);
        }

        return ajuste;
    }

    /// <summary>Descuento de oferta de línea de una línea offline (oferta "solo múltiplos"): va en lugar del descuento
    /// unitario, nunca en una línea por importe (no lleva ofertas), y queda entre cero y el bruto de las unidades fuera de
    /// combo, así el neto de esas unidades nunca es negativo. Corre después de <see cref="ExigirComboOfflineValido"/>:
    /// las unidades de combo ya están dentro de la cantidad de la línea.</summary>
    private static void ExigirDescuentoDeLineaOfflineValido(LineaDeVenta linea)
    {
        var descuento = linea.DescuentoDeOfertaDeLinea!.Value;
        var unidadesConOferta = linea.Cantidad - (linea.UnidadesConsumidasPorCombo ?? 0m);

        if (linea.DescuentoUnitario is not null
            || linea.Importe is not null
            || descuento < 0m
            || descuento > unidadesConOferta * linea.PrecioUnitario!.Value)
        {
            throw new ErrorDominio(
                "precio_offline_invalido",
                "El descuento de oferta de línea va en lugar del descuento unitario, no en una línea por importe, y tiene " +
                "que estar entre cero y el bruto de las unidades fuera de combo.",
                400);
        }
    }

    /// <summary>Combo que trae una línea offline (feature combos): los tres datos o ninguno
    /// (<c>combo_offline_incompleto</c>), con unidades mayores a cero, hasta la cantidad de la línea y de a lo sumo tres
    /// decimales (<see cref="ReglaDeCantidadDeVenta.DecimalesMaximosDePeso"/>), una parte del
    /// combo (importe de línea) de a lo sumo dos decimales, no negativa y que no supere el bruto de las unidades
    /// consumidas, y un id positivo (<c>combo_offline_invalido</c>). Que el id exista en el tenant NO se exige acá: una
    /// venta que el dispositivo ya cobró no se rechaza por eso (ver <see cref="ResolverCombosOfflineExistentesAsync"/>).
    /// Tampoco se compara con la unidad de venta ACTUAL del artículo: el dispositivo ya cobró con la que tenía en su
    /// instantánea, y un cambio posterior no puede dejar la venta sin subir.</summary>
    private static void ExigirComboOfflineValido(LineaDeVenta linea)
    {
        if (linea.UnidadesConsumidasPorCombo is not { } unidades
            || linea.AhorroDeCombo is not { } ahorro
            || linea.IdCombo is not { } idCombo)
        {
            throw new ErrorDominio(
                "combo_offline_incompleto",
                "Los datos de combo de una línea van completos (unidades, ahorro, idCombo) o no van.",
                400);
        }

        // El bruto de las unidades consumidas se calcula al final del cortocircuito: unidades fuera de (0, Cantidad] no
        // llegan a la multiplicación por el precio.
        if (unidades <= 0m
            || unidades > linea.Cantidad
            || decimal.Round(unidades, ReglaDeCantidadDeVenta.DecimalesMaximosDePeso) != unidades
            || ahorro < 0m
            || decimal.Round(ahorro, 2) != ahorro
            || idCombo <= 0
            || ahorro > Math.Round(unidades * linea.PrecioUnitario!.Value, 2, MidpointRounding.AwayFromZero))
        {
            throw new ErrorDominio(
                "combo_offline_invalido",
                "Las unidades de combo tienen que ser mayores a cero, de hasta tres decimales y no superar la cantidad de la línea, el ahorro " +
                "estar entre 0 y el bruto de esas unidades (a lo sumo dos decimales) y el id de combo ser positivo.",
                400);
        }
    }

    /// <summary>La dirección que pide el operador manda; en una venta con envío que no trae una, el comprobante lleva el
    /// domicilio actual del cliente, que una venta con número pre-asignado puede no tener.</summary>
    private static string? DireccionDeEntrega(SolicitudDeVenta solicitud, Cliente cliente) =>
        NormalizarOpcional(solicitud.DireccionEntrega)
        ?? (solicitud.ConEnvio ? NormalizarOpcional(cliente.Domicilio) : null);

    private static string? NormalizarOpcional(string? valor)
    {
        var limpio = valor?.Trim();
        return string.IsNullOrEmpty(limpio) ? null : limpio;
    }

    private async Task<ComprobanteVenta> BuscarComprobanteAsync(int id, CancellationToken ct) =>
        await db.ComprobantesVenta.FirstOrDefaultAsync(c => c.Id == id, ct)
            ?? throw ErrorDominio.NoEncontrado($"No existe el comprobante {id}.");

    private int ExigirTenantDeLaSesion() =>
        contexto.IdTenant
            // OperacionDePos (capa de API) ya exige un actor de tenant (Vendedor/Supervisor/
            // Admin) — un actor de plataforma nunca llega hasta acá. Defensa en profundidad, no
            // un camino alcanzable en operación normal.
            ?? throw new InvalidOperationException(
                "ServicioDeVentas requiere un actor de tenant; OperacionDePos no admite plataforma.");

    /// <summary>Design decisión (stage-12 slice 7, actualizada en slice 8): para el checkout recién
    /// emitido, <paramref name="planItems"/> trae el lote ya resuelto en la fase de decisión (mismo
    /// orden/índice que <paramref name="items"/>, uno a uno vía <c>Orden</c>) y lo proyecta acá; para
    /// una relectura sin plan a mano (reprint, idempotencia de
    /// <see cref="BuscarPorNumeroComprometidoAsync"/>) cae al valor ya persistido en la entidad —
    /// desde slice 8 ambos caminos devuelven el MISMO <c>id_lote</c> (el snapshot de
    /// <c>items_comprobante_venta.id_lote</c> ya se escribe en <see cref="EjecutarTransaccionAsync"/>),
    /// el fallback queda solo por si algún día <paramref name="planItems"/> falta.</summary>
    private static ComprobanteEmitido Proyectar(
        ComprobanteVenta comprobante, IReadOnlyList<ItemComprobanteVenta> items, IReadOnlyList<Cobro> pagos,
        IReadOnlyList<LineaDelPlan>? planItems = null)
    {
        var itemsEmitidos = items
            .OrderBy(i => i.Orden)
            .Select(i =>
            {
                var planItem = planItems?[i.Orden - 1];
                return new ItemEmitido(
                    i.Orden, i.IdArticulo, i.Descripcion, i.CodigoBarra, i.IdArea, i.IdListaPrecio, i.IdOferta,
                    i.IdAlicuotaIva, i.PorcentajeIva, i.Cantidad, i.PrecioUnitario, i.Descuento,
                    i.AjusteManualPorcentaje, i.AjusteManual, i.Total,
                    planItem?.IdLote ?? i.IdLote, planItem?.CodigoLote, planItem?.LoteVencido ?? false,
                    planItem?.PrecioDiscrepante ?? false, i.IdCombo, i.PorImporte);
            })
            .ToList();

        return ProyectarConItems(comprobante, itemsEmitidos, pagos);
    }

    /// <summary>OD10: overload para el detalle de un <c>TXR</c>, que ya llega proyectado a
    /// <see cref="ItemEmitido"/> (join de <c>items_remito</c>, <see cref="ObtenerItemsDeTxrAsync"/>)
    /// en vez de a partir de <see cref="ItemComprobanteVenta"/> — mismo tail de proyección del
    /// header/pagos, distinto origen de items.</summary>
    private static ComprobanteEmitido Proyectar(
        ComprobanteVenta comprobante, IReadOnlyList<ItemEmitido> items, IReadOnlyList<Cobro> pagos) =>
        ProyectarConItems(comprobante, items, pagos);

    /// <summary>judgment-day slice-8 ronda 2 (juez A, SUGGESTION): tail común de las dos
    /// sobrecargas de <see cref="Proyectar"/> — los 9 campos del header y el mapping de pagos eran
    /// duplicados verbatim entre ambas; un campo futuro ahora se agrega en UN solo lugar.</summary>
    private static ComprobanteEmitido ProyectarConItems(
        ComprobanteVenta comprobante, IReadOnlyList<ItemEmitido> items, IReadOnlyList<Cobro> pagos) => new(
        comprobante.Id, comprobante.Numero,
        NumeroDeComprobante.Formatear(comprobante.IdPuntoVenta, comprobante.Numero),
        comprobante.Estado, comprobante.Fecha, comprobante.IdPuntoVenta, comprobante.IdCliente,
        comprobante.IdComprobanteAsociado, comprobante.Subtotal, comprobante.DescuentoTotal,
        comprobante.DescuentoManualTotal, comprobante.RecargoManualTotal, comprobante.Total,
        comprobante.DireccionEntrega, comprobante.Observaciones,
        items,
        pagos
            .Select(p => new PagoEmitido(
                p.IdMedioPago, p.Importe, p.Referencia, p.Vuelto, p.IdCobroMercadoPago, p.VerificacionMercadoPago))
            .ToList(),
        comprobante.IdPresupuestoOrigen, comprobante.FacturaForzada, AjustePorPisoTotal: comprobante.AjustePorPisoTotal);

    // ---- El plan inmutable (design: "PlanDeVenta(immutable)") --------------------------------

    /// <summary><see cref="PrecioDiscrepante"/>/<see cref="PrecioEsperado"/>/
    /// <see cref="DescuentoEsperado"/> (stage-pos-venta-offline-backend): diagnóstico EN MEMORIA
    /// de una venta offline cuyo precio congelado no coincide con lo que el servidor hubiera
    /// cobrado HOY — nunca una columna nueva de <c>items_comprobante_venta</c> (DB CHANGE GATE
    /// evitado a propósito). <c>false</c>/<c>null</c> para toda línea online, mismo default que
    /// <see cref="LoteVencido"/> para no exigirle nada a los call sites preexistentes.</summary>
    private readonly record struct LineaDelPlan(
        int? IdArticulo, string Descripcion, string? CodigoBarra, int? IdArea, int IdListaPrecio, int? IdOferta,
        int IdAlicuotaIva, decimal PorcentajeIva, decimal Cantidad, decimal PrecioUnitario, decimal Descuento,
        decimal Total, bool EsProducto, decimal? CostoUnitario,
        int? IdLote = null, string? CodigoLote = null, bool LoteVencido = false,
        bool PrecioDiscrepante = false, decimal? PrecioEsperado = null, decimal? DescuentoEsperado = null,
        decimal? AjusteManualPorcentaje = null, decimal AjusteManual = 0m, int? IdCombo = null,
        ComboDeAuditoria? ComboDelDispositivo = null, ComboDeAuditoria? ComboEsperado = null,
        bool PorImporte = false, int? IdItemDeOrigen = null, decimal AjustePorPiso = 0m);

    /// <summary>La línea de concepto libre "Envío" ya resuelta: el importe del parámetro <c>importe_envio</c> y la alícuota
    /// del 21 % a snapshotear. Existe solo cuando la venta es con envío y el importe es mayor a cero.</summary>
    private readonly record struct LineaDeEnvio(decimal Importe, int IdAlicuotaIva, decimal PorcentajeIva);

    /// <summary>Marca en <c>MaterializarItems</c> el item que no sale de ninguna línea del pedido (el envío).</summary>
    private const int SinLineaDeOrigen = -1;

    /// <summary>Datos de combo de una línea offline para el rastro de auditoría: lo que trajo el dispositivo
    /// (<see cref="LineaDelPlan.ComboDelDispositivo"/>) y lo que el servidor detectó
    /// (<see cref="LineaDelPlan.ComboEsperado"/>). <see cref="Inexistente"/>: el id del dispositivo no existe en el
    /// tenant.</summary>
    private sealed record ComboDeAuditoria(decimal? Unidades, decimal? Ahorro, int? IdCombo, bool Inexistente);

    private readonly record struct PagoDelPlan(
        int IdMedioPago, ComportamientoMedioPago Comportamiento, decimal Importe, string? Referencia, decimal Vuelto,
        int? IdCobroMercadoPago = null, bool AprobacionManualSinVerificar = false);

    /// <summary>Lo que ve <see cref="ValidadorDePagos"/> en lugar de la referencia de un pago con cobro de Mercado Pago.</summary>
    private const string ReferenciaDeMercadoPago = "mercadopago";

    /// <summary>La referencia que ve el validador: la del cajero, salvo en un pago con cobro o con aprobación manual sin referencia
    /// —en esos la referencia no es obligatoria porque el pago no la tipea nadie o es opcional—.</summary>
    private static string? ReferenciaParaValidar(PagoDeVenta pago) =>
        pago.IdCobroMercadoPago is not null || (pago.AprobacionManualSinVerificar && string.IsNullOrWhiteSpace(pago.Referencia))
            ? ReferenciaDeMercadoPago
            : pago.Referencia;

    private sealed record PlanDeVenta(
        int IdTenant,
        int IdEmpleado,
        int IdTipoComprobante,
        string CodigoTipoComprobante,
        DateTimeOffset Momento,
        int IdPuntoVenta,
        int IdTurnoCaja,
        int IdCliente,
        int? IdComprobanteAsociado,
        IReadOnlyList<LineaDelPlan> Items,
        decimal Subtotal,
        decimal DescuentoTotal,
        decimal DescuentoManualTotal,
        decimal RecargoManualTotal,
        decimal Total,
        IReadOnlyList<PagoDelPlan> Pagos,
        decimal ClienteLimiteCredito,
        bool ClienteCreditoIlimitado,
        string? DireccionEntrega,
        string? Observaciones,
        // stage-17-presupuestos-y-remitos, Slice 3: IdPresupuestoOrigen null ⇒ venta común, CERO
        // statements extra en EjecutarTransaccionAsync/EjecutarAnulacionAsync (design decisión 6).
        // HoyDelPuntoVenta viaja YA resuelto (design decisión 10) — pineado una vez en la fase
        // decide, nunca vuelto a calcular dentro de la transacción reintentable.
        int? IdPresupuestoOrigen = null,
        DateOnly? HoyDelPuntoVenta = null,
        bool LimiteDeCreditoNoValidado = false,
        bool ForzarFactura = false,
        PagoACuentaDelPlan? PagoACuenta = null,
        DevolucionDelTicket? Devolucion = null,
        decimal AjustePorPisoTotal = 0m,
        bool LotesHabilitado = false);

    /// <summary>El recibo (RC) que se lleva el excedente de la venta, con su número ya reservado.</summary>
    private sealed record PagoACuentaDelPlan(
        int IdTipoComprobante, long Numero, decimal ImporteAplicado, IReadOnlyList<PagoDeCuenta> Pagos,
        IReadOnlyDictionary<int, MedioPago> MedioPorId, string Observaciones);
}
