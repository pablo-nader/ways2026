using System.Text.RegularExpressions;
using Ways.Application.Tests.Infraestructura;

namespace Ways.Application.Tests.Abstracciones;

/// <summary>
/// LA CLÁUSULA: cada una de las escrituras no idempotentes de esta corrección corre bajo
/// <c>FabricaDeEstrategiaSinReintento</c> y NO bajo <c>db.Database.CreateExecutionStrategy()</c>.
///
/// Por qué estructural y no solo conductual (<c>mutation-proof-tests</c> regla 13): el mecanismo
/// por el que la propiedad se rompe es un cambio de UNA línea por sitio, y el daño no se ve en la
/// fila que la operación escribe sino en las que DUPLICA ante un reintento de
/// <c>EnableRetryOnFailure(5)</c> — global, configurado en <c>DependencyInjection</c>. La mitad
/// conductual (interceptor que inyecta un <c>40001</c> transitorio sobre la primera escritura,
/// conteo de intentos y conteo exacto de filas) vive en
/// <c>Ways.IntegrationTests.EscriturasSinReintentoTests</c> y solo puede ejercitar un camino por
/// prueba; esta cubre todos los de la lista a la vez y no necesita Docker.
///
/// Cada fila de <see cref="SitiosSinReintento"/> es un sitio del audit: entidades construidas de
/// cero DENTRO del lambda (o números/códigos re-sorteados adentro), sin ninguna clave de
/// idempotencia natural que un reintento pueda usar para no duplicar.
///
/// <para><c>ServicioDeVentas.EmitirAsync</c> NO está en esa lista y tiene su propia prueba abajo:
/// es el único sitio del audit que SÍ conserva el reintento, porque su número precomiteado es una
/// clave de idempotencia real. La forma (a) del skill <c>ef-retry-safe-writes</c> —
/// <c>ChangeTracker.Clear()</c> como primera sentencia del lambda, guarda de commit ambiguo
/// inmediatamente después— es lo que la hace segura, y es exactamente lo que esa prueba
/// congela.</para>
/// </summary>
public class EscriturasSinReintentoEstructuralesTests
{
    /// <summary>Ruta, método y firma exacta de cada escritura sin reintento. La lista está
    /// congelada a propósito: revertir cualquiera de los sitios a la estrategia reintentable
    /// pone esta prueba en rojo NOMBRANDO el método. El aprovisionamiento está partido en dos
    /// métodos y esta lista cubre solo la mitad que crea la estrategia; la mitad que la EJECUTA
    /// tiene su propia prueba más abajo.</summary>
    public static TheoryData<string, string> SitiosSinReintento() => new()
    {
        { "Ways.Application/Clientes/ServicioDeClientes.cs", "CrearAsync" },
        { "Ways.Application/Articulos/ServicioDeArticulos.cs", "CrearAsync" },
        { "Ways.Application/ArticulosBase/ServicioDeArticulosBase.cs", "CrearAsync" },
        { "Ways.Application/ArticulosBase/ServicioDeArticulosBase.cs", "ActualizarAsync" },
        { "Ways.Application/ArticulosBase/ServicioDeArticulosBase.cs", "EliminarAsync" },
        { "Ways.Application/Catalogos/ServicioDeCatalogoDeNombre.cs", "ActualizarAsync" },

        // fix/articulos-lock-referencias: ActualizarAsync pasó a abrir transacción explícita para
        // envolver los 5 chequeos de referencia lockeados (GuardaDeReferencias.BloquearSiEstaVivaAsync)
        // junto con el UPDATE que los usa — un commit ambiguo reintentado releería el artículo con
        // datos ya actualizados por el intento anterior, mismo riesgo que ServicioDeCatalogo.EliminarAsync.
        { "Ways.Application/Articulos/ServicioDeArticulos.cs", "ActualizarAsync" },

        // Guardado completo del artículo: alta y edición con códigos y precios en una transacción. El alta asigna el
        // código interno adentro (un reintento daría de alta un segundo artículo) y la edición lee bajo sus locks lo que
        // un intento anterior pudo haber escrito ya, mismo criterio que CrearAsync y ActualizarAsync.
        { "Ways.Application/Articulos/ServicioDeArticulos.Guardado.cs", "GuardarAltaAsync" },
        { "Ways.Application/Articulos/ServicioDeArticulos.Guardado.cs", "GuardarEdicionAsync" },
        { "Ways.Application/Usuarios/ServicioDeUsuarios.cs", "CrearAsync" },
        { "Ways.Application/Precios/ServicioDePrecios.cs", "AbrirNuevoPrecioAsync" },
        { "Ways.Application/Fiscal/ServicioDeCertificados.cs", "RegistrarAsync" },
        { "Ways.Application/Catalogos/ServicioDeListasPrecio.cs", "CrearAsync" },
        { "Ways.Application/Ofertas/ServicioDeOfertas.cs", "CrearAsync" },
        { "Ways.Application/Ofertas/ServicioDeOfertas.cs", "ActualizarAsync" },

        // judgment-day fix/retry-double-add (item C4): la baja lógica fallaba el propio decision
        // gate del skill — un reintento sobre un commit ambiguo vuelve a leer la oferta por
        // BuscarAsync, que filtra BajaLogica, y responde 404 a una baja que sí tuvo éxito.
        { "Ways.Application/Ofertas/ServicioDeOfertas.cs", "EliminarAsync" },

        { "Ways.Application/Organizacion/ServicioDeAprovisionamiento.cs", "CrearTenantAsync" },

        // stage-desktop-pos: alta de dispositivo — TokenDeDispositivo.GenerarNuevo() no tiene
        // clave de idempotencia (un reintento generaría un secreto/hash NUEVO y duplicaría la
        // fila), mismo criterio que ServicioDeUsuarios.CrearAsync.
        { "Ways.Application/Dispositivos/ServicioDeDispositivos.cs", "CrearAsync" },

        // judgment-day fix/retry-double-add (item C3): el barrido del skill se había declarado
        // completo sobre Ways.Application y este sitio vive en Ways.Infrastructure — Adds de
        // ListaPrecio y Cliente dentro de un lambda reintentable, con el número de Consumidor
        // Final re-sorteado por intento: duplicado SILENCIOSO, ningún índice único lo frena.
        { "Ways.Infrastructure/Persistencia/InicializadorDeBaseDeDatos.cs", "BackfillDeClientesYListasPrecioAsync" },

        // fix/bajas-catalogos-guarda-de-uso: la baja lógica de los 6 catálogos de tenant
        // (áreas/categorías/marcas/grupos/medios de pago/listas de precio) comparte este único
        // método en la base genérica — un reintento sobre un commit ambiguo volvería a leer la
        // fila por BuscarAsync, que filtra la baja lógica, y respondería 404 a una baja que sí
        // tuvo éxito, mismo criterio que ServicioDeOfertas.EliminarAsync.
        { "Ways.Application/Catalogos/ServicioDeCatalogo.cs", "EliminarAsync" },

        // fix/bajas-catalogos-guarda-de-uso: misma razón que la baja de catálogos, para
        // proveedores (entidad dedicada, no extiende ServicioDeCatalogo).
        { "Ways.Application/Proveedores/ServicioDeProveedores.cs", "EliminarAsync" },

        // Pedidos y entregas: la edición que reemplaza el conjunto de días lee el proveedor bajo su FOR UPDATE y concilia las filas
        // vivas contra el pedido; un reintento tras un commit ambiguo releería el conjunto ya reemplazado por el intento anterior.
        { "Ways.Application/Proveedores/ServicioDeProveedores.cs", "ActualizarConPedidosAsync" },

        // Personal: la baja lee la fila bajo su FOR UPDATE y consulta sus referencias (los movimientos de su
        // cuenta); un reintento tras un commit ambiguo respondería 404 a una baja que sí tuvo éxito.
        { "Ways.Application/Plantel/ServicioDePersonal.cs", "EliminarAsync" },

        // Cuentas de tesorería: la edición lee la cuenta bajo su FOR UPDATE para decidir si el saldo inicial puede cambiar,
        // y la baja la lee y consulta sus referencias; un reintento tras un commit ambiguo respondería 404 a una baja que
        // sí tuvo éxito o releería la cuenta ya editada por el intento anterior.
        { "Ways.Application/Caja/ServicioDeCuentasDeTesoreria.cs", "ActualizarAsync" },
        { "Ways.Application/Caja/ServicioDeCuentasDeTesoreria.cs", "EliminarAsync" },

        // Cuenta del personal: carga de horas y ajuste mueven el saldo cacheado y escriben el asiento sin clave de
        // idempotencia; un reintento tras un commit ambiguo duplicaría el movimiento.
        { "Ways.Application/Plantel/ServicioDeCuentaDePersonal.cs", "EscribirAsync" },

        // Carga semanal de horas: bloquea los personales, lee el libro del día y escribe los asientos de diferencia, el saldo
        // y las jornadas sin clave de idempotencia; un reintento tras un commit ambiguo duplicaría los asientos.
        { "Ways.Application/Plantel/ServicioDeCargaSemanalDeHoras.cs", "GuardarSemanaAsync" },

        // Pago de personal: mueve el saldo del personal y el del cliente, y escribe el asiento del libro, el
        // descuento de cuenta corriente, los pagos de sueldos y el egreso de tesorería sin clave de idempotencia;
        // un reintento tras un commit ambiguo pagaría dos veces.
        { "Ways.Application/Plantel/ServicioDePagoDePersonal.cs", "PagarAsync" },

        // stage-gasto-a-compra (PR4): vincular un pago a una compra muta saldo de proveedor y
        // ledger de CC sin ninguna clave de idempotencia — un reintento sobre un commit ambiguo
        // podría re-imputar o re-descontar, mismo criterio que ServicioDePagos.RegistrarAsync/
        // RegistrarDeAdministracionAsync (que ya usan la fábrica, fuera de esta lista porque no
        // son parte del audit original de fix/retry-double-add).
        { "Ways.Application/Pagos/ServicioDePagos.cs", "VincularCompraAsync" },

        // Pagar una compra: crea pago, pago de cuenta corriente y egreso de tesorería sin clave de
        // idempotencia — un reintento sobre un commit ambiguo pagaría dos veces.
        { "Ways.Application/Pagos/ServicioDePagos.cs", "PagarCompraAsync" },

        // Edición y baja de pagos: ajustes de cuenta corriente y de tesorería, recálculo de arqueo y
        // auditoría sin clave de idempotencia — un reintento sobre un commit ambiguo los duplicaría
        // (y la baja reintentada respondería 404 a una baja que sí tuvo éxito).
        { "Ways.Application/Pagos/ServicioDePagos.cs", "EditarAsync" },
        { "Ways.Application/Pagos/ServicioDePagos.cs", "EditarDeAdministracionAsync" },
        { "Ways.Application/Pagos/ServicioDePagos.cs", "EliminarDeAdministracionAsync" },

        // Aplicar y desaplicar un pago: escriben aplicaciones, adoptan el proveedor y, en la adopción, el movimiento de
        // cuenta corriente y el saldo del proveedor sin clave de idempotencia; un reintento tras un commit ambiguo
        // duplicaría la adopción o releería aplicaciones ya liberadas.
        { "Ways.Application/Pagos/ServicioDePagos.Aplicaciones.cs", "AplicarAsync" },
        { "Ways.Application/Pagos/ServicioDePagos.Aplicaciones.cs", "DesaplicarAsync" },
        { "Ways.Application/Pagos/ServicioDePagos.Aplicaciones.cs", "ActualizarAplicacionAsync" },

        // Pagar una compra con aplicaciones y con exceso: crea el pago, adopta pagos sin proveedor y escribe cuenta
        // corriente y tesorería sin clave de idempotencia; un reintento sobre un commit ambiguo pagaría dos veces.
        { "Ways.Application/Pagos/ServicioDePagos.Aplicaciones.cs", "PagarCompraConAplicacionesAsync" },

        // Aplicar y desaplicar el cobro de un recibo a ventas (E7-S2): escriben aplicaciones y auditoría sin clave de
        // idempotencia; un reintento tras un commit ambiguo aplicaría dos veces o respondería 404 a una desaplicación que sí
        // tuvo éxito.
        { "Ways.Application/CuentaCorriente/ServicioDeCobros.cs", "AplicarAsync" },
        { "Ways.Application/CuentaCorriente/ServicioDeCobros.cs", "DesaplicarAsync" },

        // Aplicar y desaplicar el crédito de una nota de crédito de compra a facturas: escriben aplicaciones y auditoría sin clave
        // de idempotencia (y la desaplicación puede revertir un redondeo y mover el saldo del proveedor); un reintento tras un
        // commit ambiguo aplicaría dos veces o respondería 404 a una desaplicación que sí tuvo éxito.
        { "Ways.Application/Compras/ServicioDeAplicacionesDeNotasDeCredito.cs", "AplicarAsync" },
        { "Ways.Application/Compras/ServicioDeAplicacionesDeNotasDeCredito.cs", "DesaplicarAsync" },

        // Cierre en cero por redondeo: escribe un movimiento de cuenta corriente y mueve el saldo del proveedor sin clave de
        // idempotencia; un reintento sobre un commit ambiguo perdonaría o absorbería la diferencia dos veces.
        { "Ways.Application/Pagos/ServicioDePagos.Redondeo.cs", "AjustarRedondeoDeCompraAsync" },
        { "Ways.Application/Pagos/ServicioDePagos.Redondeo.cs", "AjustarRedondeoDePagoAsync" },

        // Reasignación de un pago de sueldo: desplaza saldos resultantes y saldos cacheados de dos libros sin clave de
        // idempotencia; un reintento tras un commit ambiguo los desplazaría dos veces.
        { "Ways.Application/Pagos/ServicioDePagos.Reasignacion.cs", "ReasignarPersonalAsync" },

        // Corrección de las líneas de un pago de personal: mismo camino que la edición administrativa (arqueo, ajuste de
        // tesorería). Anulación de un pago de personal: mueve dos saldos, escribe asientos y da de baja pagos sin clave de
        // idempotencia; un reintento tras un commit ambiguo respondería 409 pago_personal_ya_anulado a una anulación que sí
        // tuvo éxito.
        { "Ways.Application/Pagos/ServicioDePagos.PagosDePersonal.cs", "EditarLineasDePagoDePersonalAsync" },
        { "Ways.Application/Pagos/ServicioDePagos.PagosDePersonal.cs", "AnularPagoDePersonalAsync" },

        // Familias de artículos: editar el nombre y el estado de una familia lee la fila bajo su FOR UPDATE; un
        // reintento tras un commit ambiguo la leería ya editada por el intento anterior, mismo criterio que
        // ServicioDeArticulos.ActualizarAsync.
        { "Ways.Application/Familias/ServicioDeFamilias.cs", "ActualizarAsync" },

        // Sacar un artículo de su familia y disolverla: cambian la pertenencia bajo el lock de membresía exclusivo.
        // Disolver, además, no encontraría la familia ya dada de baja en un reintento tras un commit ambiguo y
        // respondería 404 a una disolución que sí tuvo éxito, el mismo criterio que la baja de una oferta.
        { "Ways.Application/Familias/ServicioDeFamilias.cs", "SacarArticuloAsync" },
        { "Ways.Application/Familias/ServicioDeFamilias.cs", "DisolverAsync" },

        // Agrupar artículos (crear una familia y agregarle artículos comparten este método): agrega la familia y las
        // filas de precio y de auditoría, y muta los artículos que lee dentro del lambda; sin clave de idempotencia, un
        // reintento arrastraría las entidades del intento anterior y duplicaría las filas agregadas.
        { "Ways.Application/Familias/ServicioDeAgrupacionDeFamilias.cs", "AgruparAsync" },

        // Dominios por tenant: el alta agrega la fila y mueve la marca de principal, y la baja y la
        // verificación leen la fila bajo el lock del tenant. Un reintento sobre un commit ambiguo
        // respondería 409 host_duplicado (o 404) a una operación que sí tuvo éxito, el mismo criterio
        // que la baja de una oferta.
        { "Ways.Application/Dominios/ServicioDeDominios.cs", "AgregarAsync" },
        { "Ways.Application/Dominios/ServicioDeDominios.cs", "VerificarAsync" },
        { "Ways.Application/Dominios/ServicioDeDominios.cs", "EliminarAsync" },

        // Vitrinas: guardar, subir el logo y quitarlo. Leen la vitrina bajo el lock del tenant y la agregan si
        // falta: un reintento sobre un commit ambiguo repetiría una escritura que sí tuvo éxito, sin ninguna
        // clave de idempotencia que lo evite.
        { "Ways.Application/Vitrinas/ServicioDeVitrinas.cs", "GuardarAsync" },
        { "Ways.Application/Vitrinas/ServicioDeVitrinas.cs", "GuardarLogoAsync" },
        { "Ways.Application/Vitrinas/ServicioDeVitrinas.cs", "QuitarLogoAsync" },
        { "Ways.Application/Vitrinas/ServicioDeVitrinas.cs", "EliminarAsync" },

        // Tienda online: publicar un artículo y subir o quitar su imagen. Leen la fila bajo el FOR UPDATE del
        // artículo y agregan la imagen si falta: un reintento sobre un commit ambiguo repetiría una escritura que
        // sí tuvo éxito (la subida volvería a leer una fila ya escrita o ya dada de baja), sin clave de
        // idempotencia que lo evite.
        { "Ways.Application/CatalogoOnline/ServicioDeCatalogoWeb.cs", "CambiarDisponibilidadAsync" },
        { "Ways.Application/CatalogoOnline/ServicioDeCatalogoWeb.cs", "GuardarImagenAsync" },
        { "Ways.Application/CatalogoOnline/ServicioDeCatalogoWeb.cs", "QuitarImagenAsync" },

        // Facturación por medio de pago, T5a: emitir el espejo fiscal. Tomar el número e insertar el espejo, consultar y
        // resolver un espejo pendiente, pedir el CAE y resolver la decisión, y cancelarla, mueven un contador de ARCA y el
        // acumulado sin clave de idempotencia: un reintento tras un commit ambiguo quemaría otro número o aplicaría dos veces
        // el débito.
        { "Ways.Application/Fiscal/ServicioDeFacturacionDeVentas.cs", "CrearEspejoAsync" },
        { "Ways.Application/Fiscal/ServicioDeFacturacionDeVentas.cs", "ConsultarEspejoPendienteAsync" },
        { "Ways.Application/Fiscal/ServicioDeFacturacionDeVentas.cs", "SolicitarAsync" },
        { "Ways.Application/Fiscal/ServicioDeFacturacionDeVentas.cs", "CancelarAsync" },

        // Alta de un borrador de compra: encabezado, líneas, alícuotas y percepciones en una sola transacción sin clave
        // de idempotencia; un reintento tras un commit ambiguo duplicaría la compra (o el índice único del número la
        // rechazaría con un 409 falso sobre un alta que sí tuvo éxito).
        { "Ways.Application/Compras/ServicioDeCompras.cs", "CrearBorradorAsync" },

        // Descartar un borrador: toma el lock FOR UPDATE y borra el encabezado con sus hijos; un reintento tras un commit
        // ambiguo respondería 404 a un descarte que sí tuvo éxito.
        { "Ways.Application/Compras/ServicioDeCompras.cs", "DescartarBorradorAsync" },

        // Editar una compra confirmada: asienta diferencias de stock y de cuenta corriente del proveedor y su auditoría sin
        // clave de idempotencia; un reintento tras un commit ambiguo las asentaría dos veces (o respondería 409 a una
        // edición que sí tuvo éxito).
        { "Ways.Application/Compras/ServicioDeCompras.Edicion.cs", "ActualizarConfirmadaAsync" },

        // Ligar una compra ya cargada a una orden de compra: escribe id_orden_compra, re-proyecta la orden y audita sin clave de
        // idempotencia; un reintento tras un commit ambiguo respondería 409 compra_ya_vinculada a una ligadura que sí tuvo éxito.
        { "Ways.Application/Compras/ServicioDeCompras.Vinculacion.cs", "VincularComprasAsync" },

        // Soltar una compra de su orden: la inversa de la anterior; un reintento tras un commit ambiguo respondería 409
        // compra_no_vinculada a una desvinculación que sí tuvo éxito.
        { "Ways.Application/Compras/ServicioDeCompras.Vinculacion.cs", "DesvincularCompraAsync" },

        // Cambio de medios de una venta: da de baja e inserta cobros, mueve el acumulado de facturación, recalcula el arqueo
        // y escribe ajustes de cuenta y auditoría sin clave de idempotencia; un reintento tras un commit ambiguo los repetiría
        // (o respondería 409 cambio_de_medios_sin_diferencia a un cambio que sí tuvo éxito).
        { "Ways.Application/Ventas/ServicioDeCambioDeMedios.cs", "EjecutarAsync" },

        // Corrección administrativa de un retiro (edición y baja): agrega ajustes de tesorería, filas de arqueo y auditoría sin
        // clave de idempotencia; un reintento tras un commit ambiguo los repetiría, y el de una baja respondería 404 a una baja
        // que sí tuvo éxito.
        { "Ways.Application/Caja/ServicioDeRetiros.cs", "EjecutarAsync" },

        // Propuestas del asistente: el alta escribe la propuesta y su fila de auditoría sin clave de idempotencia (un
        // reintento duplicaría la auditoría) y el descarte hace el UPDATE condicional y la auditoría en una transacción.
        { "Ways.Application/Asistente/ServicioDePropuestasAsistente.cs", "CrearAsync" },
        { "Ways.Application/Asistente/ServicioDePropuestasAsistente.cs", "ResolverDescarteAsync" },

        // Confirmar una propuesta: el UPDATE que la reclama no tiene clave de idempotencia; un reintento tras un commit
        // ambiguo encontraría la fila ya confirmada por este mismo intento y respondería un 409 falso sin ejecutarla. Y el
        // revert a pendiente tras un rechazo del ejecutor, por la misma razón.
        { "Ways.Application/Asistente/ServicioDePropuestasAsistente.cs", "ConfirmarAsync" },
        { "Ways.Application/Asistente/ServicioDePropuestasAsistente.cs", "RevertirAsync" },
    };

    /// <summary>
    /// El kill: el cuerpo del método referencia la fábrica sin reintento. Revertir un sitio a
    /// <c>db.Database.CreateExecutionStrategy()</c> deja el cuerpo sin la marca y la prueba falla
    /// diciendo exactamente qué método volvió a ser reintentable.
    /// </summary>
    [Theory]
    [MemberData(nameof(SitiosSinReintento))]
    public void CadaEscrituraNoIdempotenteCorreBajoLaEstrategiaSinReintento(string ruta, string metodo)
    {
        var cuerpo = CuerpoDelMetodo(LeerFuente(ruta), metodo);

        Assert.Contains(
            "FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(",
            cuerpo,
            StringComparison.Ordinal);
    }

    /// <summary>
    /// La otra mitad del mismo enunciado, y la que no es redundante: que la fábrica esté presente
    /// no impide que la estrategia REINTENTABLE siga envolviendo la escritura al lado (una línea
    /// sobreviviente, un segundo <c>ExecuteAsync</c> agregado después). Ninguno de los sitios
    /// puede nombrar <c>CreateExecutionStrategy</c> en absoluto.
    /// </summary>
    [Theory]
    [MemberData(nameof(SitiosSinReintento))]
    public void NingunaEscrituraCorregidaVuelveALaEstrategiaReintentable(string ruta, string metodo)
    {
        var cuerpo = CuerpoDelMetodo(LeerFuente(ruta), metodo);

        Assert.DoesNotContain("CreateExecutionStrategy(", cuerpo, StringComparison.Ordinal);
    }

    /// <summary>
    /// El camino caliente del POS, afirmado pieza por pieza porque las cuatro propiedades se
    /// pueden romper por separado:
    ///
    /// <list type="bullet">
    /// <item>el paso de NUMERACIÓN conserva la estrategia reintentable — reservar de nuevo solo
    /// vuelve a avanzar el contador, nunca duplica una fila;</item>
    /// <item>el paso de ESCRITURA TAMBIÉN reintenta, y ninguna de las dos es la fábrica sin
    /// reintento. El reintento es el ÚNICO consumidor de la clave de idempotencia: un reenvío del
    /// cajero trae una <c>SolicitudDeVenta</c> SIN número y emitiría un segundo comprobante, con
    /// su segundo descuento de stock y sus segundos movimientos de caja y cuenta corriente;</item>
    /// <item><c>db.ChangeTracker.Clear()</c> es la PRIMERA sentencia del lambda reintentado — sin
    /// él, las entidades <c>Added</c> del intento N (comprobante, ítems, pagos) sobreviven y el
    /// intento N+1 agrega un segundo set que el <c>SaveChangesAsync</c> final inserta;</item>
    /// <item>la guarda de commit ambiguo <c>BuscarPorNumeroComprometidoAsync</c> corre
    /// INMEDIATAMENTE después del <c>Clear</c> y ANTES de reinsertar: si el commit anterior sí
    /// llegó a puerto, devuelve el comprobante ya emitido en vez de chocar contra
    /// <c>ux_comprobantes_venta_numero</c>.</item>
    /// </list>
    ///
    /// El <c>Regex</c> de abajo es el kill de las dos últimas a la vez: exige el <c>Clear</c> y la
    /// guarda CONTIGUOS y en ese orden justo después de abrir el lambda, así que mover el
    /// <c>Clear</c> abajo de la guarda, meter cualquier otra sentencia antes, o borrarlo, dejan la
    /// prueba en rojo. Se afirma además que hay EXACTAMENTE TRES <c>CreateExecutionStrategy</c>: la numeración de la venta,
    /// la del recibo del excedente a cuenta (también numeración cruda, reintentable a propósito, y reservada ANTES de abrir
    /// la escritura) y la escritura.
    ///
    /// judgment-day (WARNING, ronda 1): esta prueba ya NO exige una variable
    /// <c>estrategiaNumeracion</c> declarada afuera del ternario y usada igual en los dos
    /// casos — esa forma obligaba a construir una estrategia reintentable que el branch
    /// <c>NumeroPreasignado</c> nunca usa, solo para que este conteo textual la viera. La forma
    /// nueva construye la estrategia INLINE, dentro del <c>:</c> del ternario — el
    /// <see cref="Regex"/> de <c>ramaDeNumeracion</c> de abajo audita exactamente eso: que el
    /// branch <c>NumeroPreasignado</c> llama a <c>ExigirNumeroPreasignadoPropioAsync</c> sin pasar
    /// por ninguna estrategia, y que el otro branch envuelve
    /// <c>AsignadorDeNumeroComprobante.AsignarComprometidoAsync</c> con
    /// <c>db.Database.CreateExecutionStrategy()</c>, nunca con la fábrica sin reintento —
    /// mutar cualquiera de las dos mitades del ternario (borrar el wrap, o cambiarlo por
    /// <c>FabricaDeEstrategiaSinReintento</c>) pone esta prueba en rojo.
    /// </summary>
    [Fact]
    public void LaVentaNumeraYEscribeConReintentoConElTrackerLimpioAntesDeLaGuardaDeCommitAmbiguo()
    {
        var cuerpo = CuerpoDelMetodo(
            LeerFuente("Ways.Application/Ventas/ServicioDeVentas.cs"), "EmitirAsync");

        var reintentables = Regex.Matches(
            cuerpo, @"CreateExecutionStrategy\(\)", RegexOptions.None, TimeSpan.FromSeconds(5));

        Assert.Equal(3, reintentables.Count);
        // La LLAMADA, no el nombre suelto: el doc-comment del método explica por qué este sitio no
        // usa la fábrica, y nombrarla ahí no la invoca.
        Assert.DoesNotContain(
            "FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(", cuerpo, StringComparison.Ordinal);

        var ramaDeNumeracion = new Regex(
            @"solicitud\.NumeroPreasignado is \{ \} numeroPreasignado\s*"
            + @"\?\s*await ExigirNumeroPreasignadoPropioAsync\([^;]*?\)\s*"
            + @":\s*await db\.Database\.CreateExecutionStrategy\(\)\.ExecuteAsync\(async \(\) =>\s*"
            + @"await AsignadorDeNumeroComprobante\.AsignarComprometidoAsync\(",
            RegexOptions.None,
            TimeSpan.FromSeconds(5));
        Assert.Matches(ramaDeNumeracion, cuerpo);

        Assert.Contains(
            "var estrategia = db.Database.CreateExecutionStrategy();",
            cuerpo,
            StringComparison.Ordinal);

        Assert.Matches(
            new Regex(
                @"var numeroRc = await db\.Database\.CreateExecutionStrategy\(\)\.ExecuteAsync\(async \(\) =>\s*"
                + @"await AsignadorDeNumeroComprobante\.AsignarComprometidoAsync\(",
                RegexOptions.None,
                TimeSpan.FromSeconds(5)),
            cuerpo);

        var numeracion = Posicion(cuerpo, "var numero = solicitud.NumeroPreasignado is { } numeroPreasignado");
        var numeracionDelRecibo = Posicion(cuerpo, "var numeroRc = await db.Database.CreateExecutionStrategy()");
        var escritura = Posicion(cuerpo, "var estrategia = db.Database.CreateExecutionStrategy();");

        Assert.True(numeracion < numeracionDelRecibo && numeracionDelRecibo < escritura,
            "El número del recibo se compromete después del de la venta y ANTES de abrir la escritura.");
        var limpieza = Posicion(cuerpo, "db.ChangeTracker.Clear();");
        var guarda = Posicion(cuerpo, "await BuscarPorNumeroComprometidoAsync(");
        var transaccion = Posicion(cuerpo, "await EjecutarTransaccionAsync(");

        Assert.True(numeracion < escritura, "El número se compromete ANTES de abrir la escritura.");
        Assert.True(escritura < limpieza, "El tracker se limpia DENTRO del lambda reintentado.");
        Assert.True(limpieza < guarda, "El ChangeTracker.Clear() corre ANTES de la guarda.");
        Assert.True(guarda < transaccion, "La guarda de commit ambiguo corre ANTES de reinsertar.");

        Assert.Matches(
            new Regex(
                @"estrategia\.ExecuteAsync\(async \(\) =>\s*\{\s*db\.ChangeTracker\.Clear\(\);\s*"
                + @"var existente = await BuscarPorNumeroComprometidoAsync\(",
                RegexOptions.None,
                TimeSpan.FromSeconds(5)),
            cuerpo);
    }

    /// <summary>
    /// La segunda mitad del sitio del aprovisionamiento. <c>CrearTenantAsync</c> crea la estrategia
    /// sin reintento pero quien la EJECUTA es <c>EjecutarAprovisionamientoAsync</c>, que la recibe
    /// por parámetro (judgment-day fix/retry-double-add, ronda final): un mutante que ignore ese
    /// parámetro y llame a <c>db.Database.CreateExecutionStrategy()</c> deja intacta la primera
    /// mitad y pasa las dos pruebas de la lista congelada. Se lee el método ENTERO, no solo el
    /// cuerpo del lambda, porque el mutante vive en la cabecera de la expresión, antes de la
    /// primera llave.
    /// </summary>
    [Fact]
    public void ElAprovisionamientoEjecutaLaEstrategiaSinReintentoQueRecibe()
    {
        var fuente = LeerFuente("Ways.Application/Organizacion/ServicioDeAprovisionamiento.cs");
        var ejecutor = MetodoCompleto(fuente, "EjecutarAprovisionamientoAsync");
        var creador = CuerpoDelMetodo(fuente, "CrearTenantAsync");

        Assert.DoesNotContain("CreateExecutionStrategy(", ejecutor, StringComparison.Ordinal);
        Assert.Contains("IExecutionStrategy estrategia,", ejecutor, StringComparison.Ordinal);
        Assert.Contains("await estrategia.ExecuteAsync(", ejecutor, StringComparison.Ordinal);
        Assert.Matches(
            new Regex(
                @"EjecutarAprovisionamientoAsync\(\s*estrategia,",
                RegexOptions.None,
                TimeSpan.FromSeconds(5)),
            creador);
    }

    private static string LeerFuente(string rutaRelativa) =>
        File.ReadAllText(Path.Combine(
            RaizDelRepositorio.Resolver(), "src", Path.Combine(rutaRelativa.Split('/'))));

    private static int Posicion(string cuerpo, string marca)
    {
        var indice = cuerpo.IndexOf(marca, StringComparison.Ordinal);
        Assert.True(indice >= 0, $"No se encontró '{marca}' en el cuerpo del método.");
        return indice;
    }

    /// <summary>Desde la firma hasta la llave que cierra el primer bloque: para un método de
    /// expresión (<c>=&gt; await estrategia.ExecuteAsync(async () =&gt; { ... })</c>) incluye la
    /// cabecera, que <see cref="CuerpoDelMetodo"/> saltea.</summary>
    private static string MetodoCompleto(string fuente, string nombre)
    {
        var firma = Firma(fuente, nombre);
        var apertura = fuente.IndexOf('{', firma.Index);

        return fuente[firma.Index..(apertura + CuerpoDelMetodo(fuente, nombre).Length)];
    }

    private static Match Firma(string fuente, string nombre)
    {
        var firma = Regex.Match(
            fuente,
            $@"(?:public|private|internal|protected)\s+(?:override\s+)?async\s+Task(?:<[^>]+>)?\s+{Regex.Escape(nombre)}\s*\(",
            RegexOptions.None,
            TimeSpan.FromSeconds(5));

        Assert.True(firma.Success, $"No se encontró el método {nombre}.");
        return firma;
    }

    /// <summary>Extrae el cuerpo de un método por conteo de llaves desde su firma — mismo criterio
    /// que <c>BajasEstructuralesTests</c>, pero admitiendo <c>override</c>, un tipo de retorno
    /// genérico (<c>Task&lt;T&gt;</c>) y cualquier modificador de acceso: el sitio del backfill de
    /// <c>InicializadorDeBaseDeDatos</c> es <c>private</c>, no <c>public</c> como los diez
    /// servicios.</summary>
    private static string CuerpoDelMetodo(string fuente, string nombre)
    {
        var firma = Firma(fuente, nombre);
        var apertura = fuente.IndexOf('{', firma.Index);
        var profundidad = 0;

        for (var i = apertura; i < fuente.Length; i++)
        {
            profundidad += fuente[i] switch { '{' => 1, '}' => -1, _ => 0 };

            if (profundidad == 0)
            {
                return fuente[apertura..(i + 1)];
            }
        }

        throw new InvalidOperationException($"El método {nombre} no cierra sus llaves.");
    }
}
