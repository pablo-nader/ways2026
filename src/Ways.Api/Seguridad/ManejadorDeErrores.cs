using System.Text.Json;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using Ways.Application.Abstracciones;
using Ways.Application.Familias;
using Ways.Domain.Common;

namespace Ways.Api.Seguridad;

/// <summary>
/// Traduce a ProblemDetails con un código estable los <see cref="ErrorDominio"/>, los rechazos del
/// binding de la solicitud y las excepciones de base de datos que tienen clasificación; cualquier otra
/// excepción sale como un 500 genérico sin filtrar detalles internos.
/// </summary>
public class ManejadorDeErrores(
    IProblemDetailsService problemDetails,
    ILogger<ManejadorDeErrores> log) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(
        HttpContext contexto, Exception excepcion, CancellationToken ct)
    {
        var (estado, titulo, codigo) = excepcion switch
        {
            ErrorDominio e => (e.EstadoHttp, e.Message, e.Codigo),

            // El binding del endpoint rechazó la solicitud antes de llegar al servicio (Program.cs fija
            // ThrowOnBadRequest para que la excepción llegue acá en todos los entornos). El mensaje de la
            // excepción no se expone porque nombra tipos y parámetros internos. Una JsonException que no
            // viene envuelta por el binding es un error del servidor (por ejemplo, un parámetro guardado
            // que no deserializa) y sigue en el 500.
            BadHttpRequestException { InnerException: JsonException } =>
                (StatusCodes.Status400BadRequest, "Los datos enviados no tienen el formato esperado.", "cuerpo_invalido"),

            BadHttpRequestException rechazo =>
                (rechazo.StatusCode, "La solicitud no es válida.", "solicitud_invalida"),

            // Camino EF SaveChangesAsync: Npgsql envuelve la excepción en DbUpdateException.
            // ClasificarPostgresException (helper compartido, más abajo) es la ÚNICA fuente de
            // verdad de la clasificación — este brazo y el de abajo (camino raw-ADO) llaman
            // exactamente al mismo método, misma prioridad de resolución, mismo resultado para
            // el mismo SqlState/ConstraintName.
            DbUpdateException { InnerException: PostgresException pgEnvuelta }
                when ClasificarPostgresException(pgEnvuelta, log) is { } backstopEf =>
                backstopEf,

            // fix(raw-ado): camino raw-ADO (conexion.CreateCommand() en ServicioDeVentas/
            // ServicioDeCompras/ServicioDeStock/ServicioDeLotes) — Npgsql tira PostgresException
            // PELADA, nunca envuelta en DbUpdateException (esa envoltura es específica de
            // SaveChangesAsync). Sin este brazo, cualquier violación de constraint disparada
            // desde uno de esos statements crudos caía derecho al catch-all de abajo como 500
            // error_interno — detectado dos veces en el judgment-day de la etapa 12
            // (ck_movimientos_stock_cantidad_no_cero y fk_stock_lotes_lote). Mismo helper que el
            // brazo de arriba: un solo lugar de verdad para los dos caminos de escritura.
            PostgresException pgCruda when ClasificarPostgresException(pgCruda, log) is { } backstopCrudo =>
                backstopCrudo,

            // ef-retry-safe-writes regla 4 (el "residual declarado" de la forma (b)): un fallo
            // TRANSITORIO que escapa de una escritura sin reintento es un COMMIT AMBIGUO — el
            // servidor pudo haber comiteado y perdido el ACK al cortarse la conexión. Como 500
            // error_interno la pantalla decía "error inesperado" y el operador reintentaba a
            // ciegas sobre algo que quizás ya se escribió; como 503 la copia manda a verificar el
            // listado primero.
            //
            // Estos tres brazos son la ÚNICA clasificación de lo transitorio. Viven acá y no
            // dentro de ClasificarPostgresException —donde el primero de ellos nació— porque la
            // copia depende del MÉTODO HTTP (RespuestaDeFalloTransitorio, más abajo) y ese helper
            // es estático y ciego al contexto. La POSICIÓN es la misma que tenía el brazo
            // desplazado: DESPUÉS de los dos brazos de ClasificarPostgresException (toda
            // clasificación determinística —23505/23514/23503/22003— sigue ganando) y ANTES de
            // DbUpdateConcurrencyException. Lo que SÍ cambió es el tipo: el brazo original
            // pescaba PostgresException y este pesca NpgsqlException (su base), para cubrir la
            // conexión cortada sin SqlState. El único caso que resolvería distinto sería una
            // DbUpdateConcurrencyException envolviendo una NpgsqlException transitoria pelada, y EF
            // no construye esa combinación: la de concurrencia nace de un conteo de filas, sin
            // excepción de proveedor adentro.
            //
            // Cubren los tres shapes con los que el fallo llega: envuelto por SaveChangesAsync,
            // pelado desde un statement raw-ADO (una conexión cortada tira NpgsqlException PELADA,
            // sin SqlState ninguno — la forma más común del commit ambiguo), y envuelto por EF
            // cuando los cinco reintentos se agotan.
            DbUpdateException { InnerException: NpgsqlException npgsqlEnvuelta }
                when FallosTransitorios.EsTransitorio(npgsqlEnvuelta) =>
                RespuestaDeFalloTransitorio(contexto),

            NpgsqlException npgsqlCrudo when FallosTransitorios.EsTransitorio(npgsqlCrudo) =>
                RespuestaDeFalloTransitorio(contexto),

            // Cuando EnableRetryOnFailure(5) agota sus cinco intentos, EF NO propaga el fallo
            // transitorio: lo envuelve en RetryLimitExceededException, que no es ni
            // DbUpdateException ni NpgsqlException y caía derecho al 500 de abajo. Es justo el
            // caso peor —cinco commits potencialmente ambiguos, no uno—, así que es el que más
            // necesita la copia. Se desenvuelve la cadena entera (EsTransitorioEnLaCadena) porque
            // el InnerException puede ser tanto la NpgsqlException pelada como una
            // DbUpdateException que a su vez la envuelve.
            RetryLimitExceededException agotada
                when FallosTransitorios.EsTransitorioEnLaCadena(agotada) =>
                RespuestaDeFalloTransitorio(contexto),

            // Defensa en profundidad genérica (judgment-day, item 2, stage-4-ofertas): EF
            // interpreta un UPDATE/DELETE que afecta 0 filas de las esperadas (en vez de la 1
            // esperada por su predicado de PK) como un conflicto de concurrencia y lanza
            // DbUpdateConcurrencyException — p.ej. un segundo escritor cuyo DELETE apunta a filas
            // que otro escritor ya borró y comiteó primero. Sin este caso, eso llegaba como 500
            // crudo en vez de un 409 traducido.
            //
            // Colocado ACÁ, DESPUÉS del brazo `DbUpdateException { InnerException:
            // PostgresException }` de arriba y ANTES del catch-all `_`, en vez de arriba de todo
            // junto a `ErrorDominio`: como `DbUpdateConcurrencyException` DERIVA de
            // `DbUpdateException`, esta posición es la única que estructuralmente GARANTIZA que
            // nunca puede eclipsar ese caso más específico (que exige además un `InnerException`
            // de tipo `PostgresException` clasificable — si alguna vez `DbUpdateConcurrencyException`
            // llegara a traer ese mismo shape de `InnerException`, el switch ya lo habría resuelto
            // arriba antes de llegar acá). Genérico a propósito (no ofertas-específico): cualquier
            // replace-set/edición concurrente que EF detecte como "0 filas afectadas" en
            // cualquier tabla cae acá con el mismo código estable.
            DbUpdateConcurrencyException =>
                (StatusCodes.Status409Conflict, "El registro fue modificado por otra operación concurrente; reintentá la operación.", "edicion_concurrente"),

            _ => (StatusCodes.Status500InternalServerError,
                  "Ocurrió un error inesperado.",
                  "error_interno")
        };

        if (estado >= 500)
        {
            log.LogError(excepcion, "Error no controlado en {Ruta}.", contexto.Request.Path);
        }
        else if (excepcion is BadHttpRequestException)
        {
            // El cliente recibe un título fijo: el parámetro y la ruta JSON que fallaron quedan solo acá.
            log.LogInformation(excepcion, "Solicitud rechazada por el binding en {Ruta}.", contexto.Request.Path);
        }

        contexto.Response.StatusCode = estado;

        var problema = new ProblemDetails
        {
            Status = estado,
            Title = titulo,
            Extensions = { ["codigo"] = codigo }
        };

        if (excepcion is ErrorDominioConDatos { Datos.Count: > 0 } conDatos)
        {
            problema.Extensions["datos"] = conDatos.Datos;
        }

        return await problemDetails.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = contexto,
            Exception = excepcion,
            ProblemDetails = problema
        });
    }

    /// <summary>fix(raw-ado): único punto de clasificación de un <see cref="PostgresException"/>
    /// por SqlState/ConstraintName — extraído del switch de <see cref="TryHandleAsync"/> para que
    /// el camino EF (<c>DbUpdateException.InnerException</c>) y el camino raw-ADO (excepción
    /// pelada) llamen exactamente al mismo método, misma prioridad de resolución. Cada <c>when</c>
    /// de acá abajo es EL MISMO chequeo que tenía el `case` original — solo se movió de matchear
    /// contra <c>DbUpdateException { InnerException: PostgresException {...} }</c> a matchear
    /// directo contra <paramref name="pg"/>; el orden entre casos (crítico para los "ordering
    /// trap" documentados en cada uno: exact-match ANTES que el Contains-chain genérico de
    /// <see cref="ClasificarUnicidad"/>) es IDÉNTICO al que tenía el switch antes de esta
    /// extracción — cero cambio de comportamiento en el camino EF, que es el único que corría
    /// hasta ahora.</summary>
    internal static (int EstadoHttp, string Titulo, string Codigo)? ClasificarPostgresException(
        PostgresException pg, ILogger log) =>
        pg switch
        {
            // Backstop de la carrera entre el chequeo previo de `ServicioDeUsuarios` y el
            // `SaveChangesAsync`: dos requests concurrentes pueden pasar el chequeo y chocar
            // recién acá. Traduce el mismo 409 de negocio en vez de dejar pasar un 500 genérico
            // (que además sería un oráculo de enumeración cross-tenant: 409 vs 500 delataría si
            // el mail ya existe en otro tenant).
            // Backstop del pre-chequeo de ServicioDeArticulosBase: una sola base viva por producto, marca y variante. Por
            // nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_articulos_base_combinacion" } =>
                (StatusCodes.Status409Conflict, "Ya existe un artículo base con ese producto, marca y variante.", "articulo_base_duplicado"),

            { SqlState: "23514", ConstraintName: "ck_articulos_base_al_menos_uno" } =>
                (StatusCodes.Status400BadRequest, "El artículo base necesita producto, marca o variante.", "articulo_base_sin_datos"),

            { SqlState: "23514", ConstraintName: "ck_articulos_tamano" } =>
                (StatusCodes.Status400BadRequest, "El tamaño tiene que ser mayor que cero.", "tamano_invalido"),

            { SqlState: "23505", ConstraintName: "ux_usuarios_mail" } =>
                (StatusCodes.Status409Conflict, "El mail ya está en uso.", "mail_duplicado"),

            // Backstop de los pre-chequeos de `ServicioDePersonal`: dos altas o ediciones
            // concurrentes pueden pasar el chequeo y chocar recién en el índice parcial.
            { SqlState: "23505", ConstraintName: "ux_personal_usuario" } =>
                (StatusCodes.Status409Conflict, "Ese usuario ya está vinculado a otro personal.", "usuario_ya_vinculado"),

            // Backstop del pre-chequeo de nombre de `ServicioDeCuentasDeTesoreria`: dos altas o ediciones
            // concurrentes pueden pasar el chequeo y chocar recién en el índice parcial. Por nombre exacto,
            // antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_cuentas_tesoreria_nombre_empresa" } =>
                (StatusCodes.Status409Conflict, "Ya existe una cuenta de tesorería con ese nombre en esta empresa.", "cuenta_tesoreria_duplicada"),

            // Backstops de la conexión con Mercado Pago: el pre-chequeo de `ServicioDeConexionMercadoPago` es una cortesía y los dos
            // índices únicos parciales son el contrato. El callback anónimo traduce estos códigos a una redirección, no a un
            // ProblemDetails. Por nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_conexiones_mercadopago_empresa_activa" } =>
                (StatusCodes.Status409Conflict, "La empresa ya tiene Mercado Pago conectado.", "mercadopago_ya_conectada"),

            { SqlState: "23505", ConstraintName: "ux_conexiones_mercadopago_usuario_activa" } =>
                (StatusCodes.Status409Conflict, "Esa cuenta de Mercado Pago ya está conectada a otra empresa.", "mercadopago_cuenta_en_uso"),

            // Backstop del vínculo de una sucursal con su local de Mercado Pago: el lock por sucursal serializa los registros, así que
            // solo lo alcanza una escritura que no pase por `ServicioDeLocalesMercadoPago`. Por nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_locales_mercadopago_sucursal_usuario" } =>
                (StatusCodes.Status409Conflict, "La sucursal ya está registrada en esa cuenta de Mercado Pago.", "mercadopago_local_duplicado"),

            // Backstop del vínculo de un punto de venta con su caja de Mercado Pago: el lock por punto de venta serializa los registros,
            // así que solo lo alcanza una escritura que no pase por `ServicioDeCajasMercadoPago`. Por nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_cajas_mercadopago_punto_venta_usuario" } =>
                (StatusCodes.Status409Conflict, "El punto de venta ya está registrado en esa cuenta de Mercado Pago.", "mercadopago_caja_duplicada"),

            // Backstop del cobro con Mercado Pago de una venta: el lock por punto de venta serializa las creaciones, así que solo lo
            // alcanza una escritura que no pase por `ServicioDeCobrosMercadoPago`. Por nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_cobros_mercadopago_vivo_numero" or "ux_cobros_mercadopago_intento" } =>
                (StatusCodes.Status409Conflict, "Esa venta ya tiene un cobro con Mercado Pago en curso.", "cobro_mercadopago_en_curso"),

            // Backstop de la orden de Mercado Pago de un cobro: el webhook busca el cobro por el id de la orden en todos los tenants y
            // necesita que sea único. Mercado Pago devuelve una orden distinta por cada clave de idempotencia, así que solo lo alcanza una
            // respuesta repetida para dos cobros o una escritura cruda. Por nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_cobros_mercadopago_orden" } =>
                (StatusCodes.Status409Conflict, "Esa orden de Mercado Pago ya pertenece a otro cobro.", "cobro_mercadopago_orden_duplicada"),

            // Backstop de la importación de un reporte de Mercado Pago (E6): el lock por empresa serializa las subidas y la segunda ve el
            // archivo ya importado (409 antes de escribir), así que solo lo alcanza una escritura que no pase por
            // `ServicioDeConciliacionMercadoPago`. Por nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_conciliaciones_mercadopago_archivo" } =>
                (StatusCodes.Status409Conflict, "Ese archivo ya se importó en esta empresa.", "conciliacion_ya_importada"),

            // Backstop de la confirmación de una fila del reporte (E6): la confirmación toma la fila y el pago con FOR UPDATE y rechaza un
            // pago ya verificado, así que solo lo alcanza una escritura que se salte esos locks. Por nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_filas_conciliacion_mercadopago_cobro" } =>
                (StatusCodes.Status409Conflict, "El pago ya se verificó contra otra fila del reporte.", "conciliacion_pago_ya_verificado"),

            // Backstop del vínculo entre una venta y su cobro de Mercado Pago: la venta toma el cobro con FOR UPDATE y rechaza uno ya
            // ligado, así que solo lo alcanza una escritura que se salte ese lock. Por nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_cobros_mercadopago_comprobante_venta" } =>
                (StatusCodes.Status409Conflict, "El cobro de Mercado Pago ya pagó otra venta.", "cobro_mercadopago_ya_usado"),

            // Backstop de la aprobación del cobro de Mercado Pago: `AplicarOrden` solo aprueba con el id del pago y la venta lo rechaza
            // antes (409 cobro_mercadopago_sin_pago); esto atrapa una escritura cruda de un cobro aprobado sin pago.
            { SqlState: "23514", ConstraintName: "ck_cobros_mercadopago_aprobado_con_pago" } =>
                (StatusCodes.Status409Conflict, "El cobro de Mercado Pago aprobado tiene que traer el id del pago.", "cobro_mercadopago_sin_pago"),

            // Backstop del apartado de un cobro de Mercado Pago: el apartado toma la fila con FOR UPDATE y rechaza un cobro ya ligado a una
            // venta, así que esto atrapa una escritura que se salte ese lock (un sin_venta sin fecha, sin pago o ligado a una venta).
            { SqlState: "23514", ConstraintName: "ck_cobros_mercadopago_sin_venta" } =>
                (StatusCodes.Status409Conflict, "El cobro de Mercado Pago no se puede apartar: ya pagó una venta o no está aprobado.", "cobro_mercadopago_ya_usado"),

            // Backstop de la verificación de un pago de Mercado Pago (E5): la venta fija la marca desde el cobro o la aprobación manual y
            // valida su forma antes (400 cobro_mercadopago_requerido, cobro_mercadopago_y_aprobacion_manual, aprobacion_manual_*); esto
            // atrapa una escritura cruda con una marca fuera de catálogo o que contradice el cobro ligado.
            { SqlState: "23514", ConstraintName: "ck_cobros_verificacion_mercadopago" or "ck_cobros_verificacion_mercadopago_cobro" } =>
                (StatusCodes.Status400BadRequest, "La verificación del pago de Mercado Pago no es válida.", "verificacion_mercadopago_invalida"),

            // Backstop de la idempotencia del cierre de turno: un segundo cierre que llegara a escribir las filas de la cuenta
            // del mismo turno y medio choca acá. La primera defensa es el UPDATE guardado por estado, que ya responde
            // turno_ya_cerrado; este caso devuelve el mismo 409 si esa defensa se saltara. Supone que solo el cierre de turno escribe filas
            // cubiertas por este índice (cobro, comisión y retenciones con turno): un escritor futuro de esos tipos con turno que choque
            // acá recibiría este mensaje equivocado y tendría que tener su propio caso. Por nombre exacto, antes de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_movimientos_cuenta_cierre" } =>
                (StatusCodes.Status409Conflict, "El turno ya está cerrado.", "turno_ya_cerrado"),

            // E3-S1a: una sola aplicación viva por par pago-compra. El servicio escribe una por (pago, compra) y los
            // escritores se serializan con el FOR UPDATE de la compra, así que este índice es solo el respaldo de una
            // escritura que se salte ese lock.
            { SqlState: "23505", ConstraintName: "ux_aplicaciones_pago_pago_compra" } =>
                (StatusCodes.Status409Conflict, "Ese pago ya está aplicado a esa compra.", "aplicacion_duplicada"),

            // Una sola aplicación viva por par nota de crédito-factura. El servicio agranda la fila existente y los escritores
            // se serializan con el FOR UPDATE de las facturas y de la nota, así que este índice es solo el respaldo de una
            // escritura que se salte esos locks.
            { SqlState: "23505", ConstraintName: "ux_aplicaciones_nota_credito_compra_par" } =>
                (StatusCodes.Status409Conflict, "Esa nota de crédito ya está aplicada a esa factura.",
                    "aplicacion_nota_de_credito_duplicada"),

            // E7-S2: una sola aplicación viva por par recibo-venta. El servicio agranda la fila existente y los escritores
            // se serializan con el FOR UPDATE de los dos comprobantes, así que este índice es solo el respaldo de una
            // escritura que se salte esos locks.
            { SqlState: "23505", ConstraintName: "ux_aplicaciones_cobro_cobro_venta" } =>
                (StatusCodes.Status409Conflict, "Ese recibo ya está aplicado a esa venta.", "aplicacion_cobro_duplicada"),

            // Una sola anulación por pago de personal. La anulación lo revisa bajo el lock de la fila del personal, así que
            // este índice es el respaldo de una escritura que se salte ese lock.
            { SqlState: "23505", ConstraintName: "ux_movimientos_personal_movimiento_anulado" } =>
                (StatusCodes.Status409Conflict, "El pago ya está anulado.", "pago_personal_ya_anulado"),

            { SqlState: "23505", ConstraintName: "ux_personal_cliente" } =>
                (StatusCodes.Status409Conflict, "Ese cliente ya está vinculado a otro personal.", "cliente_ya_vinculado"),

            // Mismo backstop que el de arriba, para la otra unicidad de `usuarios`
            // (`usuario` por tenant, ADR-7): la misma carrera entre el chequeo previo de
            // `ServicioDeUsuarios` y el `SaveChangesAsync` puede chocar acá.
            { SqlState: "23505", ConstraintName: "ux_usuarios_usuario" } =>
                (StatusCodes.Status409Conflict, "El usuario ya existe.", "usuario_duplicado"),

            // stage-5-pos-ventas (Slice 3, task 3.10, db-error-backstops, design: Backstop Map
            // — "ordering trap"): ux_comprobantes_venta_numero tiene que resolverse ANTES de
            // llegar a ClasificarUnicidad (el caso genérico de más abajo) — su nombre contiene
            // "_numero", así que la rama genérica de esa substring (backstop de
            // ux_clientes_numero, "Ya existe un cliente con ese número") lo atraparía primero y
            // lo clasificaría mal. Exact-match acá, ARRIBA del caso genérico, mismo criterio
            // que el trap "_codigo_interno"/"codigos_barra" vs. "_codigo" dentro de esa
            // función — la diferencia es que ese trap se resuelve DENTRO de ClasificarUnicidad
            // (mismo Contains-chain) y este tiene que resolverse ANTES de siquiera llamarla.
            { SqlState: "23505", ConstraintName: string uxComprobante }
                when string.Equals(uxComprobante, "ux_comprobantes_venta_numero", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un comprobante con ese número en este punto de venta y tipo.", "numero_de_comprobante_duplicado"),

            // stage-8-compras-transferencias-inventario (Slice 1, task 1.10, db-error-backstops,
            // design: Backstop Map — "ordering trap"): mismo tratamiento que
            // ux_comprobantes_venta_numero de arriba — su nombre contiene "_numero", así que
            // tiene que resolverse por nombre EXACTO acá, ANTES de ClasificarUnicidad (que lo
            // clasificaría como "numero_duplicado", el mensaje de ux_clientes_numero).
            { SqlState: "23505", ConstraintName: string uxCompra }
                when string.Equals(uxCompra, "ux_comprobantes_compra_numero_externo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe una compra con ese número de comprobante para este proveedor y tipo.", "compra_duplicada"),

            // stage-8-compras-transferencias-inventario (Slice 1, task 1.10, db-error-backstops,
            // design: Backstop Map): orden es server-asignado dentro del replace-set (Slice 2) —
            // exención documentada de prueba de carrera, misma familia que
            // ux_items_comprobante_venta_orden.
            { SqlState: "23505", ConstraintName: string uxOrdenCompra }
                when string.Equals(uxOrdenCompra, "ux_items_comprobante_compra_orden", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un ítem con ese orden en esta compra.", "orden_de_item_duplicado"),

            // Cada alícuota sale una sola vez porque el servidor agrupa las líneas por alícuota y
            // reemplaza el desglose completo bajo el lock del borrador — exención documentada de
            // prueba de carrera, misma familia que ux_items_comprobante_compra_orden.
            { SqlState: "23505", ConstraintName: string uxAlicuotaCompra }
                when string.Equals(uxAlicuotaCompra, "ux_alicuotas_comprobante_compra_alicuota", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe esa alícuota en el desglose de IVA de esta compra.", "alicuota_de_compra_duplicada"),

            // Una percepción por tipo y comprobante: el servidor valida duplicados antes de escribir
            // y reemplaza el conjunto completo bajo el lock del borrador — exención documentada de
            // prueba de carrera, misma familia que ux_alicuotas_comprobante_compra_alicuota.
            { SqlState: "23505", ConstraintName: string uxPercepcionCompra }
                when string.Equals(uxPercepcionCompra, "ux_percepciones_comprobante_compra_tipo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe una percepción de ese tipo en esta compra.", "percepcion_de_compra_duplicada"),

            // stage-16-ordenes-de-compra (Slice 1, task 1.19, db-error-backstops, design decisión
            // 10-11): ux_ordenes_compra_numero tiene que resolverse por nombre EXACTO, ANTES de
            // ClasificarUnicidad — su nombre contiene "_numero", así que la rama genérica de más
            // abajo (la familia de ux_clientes_numero) lo atraparía primero y lo clasificaría
            // como "numero_duplicado". TERCERA ocurrencia del ordering trap, mismo tratamiento
            // exacto que ux_comprobantes_venta_numero (:127-129) y
            // ux_comprobantes_compra_numero_externo (:136-138) — bajo operación normal esta rama
            // es inalcanzable (el único escritor es AsignadorDeNumeroComprobante, cuya atomicidad
            // ya está probada por la etapa 5/8), queda como backstop de esquema puro, probado por
            // un INSERT crudo out-of-band (slice 1) y por la concurrencia real de dos `enviar`
            // simultáneos en un mismo punto de venta (slice 2).
            { SqlState: "23505", ConstraintName: string uxOrdenCompraNumero }
                when string.Equals(uxOrdenCompraNumero, "ux_ordenes_compra_numero", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe una orden de compra con ese número en este punto de venta.", "numero_de_orden_duplicado"),

            // Rediseño de órdenes de compra, S19: una sola creación por clave de idempotencia y tenant. El servicio ya
            // resuelve la carrera (el perdedor relee el lote del ganador y lo devuelve), así que esta rama es el respaldo
            // de una escritura que llegara cruda: nunca un 500.
            { SqlState: "23505", ConstraintName: "ux_ordenes_compra_recurrentes_clave" } =>
                (StatusCodes.Status409Conflict, "Esa clave de idempotencia ya se usó para crear un lote.",
                    "clave_de_idempotencia_reutilizada"),

            // Alta administrativa de un pago: una sola creación por clave de idempotencia y tenant. El servicio ya resuelve la
            // carrera (el perdedor relee el pago del ganador), así que esta rama es el respaldo de una escritura que llegara cruda.
            { SqlState: "23505", ConstraintName: "ux_pagos_clave" } =>
                (StatusCodes.Status409Conflict, "Esa clave de idempotencia ya se usó para registrar un pago.",
                    "clave_de_idempotencia_reutilizada"),

            // Pago de la orden de compra del día: un solo pago vivo por orden. El servicio ya lo rechaza bajo el lock de la orden
            // (orden_ya_pagada); esta rama es el respaldo de una carrera que lo esquivara.
            { SqlState: "23505", ConstraintName: "ux_pagos_orden_compra_viva" } =>
                (StatusCodes.Status409Conflict, "La orden de compra ya está pagada.", "orden_ya_pagada"),

            // Pago de personal: una sola creación por clave de idempotencia y tenant, en cualquiera de sus dos rutas. El servicio
            // ya resuelve la carrera (el perdedor relee el asiento del ganador), así que esta rama es el respaldo.
            { SqlState: "23505", ConstraintName: "ux_movimientos_personal_clave" } =>
                (StatusCodes.Status409Conflict, "Esa clave de idempotencia ya se usó para registrar un pago de personal.",
                    "clave_de_idempotencia_reutilizada"),

            // Faltantes: un solo faltante por idLocal y tenant. ServicioDeFaltantes ya resuelve la carrera (el perdedor
            // relee la fila del ganador), así que esta rama es el respaldo de una escritura que llegara cruda.
            { SqlState: "23505", ConstraintName: "ux_faltantes_id_local" } =>
                (StatusCodes.Status409Conflict, "Ese idLocal ya se usó para otro faltante.",
                    "clave_de_idempotencia_reutilizada"),

            // Faltantes: el único escritor llena fecha y usuario de reposición en el mismo UPDATE; backstop de esquema puro.
            { SqlState: "23514", ConstraintName: "ck_faltantes_repuesto_completo" } =>
                (StatusCodes.Status400BadRequest,
                    "La reposición se registra con fecha y usuario, o no se registra.", "repuesto_incompleto"),

            // Propuestas del asistente: el único escritor llena resolutor y fecha en el mismo UPDATE condicional; backstop de
            // esquema puro, sin camino de cliente que lo alcance.
            { SqlState: "23514", ConstraintName: "ck_propuestas_asistente_resolucion" } =>
                (StatusCodes.Status400BadRequest,
                    "Una propuesta resuelta lleva quién y cuándo la resolvió; una pendiente, ninguno.", "propuesta_resolucion_incompleta"),
            { SqlState: "23514", ConstraintName: "ck_propuestas_asistente_estado" } =>
                (StatusCodes.Status400BadRequest, "El estado de la propuesta no es válido.", "propuesta_estado_invalido"),

            // stage-16-ordenes-de-compra (Slice 1, task 1.19, db-error-backstops): orden es
            // server-asignado dentro del replace-set del borrador (slice 2) — exención
            // documentada de prueba de carrera, misma familia que
            // ux_items_comprobante_compra_orden de arriba.
            { SqlState: "23505", ConstraintName: string uxItemOrdenCompra }
                when string.Equals(uxItemOrdenCompra, "ux_items_orden_compra_orden", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un ítem con ese orden en esta orden de compra.", "orden_de_item_duplicado"),

            // stage-12-lotes-vencimientos (Slice 1, task 1.16, db-error-backstops, design
            // decisión 5): ux_lotes_articulo_codigo tiene que resolverse por nombre EXACTO,
            // ANTES de llegar a ClasificarUnicidad (el caso genérico de más abajo) — su nombre
            // contiene la substring "_codigo" (la rama genérica "_codigo" de ClasificarUnicidad
            // lo atraparía primero y lo clasificaría como "codigo_duplicado", el mensaje
            // genérico), mismo "ordering trap" que ux_comprobantes_venta_numero/
            // ux_comprobantes_compra_numero_externo de arriba. La carrera es real: get-or-create
            // (slice 3, ServicioDeLotes.ResolverOCrearAsync) usa un INSERT ... ON CONFLICT DO
            // UPDATE que resuelve la carrera normal sin tocar nunca esta rama; esta rama es el
            // backstop de una escritura cruda/fuera de banda o de un `POST /api/stock/lotes`
            // (slice 3) concurrente con el mismo código.
            { SqlState: "23505", ConstraintName: string uxLote }
                when string.Equals(uxLote, "ux_lotes_articulo_codigo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un lote con ese código para este artículo.", "lote_duplicado"),

            // stage-12-lotes-vencimientos (Slice 1, task 1.16, design decisión 5): exención
            // documentada de prueba de carrera, mismo patrón que pk_stock/
            // pk_numeraciones_comprobante — ningún camino de escritura de esta slice ni de las
            // siguientes hace un INSERT crudo contra este índice: el lote sin identificar se
            // crea siempre a través de ux_lotes_articulo_codigo primero (design decisión 5, el
            // código reservado SIN-IDENTIFICAR serializa la creación en ESE índice), así que
            // ux_lotes_sin_identificar nunca puede chocar por el camino de servicio. Defensa de
            // esquema pura, alcanzable solo por un INSERT crudo/fuera de banda, probada con SQL
            // directo (task 1.21).
            { SqlState: "23505", ConstraintName: string uxSinIdentificar }
                when string.Equals(uxSinIdentificar, "ux_lotes_sin_identificar", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un lote sin identificar para este artículo.", "lote_sin_identificar_duplicado"),

            // stage-17-presupuestos-y-remitos (Slice 1, task 1.21, db-error-backstops, design
            // decisión 18, proposal §J): ux_presupuestos_numero tiene que resolverse por nombre
            // EXACTO, ANTES de ClasificarUnicidad — su nombre contiene "_numero", así que la
            // rama genérica de más abajo lo atraparía primero y lo clasificaría como
            // "numero_duplicado" (el mensaje de ux_clientes_numero). CUARTA ocurrencia del
            // ordering trap, mismo tratamiento exacto que ux_ordenes_compra_numero (:159-161) —
            // bajo operación normal esta rama es inalcanzable (el único escritor es
            // AsignadorDeNumeroComprobante con la serie 'PRES'), queda como backstop de esquema
            // puro, probado por un INSERT crudo out-of-band (slice 1) y por la concurrencia real
            // de dos `enviar` simultáneos en un mismo punto de venta (slice 2).
            { SqlState: "23505", ConstraintName: string uxPresupuestoNumero }
                when string.Equals(uxPresupuestoNumero, "ux_presupuestos_numero", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un presupuesto con ese número en este punto de venta.", "numero_de_presupuesto_duplicado"),

            // stage-17-presupuestos-y-remitos (Slice 1, task 1.22, db-error-backstops, design
            // decisión 5/proposal §G): ux_comprobantes_venta_presupuesto_origen tiene que
            // resolverse por nombre EXACTO, ANTES de ClasificarUnicidad — a diferencia de la
            // rama de arriba, ESTA sí es alcanzable por un cliente real (idPresupuestoOrigen
            // viaja en el body): el UPDATE guardado de EscriturasDePresupuesto.MarcarConvertidoAsync
            // (slice 3) es la autoridad primaria de la carrera de conversión, este índice
            // parcial es el backstop de esquema que la serializa de verdad. Probado con un
            // INSERT crudo (slice 1) y con la carrera real de dos conversiones concurrentes
            // (slice 3).
            { SqlState: "23505", ConstraintName: string uxPresupuestoOrigen }
                when string.Equals(uxPresupuestoOrigen, "ux_comprobantes_venta_presupuesto_origen", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Este presupuesto ya fue convertido en una venta.", "presupuesto_ya_convertido"),

            // stage-17-presupuestos-y-remitos (Slice 1, task 1.23, db-error-backstops): orden es
            // server-asignado dentro del replace-set del borrador (slice 2) — exención
            // documentada de prueba de carrera, misma familia que
            // ux_items_orden_compra_orden/ux_items_comprobante_compra_orden.
            { SqlState: "23505", ConstraintName: string uxItemPresupuesto }
                when string.Equals(uxItemPresupuesto, "ux_items_presupuesto_orden", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un ítem con ese orden en este presupuesto.", "orden_de_item_duplicado"),

            // stage-17-presupuestos-y-remitos (Slice 4, task 4.22, db-error-backstops, design
            // decisión 18, proposal §J): ux_remitos_numero tiene que resolverse por nombre
            // EXACTO, ANTES de ClasificarUnicidad — su nombre contiene "_numero", así que la
            // rama genérica de más abajo lo atraparía primero y lo clasificaría como
            // "numero_duplicado" (el mensaje de ux_clientes_numero). QUINTA ocurrencia del
            // ordering trap, mismo tratamiento exacto que ux_presupuestos_numero (:209-211) —
            // bajo operación normal esta rama es inalcanzable (el único escritor es
            // AsignadorDeNumeroComprobante con la serie 'REM'), queda como backstop de esquema
            // puro, probado por un INSERT crudo out-of-band (slice 4) y por la concurrencia real
            // de dos `emitir` simultáneos en un mismo punto de venta (slice 5).
            { SqlState: "23505", ConstraintName: string uxRemitoNumero }
                when string.Equals(uxRemitoNumero, "ux_remitos_numero", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un remito con ese número en este punto de venta.", "numero_de_remito_duplicado"),

            // stage-17-presupuestos-y-remitos (Slice 4, task 4.23, db-error-backstops): orden es
            // server-asignado dentro del replace-set del borrador (slice 5) — exención
            // documentada de prueba de carrera, misma familia que
            // ux_items_presupuesto_orden/ux_items_orden_compra_orden.
            { SqlState: "23505", ConstraintName: string uxItemRemito }
                when string.Equals(uxItemRemito, "ux_items_remito_orden", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un ítem con ese orden en este remito.", "orden_de_item_duplicado"),

            // stage-19a-slice1 (task 1.22, db-error-backstops, proposal.md §H): ux_puntos_venta_numero_fiscal
            // tiene que resolverse por nombre EXACTO, ANTES de ClasificarUnicidad — su nombre
            // contiene "_numero", así que la rama genérica de esa substring (la familia de
            // ux_clientes_numero) lo atraparía primero y lo clasificaría mal. SEXTA ocurrencia
            // del ordering trap, mismo tratamiento exacto que ux_remitos_numero/
            // ux_presupuestos_numero/ux_ordenes_compra_numero/ux_comprobantes_compra_numero_externo/
            // ux_comprobantes_venta_numero — decisión 2 del proposal: es el índice PORTANTE que
            // vuelve inyectivo el mapa serie-ARCA-a-fila. Sin camino de escritura de cliente en
            // esta slice (la ABM llega en slice 4), probado solo con INSERT/UPDATE crudo.
            { SqlState: "23505", ConstraintName: string uxNumeroFiscal }
                when string.Equals(uxNumeroFiscal, "ux_puntos_venta_numero_fiscal", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un punto de venta con ese número fiscal para esta empresa.", "numero_fiscal_duplicado"),

            // stage-19a-slice1 (task 1.22, db-error-backstops, proposal.md §E/§H): ux_certificados_fiscales_activo
            // — a lo sumo un certificado activo por empresa+ambiente (decisión 1). Sin trampa de
            // ordering: "_activo" no colisiona con ninguna substring de ClasificarUnicidad. Sin
            // camino de escritura de cliente en esta slice (ServicioDeCertificados llega en slice
            // 4), probado solo con INSERT crudo — el race test real de rotación vive en slice 4.
            { SqlState: "23505", ConstraintName: string uxCertificadoActivo }
                when string.Equals(uxCertificadoActivo, "ux_certificados_fiscales_activo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un certificado fiscal activo para esta empresa y ambiente.", "certificado_fiscal_activo_duplicado"),

            // stage-desktop-pos (db-error-backstops): ux_dispositivos_token_hash — el secreto
            // sale de RandomNumberGenerator sobre 32 bytes (2^256 valores), así que una colisión
            // real es prácticamente irrepresentable; el backstop se ships igual, per skill, para
            // que un choque teórico (o un bug futuro en TokenDeDispositivo) rinda un 409 traducido
            // en vez de un 500 crudo.
            { SqlState: "23505", ConstraintName: string uxDispositivoToken }
                when string.Equals(uxDispositivoToken, "ux_dispositivos_token_hash", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Colisión al generar el secreto del dispositivo, reintentá la vinculación.", "dispositivo_token_duplicado"),

            // stage-desktop-pos (db-error-backstops): ux_dispositivos_punto_venta_activo —
            // invariante "una PC-caja = un punto de venta" (DB CHANGE GATE aprobado). Exact-match,
            // sin ordering trap: "_punto_venta_activo" no colisiona con ninguna substring de
            // ClasificarUnicidad. ServicioDeDispositivos.CrearAsync no pre-chequea esto (no hace
            // falta un ExigirDisponibilidadAsync-style: el 409 traducido acá YA es el contrato ante
            // dos vinculaciones concurrentes al mismo punto de venta).
            { SqlState: "23505", ConstraintName: string uxDispositivoPuntoVentaActivo }
                when string.Equals(
                    uxDispositivoPuntoVentaActivo, "ux_dispositivos_punto_venta_activo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "Este punto de venta ya tiene un dispositivo vinculado.",
                    "punto_venta_ya_tiene_dispositivo"),

            // stage-pos-reserva-de-numeracion (db-error-backstops): ux_reservas_numeracion_dispositivo_activo
            // — invariante "a lo sumo un bloque vivo por dispositivo y serie" (DB CHANGE GATE
            // aprobado). Exact-match, sin ordering trap: "_dispositivo_activo" no colisiona con
            // ninguna substring de ClasificarUnicidad. AsignadorDeNumeroComprobante.
            // ReservarBloqueAsync abandona el bloque anterior ANTES de insertar el nuevo, en la
            // MISMA transacción, así que el camino normal nunca choca acá — el backstop real es
            // la carrera de dos pedidos concurrentes del mismo dispositivo (mismo criterio que
            // ux_dispositivos_punto_venta_activo).
            { SqlState: "23505", ConstraintName: string uxReservaActiva }
                when string.Equals(
                    uxReservaActiva, "ux_reservas_numeracion_dispositivo_activo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "Este dispositivo ya tiene una reserva de numeración vigente para esa serie.",
                    "reserva_de_numeracion_duplicada"),

            // GastosOrigenFondosYTesoreriaPorEmpresa: ux_movimientos_tesoreria_id_pago — un pago
            // no puede originar dos movimientos de tesorería. Exact-match, sin ordering trap: "
            // _id_pago" no colisiona con ninguna substring de ClasificarUnicidad. Inalcanzable
            // hoy — ningún escritor de esta etapa puebla IdPago todavía (ver el doc-comment de
            // MovimientoTesoreria.IdPago); queda como backstop de esquema puro para la etapa
            // futura que sí lo escriba.
            { SqlState: "23505", ConstraintName: string uxMovimientoTesoreriaPago }
                when string.Equals(
                    uxMovimientoTesoreriaPago, "ux_movimientos_tesoreria_id_pago", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "Este gasto ya tiene un movimiento de tesorería vinculado.",
                    "movimiento_de_tesoreria_de_gasto_duplicado"),

            // Facturación por medio de pago (db-error-backstops): tres índices únicos que solo escribe el
            // servidor (la decisión de facturar y la emisión del espejo, tareas siguientes de la feature); el 409 es
            // el respaldo de la carrera entre dos procesos que deciden o emiten la misma venta. Nombre EXACTO antes
            // del brazo genérico de ClasificarUnicidad. Los CHECK de estas tablas no se traducen: sus valores los
            // deriva el servidor y una violación es un defecto del servidor, no un error del cliente.
            { SqlState: "23505", ConstraintName: string uxVentaOrigen }
                when string.Equals(uxVentaOrigen, "ux_comprobantes_venta_venta_origen", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Esta venta ya tiene una factura emitida.", "venta_ya_facturada"),

            { SqlState: "23505", ConstraintName: string uxFacturacionDeVenta }
                when string.Equals(uxFacturacionDeVenta, "ux_facturaciones_de_venta_comprobante", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "Esta venta ya tiene una decisión de facturación.",
                    "facturacion_de_venta_duplicada"),

            { SqlState: "23505", ConstraintName: string uxFacturacionFiscal }
                when string.Equals(uxFacturacionFiscal, "ux_facturaciones_de_venta_comprobante_fiscal", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "Esta factura ya está asignada a otra decisión de facturación.",
                    "factura_ya_asignada"),

            // Nota de crédito fiscal: una decisión de factura y un espejo de factura tienen a lo sumo una nota de
            // crédito. Solo las escribe el servidor; el 409 es el respaldo de la carrera entre dos anulaciones.
            { SqlState: "23505", ConstraintName: string uxNotaDeCredito }
                when string.Equals(uxNotaDeCredito, "ux_facturaciones_de_venta_origen", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(uxNotaDeCredito, "ux_comprobantes_venta_nota_credito_espejo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "Esta factura ya tiene una nota de crédito.",
                    "nota_de_credito_duplicada"),

            // Familias de artículos (db-error-backstops): ux_familias_nombre — nombre único por
            // tenant entre las familias vivas. Tiene que resolverse por nombre EXACTO ANTES del
            // brazo genérico de ClasificarUnicidad: "ux_familias_nombre" contiene "_nombre" y caería
            // en nombre_duplicado ("un registro con ese nombre"), sin decir de qué se trata — el
            // mismo "ordering trap" que ux_comprobantes_venta_numero.
            { SqlState: "23505", ConstraintName: string uxFamiliaNombre }
                when string.Equals(uxFamiliaNombre, "ux_familias_nombre", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe una familia con ese nombre.", "familia_nombre_duplicado"),

            // Artículos por importe (db-error-backstops): ux_articulos_tecla_atajo — una tecla de atajo del POS por
            // artículo vivo del tenant. ServicioDeArticulos lo pre-chequea (mismo código); este 409 es el respaldo de
            // la carrera. Nombre EXACTO antes del brazo genérico de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: string uxTeclaAtajo }
                when string.Equals(uxTeclaAtajo, "ux_articulos_tecla_atajo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "Ya hay un artículo con esa tecla de atajo en este tenant.",
                    "tecla_atajo_duplicada"),

            // Combos (db-error-backstops): ux_combos_codigo — código único por tenant entre los combos vivos.
            // Nombre EXACTO antes del brazo genérico de ClasificarUnicidad: "ux_combos_codigo" contiene
            // "_codigo" y caería en codigo_duplicado ("un registro con ese código"). ServicioDeCombos serializa
            // sus escrituras con un lock por tenant, así que solo una escritura fuera de banda llega acá.
            { SqlState: "23505", ConstraintName: string uxComboCodigo }
                when string.Equals(uxComboCodigo, "ux_combos_codigo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe un combo con ese código.", "combo_codigo_duplicado"),

            // ux_combos_componentes_articulo / _familia: un artículo o una familia figura una vez por combo. El
            // servicio lo rechaza antes con 400 (ReglaDeCombos); este 409 es el respaldo de esquema, con el mismo código.
            { SqlState: "23505", ConstraintName: string uxComboComponente }
                when string.Equals(uxComboComponente, "ux_combos_componentes_articulo", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(uxComboComponente, "ux_combos_componentes_familia", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "Un artículo o una familia puede figurar una sola vez en el combo.",
                    "combo_componente_duplicado"),

            // Composición de artículos (db-error-backstops): ReglaDeComposicion rechaza antes con estos mismos códigos; esto
            // atrapa una carrera o una escritura cruda. Antes del brazo genérico de ClasificarUnicidad.
            { SqlState: "23505", ConstraintName: "ux_articulos_componentes_componente" } =>
                (StatusCodes.Status409Conflict, "Un artículo figura una sola vez en la receta.", "componente_repetido"),

            { SqlState: "23514", ConstraintName: "ck_articulos_componentes_no_si_mismo" } =>
                (StatusCodes.Status400BadRequest, "Un artículo no puede ser componente de sí mismo.", "componente_de_si_mismo"),

            { SqlState: "23514", ConstraintName: "ck_articulos_componentes_cantidad_positiva" } =>
                (StatusCodes.Status400BadRequest, "La cantidad de un componente tiene que ser mayor a cero.", "componente_cantidad_invalida"),

            { SqlState: "23514", ConstraintName: "ck_articulos_componentes_costo_no_negativo" } =>
                (StatusCodes.Status400BadRequest, "El costo de un concepto no puede ser negativo.", "concepto_costo_invalido"),

            { SqlState: "23514", ConstraintName: "ck_articulos_componentes_concepto_valido" } =>
                (StatusCodes.Status400BadRequest, "El concepto necesita un nombre.", "concepto_nombre_invalido"),

            // Consumos de compuestos (db-error-backstops): los escribe solo el servidor, una fila por item y componente
            // dentro de la transacción del documento y con la cantidad ya calculada. Exentos de prueba de carrera: el
            // item se acaba de insertar (o el header del remito de transicionar), así que nadie más escribe sus filas.
            { SqlState: "23505", ConstraintName: "ux_items_comprobante_venta_consumos_articulo" or "ux_items_remito_consumos_articulo" } =>
                (StatusCodes.Status409Conflict, "Ese componente ya figura en el consumo de la línea.", "consumo_duplicado"),

            { SqlState: "23514", ConstraintName: "ck_items_comprobante_venta_consumos_cantidad_no_negativa"
                    or "ck_items_remito_consumos_cantidad_no_negativa" } =>
                (StatusCodes.Status400BadRequest, "El consumo de un componente no puede ser negativo.", "consumo_invalido"),

            // Dominios por tenant (db-error-backstops): ux_dominios_host — un host resuelve a un solo
            // tenant, así que dos altas del mismo host (incluso de tenants distintos, que el lock por
            // tenant de ServicioDeDominios no serializa) chocan acá. Exact-match ANTES del brazo
            // genérico: "ux_dominios_host" contiene "_host".
            { SqlState: "23505", ConstraintName: string uxDominioHost }
                when string.Equals(uxDominioHost, "ux_dominios_host", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ese host ya está cargado en otro dominio.", "host_duplicado"),

            // ux_dominios_principal_por_tenant — a lo sumo un principal vivo por tenant. El alta toma un
            // lock por tenant antes de mover la marca, así que bajo operación normal esta rama es
            // inalcanzable: queda como backstop de esquema ante una escritura fuera de banda.
            { SqlState: "23505", ConstraintName: string uxDominioPrincipal }
                when string.Equals(uxDominioPrincipal, "ux_dominios_principal_por_tenant", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "El tenant ya tiene otro dominio principal. Reintentá la operación.",
                    "dominio_principal_duplicado"),

            // Vitrinas (db-error-backstops): ux_vitrinas_publicada_por_tenant — a lo sumo una vitrina
            // publicada por tenant. ServicioDeVitrinas serializa las escrituras del tenant con un lock y
            // NO hace pre-chequeo: la segunda publicación llega a este índice y esta rama ES el camino
            // normal de ese 409, no un backstop de carrera. Exact-match ANTES del brazo genérico.
            { SqlState: "23505", ConstraintName: string uxVitrinaPublicada }
                when string.Equals(uxVitrinaPublicada, "ux_vitrinas_publicada_por_tenant", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "Ya hay otra empresa del comercio con la vitrina publicada. Despublicala antes de publicar esta.",
                    "vitrina_ya_publicada"),

            // ux_vitrinas_empresa — una vitrina viva por empresa. El upsert la lee bajo el mismo lock, así
            // que bajo operación normal esta rama es inalcanzable: queda como backstop de esquema ante una
            // escritura fuera de banda.
            { SqlState: "23505", ConstraintName: string uxVitrinaEmpresa }
                when string.Equals(uxVitrinaEmpresa, "ux_vitrinas_empresa", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "La empresa ya tiene una vitrina. Reintentá la operación.",
                    "vitrina_duplicada"),

            // Imagen del artículo (db-error-backstops): ux_imagenes_articulo_articulo — una imagen viva por
            // artículo. ServicioDeCatalogoWeb toma FOR UPDATE sobre el artículo y lee la imagen bajo ese lock, así
            // que bajo operación normal esta rama es inalcanzable: queda como backstop de esquema ante una
            // escritura fuera de banda. Exact-match ANTES del brazo genérico.
            { SqlState: "23505", ConstraintName: string uxImagenArticulo }
                when string.Equals(uxImagenArticulo, "ux_imagenes_articulo_articulo", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict,
                    "El artículo ya tiene una imagen. Reintentá la operación.",
                    "imagen_duplicada"),

            // Backstop genérico (judgment-day, slice 3 ronda 1) para las ~10 unicidades nuevas
            // de catálogos/parámetros/catálogos fiscales: mismo mecanismo de carrera que los
            // dos casos de arriba, pero agrupado por familia (a partir del nombre del índice,
            // que ya codifica qué se duplicó) en vez de repetir un caso por índice.
            { SqlState: "23505", ConstraintName: string ux }
                when ClasificarUnicidad(ux) is { } familia =>
                (StatusCodes.Status409Conflict, familia.Titulo, familia.Codigo),

            // Backstop de defensa en profundidad (judgment-day ronda 1, item 3, stage-3-slice-2):
            // el .Distinct() del servicio ya evita el duplicado en el camino normal, pero esta
            // es la constraint real ante cualquier duplicado que lo esquive (p.ej. una carrera
            // entre dos PUT concurrentes sobre el mismo artículo). PK_articulos_empresas usa la
            // convención por default de EF (PascalCase, "PK_"), a diferencia del resto del
            // esquema (snake_case, doc 10) — match case-insensitive para no depender de esa
            // inconsistencia de nombre.
            { SqlState: "23505", ConstraintName: string pk }
                when string.Equals(pk, "pk_articulos_empresas", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "La empresa ya está en el subconjunto de disponibilidad del artículo.", "empresa_duplicada_en_subset"),

            // Backstop de la constraint que cierra la baja irreversible del Consumidor Final
            // (stage-2-clientes-proveedores, design decision 4, task 1.12): ReglaDeClientes.
            // ValidarNoConsumidorFinal ya bloquea el camino normal de ServicioDeClientes —
            // esto es el backstop ante un UPDATE/DELETE que la esquive directamente.
            { SqlState: "23514", ConstraintName: "ck_clientes_cf_protegido" } =>
                (StatusCodes.Status409Conflict, "El cliente Consumidor Final no se puede editar ni eliminar.", "consumidor_final_protegido"),

            // Backstop de las alícuotas de percepción de la empresa: ServicioDeOrganizacion ya las
            // valida entre 0 y 100 antes de escribir; esto atrapa una escritura cruda.
            { SqlState: "23514", ConstraintName: "ck_empresas_alicuotas_percepcion_rango" } =>
                (StatusCodes.Status400BadRequest, "Las alícuotas de percepción tienen que estar entre 0 y 100.", "alicuota_percepcion_invalida"),

            // Backstop del porcentaje de facturación del medio de pago: ServicioDeMediosPago rechaza antes
            // (porcentaje_facturacion_invalido) lo que se sale de 0..100; esto atrapa una escritura cruda.
            { SqlState: "23514", ConstraintName: "ck_medios_pago_porcentaje_facturacion" } =>
                (StatusCodes.Status400BadRequest, "El porcentaje a facturar tiene que estar entre 0 y 100.", "porcentaje_facturacion_invalido"),

            // Backstops de la cuenta de tesorería del medio de pago: ServicioDeMediosPago aplica antes las mismas
            // reglas (ReglasDeCuentaDeMedioPago) con los mismos códigos; esto atrapa una escritura cruda. La FK
            // fk_medios_pago_cuenta_tesoreria sale como referencia_invalida por el backstop genérico de las fk_*.
            { SqlState: "23514", ConstraintName: "ck_medios_pago_porcentajes_cuenta_rango" } =>
                (StatusCodes.Status400BadRequest, "La comisión y las retenciones tienen que estar entre 0 y 100.", "porcentaje_cuenta_invalido"),

            { SqlState: "23514", ConstraintName: "ck_medios_pago_porcentajes_cuenta_suma" } =>
                (StatusCodes.Status400BadRequest, "La comisión y las retenciones, sumadas, no pueden superar el 100%.", "porcentajes_cuenta_suma_invalida"),

            { SqlState: "23514", ConstraintName: "ck_medios_pago_cuenta_solo_electronico" } =>
                (StatusCodes.Status400BadRequest, "La cuenta de tesorería, la comisión y las retenciones solo se admiten en medios de pago electrónicos.", "cuenta_solo_electronico"),

            // Backstops del proveedor de cobro del medio de pago: `ProveedorDeCobro.Resolver` rechaza antes con los mismos códigos;
            // esto atrapa una escritura cruda.
            { SqlState: "23514", ConstraintName: "ck_medios_pago_proveedor" } =>
                (StatusCodes.Status400BadRequest, "El proveedor de cobro tiene que ser mercadopago_qr o mercadopago_point.", "proveedor_cobro_invalido"),

            { SqlState: "23514", ConstraintName: "ck_medios_pago_proveedor_solo_electronico" } =>
                (StatusCodes.Status400BadRequest, "El proveedor de cobro solo se admite en medios de pago electrónicos.", "proveedor_solo_electronico"),

            // Backstop de la base del costo de lista del artículo: ServicioDeArticulos rechaza antes
            // (costo_lista_por_invalido) cualquier valor fuera de Unidad/Bulto; esto atrapa una escritura cruda.
            { SqlState: "23514", ConstraintName: "ck_articulos_costo_lista_por" } =>
                (StatusCodes.Status400BadRequest, "El campo costo_lista_por debe ser Unidad o Bulto.", "costo_lista_por_invalido"),

            // Backstops del artículo por importe: ServicioDeArticulos rechaza antes (ReglaDeArticulos.ValidarImporte y
            // ExigirTeclaAtajoDefinida, mismos códigos); esto atrapa una escritura cruda.
            { SqlState: "23514", ConstraintName: "ck_articulos_importe_no_acumula" } =>
                (StatusCodes.Status400BadRequest, "Un artículo que se vende por importe no puede acumular en la venta.", "importe_no_acumula"),

            { SqlState: "23514", ConstraintName: "ck_articulos_tecla_atajo_solo_importe" } =>
                (StatusCodes.Status400BadRequest, "Solo un artículo que se vende por importe puede tener una tecla de atajo.", "tecla_atajo_solo_importe"),

            { SqlState: "23514", ConstraintName: "ck_articulos_tecla_atajo" } =>
                (StatusCodes.Status400BadRequest, "El campo tecla_atajo debe ser F5, F6, F7 o F8.", "tecla_atajo_invalida"),

            // Backstop de esquema (judgment-day, slice 3 ronda 2, item 2; GATE-APROBADO
            // 2026-08-03) para "vigente_hasta > vigente_desde" en precios — ServicioDePrecios.
            // AbrirNuevoPrecioAsync ya lo garantiza en el camino de servicio (mismo código de
            // dominio, ver el chequeo simétrico contra la fila activa/el predecesor); esto cubre
            // una escritura cruda/fuera de banda que lo bypasee (misma familia que
            // ck_clientes_cf_protegido).
            { SqlState: "23514", ConstraintName: "ck_precios_ventana_valida" } =>
                (StatusCodes.Status400BadRequest, "vigente_hasta no puede ser anterior a vigente_desde.", "vigente_desde_invalido"),

            // Dirección de la sucursal: DireccionDeSucursal.Normalizar valida antes el rango y el par completo con
            // estos mismos códigos; esto atrapa una escritura cruda que los esquive.
            { SqlState: "23514", ConstraintName: "ck_sucursales_latitud" } =>
                (StatusCodes.Status400BadRequest, "La latitud tiene que estar entre -90 y 90.", "latitud_invalida"),

            { SqlState: "23514", ConstraintName: "ck_sucursales_longitud" } =>
                (StatusCodes.Status400BadRequest, "La longitud tiene que estar entre -180 y 180.", "longitud_invalida"),

            { SqlState: "23514", ConstraintName: "ck_sucursales_coordenadas_completas" } =>
                (StatusCodes.Status400BadRequest,
                    "La latitud y la longitud se completan juntas o no se completan.",
                    "coordenadas_incompletas"),

            // Dominios por tenant: ck_dominios_host_formato. ServicioDeDominios normaliza y valida el host
            // con Dominio.NormalizarHost antes de escribir (mismo código de dominio); esto atrapa una
            // escritura cruda que la esquive.
            { SqlState: "23514", ConstraintName: "ck_dominios_host_formato" } =>
                (StatusCodes.Status400BadRequest,
                    "El host no es válido: indicá solo el nombre de dominio, sin https:// ni rutas.",
                    "host_invalido"),

            // Vitrinas: Vitrina.Normalizar* y Vitrina.ValidarLogo validan antes de escribir, así que ningún
            // CHECK se alcanza por la API; son backstops de esquema para una escritura cruda. Los tres de
            // texto repiten los códigos de dominio (tema_invalido, color_invalido, texto_demasiado_largo).
            // El del logo NO: la API contesta 413 logo_demasiado_grande y 415 logo_no_admitido, y este
            // backstop contesta 400 logo_no_admitido para cualquier logo fuera del CHECK.
            { SqlState: "23514", ConstraintName: "ck_vitrinas_tema" } =>
                (StatusCodes.Status400BadRequest, "El tema tiene que ser claro u oscuro.", "tema_invalido"),

            { SqlState: "23514", ConstraintName: "ck_vitrinas_color_acento" } =>
                (StatusCodes.Status400BadRequest,
                    "El color de acento tiene que ser un valor hexadecimal con la forma #rrggbb.",
                    "color_invalido"),

            { SqlState: "23514", ConstraintName: "ck_vitrinas_tagline_largo" or "ck_vitrinas_descripcion_largo" } =>
                (StatusCodes.Status400BadRequest, "Un texto de la vitrina supera el largo máximo.", "texto_demasiado_largo"),

            { SqlState: "23514", ConstraintName: "ck_vitrinas_logo" } =>
                (StatusCodes.Status400BadRequest,
                    "El logo tiene que ser una imagen PNG, JPEG o WebP de hasta 1 MB.",
                    "logo_no_admitido"),

            // Imagen del artículo: ImagenDeArticulo.Validar contesta 413 imagen_demasiado_grande y 415
            // imagen_no_admitida antes de escribir; este backstop contesta 400 imagen_no_admitida para cualquier
            // imagen fuera del CHECK que llegue por una escritura cruda.
            { SqlState: "23514", ConstraintName: "ck_imagenes_articulo_contenido" } =>
                (StatusCodes.Status400BadRequest,
                    "La imagen tiene que ser PNG, JPEG o WebP de hasta 1 MB.",
                    "imagen_no_admitida"),

            // La lista de la tienda de una vitrina: ServicioDeVitrinas la valida y la bloquea antes de escribir
            // (lista_invalida); una lista que desaparece igual llega acá y contesta el mismo código.
            { SqlState: "23503", ConstraintName: "fk_vitrinas_lista_precio" } =>
                (StatusCodes.Status400BadRequest,
                    "La lista de precios no existe, está inactiva o no corresponde a esta empresa.",
                    "lista_invalida"),

            // stage-pos-reserva-de-numeracion (db-error-backstops, DB CHANGE GATE aprobado):
            // ck_reservas_numeracion_rango ("hasta >= desde"). AsignadorDeNumeroComprobante.
            // ReservarBloqueAsync ya lo garantiza por construcción (hasta = desde + cantidad - 1,
            // con cantidad >= 1 validado en ServicioDeReservasDeNumeracion ANTES de reservar) —
            // bajo operación normal esta rama es inalcanzable, queda como backstop de esquema
            // puro ante una escritura cruda/fuera de banda, misma familia que
            // ck_precios_ventana_valida.
            { SqlState: "23514", ConstraintName: "ck_reservas_numeracion_rango" } =>
                (StatusCodes.Status400BadRequest, "hasta no puede ser anterior a desde.", "rango_de_reserva_invalido"),

            // Los tres CHECK de la rendición de cola (db-error-backstops). A diferencia de
            // ck_reservas_numeracion_rango, dos de estos SÍ reciben input de cliente
            // (entregadoHasta/pendientes de POST /api/pos/rendicion-de-cola), así que
            // ServicioDeRendicionDeCola los pre-valida y estas ramas devuelven el MISMO código de
            // dominio que esa pre-validación — una escritura cruda que la esquive no se cuela como
            // 500. ck_reservas_numeracion_reporte_consistente no tiene pre-validación posible: el
            // único escritor legítimo escribe las tres columnas en el mismo statement, así que es
            // backstop de esquema puro (misma familia que ck_precios_ventana_valida).
            { SqlState: "23514", ConstraintName: "ck_reservas_numeracion_entregado_en_rango" } =>
                (StatusCodes.Status400BadRequest,
                    "entregadoHasta tiene que caer dentro del bloque reservado.", "entregado_hasta_invalido"),

            { SqlState: "23514", ConstraintName: "ck_reservas_numeracion_pendientes_no_negativo" } =>
                (StatusCodes.Status400BadRequest,
                    "La cantidad de ventas pendientes no puede ser negativa.", "pendientes_invalido"),

            { SqlState: "23514", ConstraintName: "ck_reservas_numeracion_reporte_consistente" } =>
                (StatusCodes.Status400BadRequest,
                    "La rendición de la cola se escribe completa o no se escribe.", "rendicion_inconsistente"),

            // Backstop genérico para las FKs compuestas nuevas (fk_*_empresa, fk_categorias_padre,
            // fk_parametros_punto_venta, …): una referencia a una fila que no existe (o que
            // pertenece a otro tenant, invisible bajo RLS) llega acá como 23503 en vez de
            // dejar pasar un 500 — p.ej. un IdCategoriaPadre de otro tenant.
            //
            // El match por prefijo también atrapa FKs administradas por la plataforma (no solo
            // las alimentadas por input de cliente) — tradeoff deliberado (judgment-day, slice 3
            // ronda 2): preferimos convertir un eventual 500 no logueado en un 400 logueado
            // (ver el LogWarning de abajo) antes que mantener una lista cerrada de FKs que hay
            // que actualizar a mano en cada migración nueva. Cubre, sin cambio de código,
            // TODAS las FKs `fk_*` de cada etapa nueva del esquema (articulos, ofertas,
            // pos-ventas, turnos-caja, cuenta-corriente, compras-transferencias-inventario,
            // lotes-vencimientos, …) — el match es por convención de nombre, no por lista cerrada.
            { SqlState: "23503", ConstraintName: string fk } when fk.StartsWith("fk_", StringComparison.Ordinal) =>
                LogYClasificarReferenciaInvalida(fk, log),

            // stage-5-pos-ventas (Slice 3, task 3.11, db-error-backstops, design: Backstop Map):
            // pk_stock (id_articulo, id_sucursal) — exención documentada de prueba de carrera, misma familia
            // que pk_numeraciones_comprobante: los dos escritores de filas de stock (EscritorDeStock y el upsert
            // de mínimos, ambos INSERT ... ON CONFLICT DO UPDATE) nunca pueden disparar 23505 por construcción. Defensa de
            // esquema pura, alcanzable solo por un INSERT crudo/fuera de banda, probada con SQL
            // directo.
            { SqlState: "23505", ConstraintName: string pkStock }
                when string.Equals(pkStock, "pk_stock", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe stock cargado para ese artículo en esa sucursal.", "stock_duplicado"),

            // stage-5-pos-ventas (Slice 3, task 3.12, db-error-backstops, design: Backstop Map):
            // las cuatro CHECKs de comprobantes_venta/cobros/movimientos_stock
            // no comparten un prefijo común (a diferencia de "ck_ofertas_"), así que el guard
            // de esta rama llama directo a ClasificarCheckDeVentas (switch por nombre EXACTO,
            // nunca Contains) en vez de filtrar por StartsWith primero. ValidadorDePagos/
            // ReglaDeComprobantes/el camino de escritura de movimientos_stock (Slice 4/5) ya
            // validan los cuatro invariantes en el servicio — bajo operación normal ninguna de
            // las cuatro ramas es alcanzable, quedan como backstop de una escritura cruda/fuera
            // de banda (misma familia que ClasificarCheckDeOfertas).
            { SqlState: "23514", ConstraintName: string ckVenta }
                when ClasificarCheckDeVentas(ckVenta) is { } checkVenta =>
                (checkVenta.EstadoHttp, checkVenta.Titulo, checkVenta.Codigo),

            // stage-6-turnos-caja (Slice 1, task 1.7, db-error-backstops, design: Backstop Map):
            // switch por nombre EXACTO de las seis CHECKs nuevas de turnos_caja/movimientos_caja/
            // pagos/movimientos_tesoreria — sin prefijo compartido entre las cuatro tablas
            // (mismo motivo que ClasificarCheckDeVentas). ReglaDeTurnos/ReglaDeMovimientosDeCaja
            // (Slice 2), ServicioDePagos (Slice 3) y ServicioDeTurnos.CerrarAsync (Slice 4) ya
            // validan estos invariantes en el camino de servicio — bajo operación normal ninguna
            // de las seis ramas es alcanzable, quedan como backstop de una escritura cruda/fuera
            // de banda.
            { SqlState: "23514", ConstraintName: string ckCaja }
                when ClasificarCheckDeCaja(ckCaja) is { } checkCaja =>
                (checkCaja.EstadoHttp, checkCaja.Titulo, checkCaja.Codigo),

            // stage-8-compras-transferencias-inventario (Slice 1, task 1.10, db-error-backstops,
            // design: Backstop Map): switch por nombre EXACTO detrás de un guard de prefijo
            // "ck_comprobantes_compra_"/"ck_items_comprobante_compra_" — mismo criterio que
            // ClasificarCheckDeOfertas ("ck_ofertas_"), no el de ClasificarCheckDeVentas/
            // ClasificarCheckDeCaja (sin prefijo compartido). CalculadorDeCompra/ServicioDeCompras
            // (Slice 2) ya validan estos cinco invariantes en el camino de servicio — bajo
            // operación normal ninguna rama es alcanzable, quedan como backstop de una escritura
            // cruda/fuera de banda.
            { SqlState: "23514", ConstraintName: string ckCompra }
                when (ckCompra.StartsWith("ck_comprobantes_compra_", StringComparison.Ordinal)
                        || ckCompra.StartsWith("ck_items_comprobante_compra_", StringComparison.Ordinal)
                        || ckCompra.StartsWith("ck_percepciones_comprobante_compra_", StringComparison.Ordinal))
                    && ClasificarCheckDeCompras(ckCompra) is { } checkCompra =>
                (checkCompra.EstadoHttp, checkCompra.Titulo, checkCompra.Codigo),

            // stage-16-ordenes-de-compra (Slice 1, task 1.19, db-error-backstops, design
            // decisión 10, proposal §E): switch por nombre EXACTO detrás de un guard de prefijo
            // "ck_ordenes_compra_"/"ck_items_orden_compra_" — mismo criterio que ckCompra de
            // arriba. La CHECK de ordenes_compra es server-derivada (no llega desde
            // input de cliente); las dos de items_orden_compra sí reciben input de cliente
            // (cantidad/costo) y ya se validan en el servicio antes de escribir (Slice 2) — bajo
            // operación normal ninguna de las cuatro ramas es alcanzable, quedan como backstop
            // de una escritura cruda/fuera de banda, cada una probada con SQL directo (slice 1).
            { SqlState: "23514", ConstraintName: string ckOrdenCompra }
                when (ckOrdenCompra.StartsWith("ck_ordenes_compra_", StringComparison.Ordinal)
                        || ckOrdenCompra.StartsWith("ck_items_orden_compra_", StringComparison.Ordinal))
                    && ClasificarCheckDeOrdenesDeCompra(ckOrdenCompra) is { } checkOrdenCompra =>
                (checkOrdenCompra.EstadoHttp, checkOrdenCompra.Titulo, checkOrdenCompra.Codigo),

            // stage-17-presupuestos-y-remitos (Slice 1, tasks 1.24-1.25, db-error-backstops,
            // design decisión 18, proposal §J): switch por nombre EXACTO detrás de un guard de
            // prefijo "ck_presupuestos_"/"ck_items_presupuesto_" — mismo criterio que ckOrdenCompra
            // de arriba. ServicioDePresupuestos (slice 2) ya valida los dos invariantes en el
            // camino de servicio antes de escribir — bajo operación normal ninguna de las dos
            // ramas es alcanzable, quedan como backstop de una escritura cruda/fuera de banda,
            // cada una probada con SQL directo (slice 1).
            { SqlState: "23514", ConstraintName: string ckPresupuesto }
                when (ckPresupuesto.StartsWith("ck_presupuestos_", StringComparison.Ordinal)
                        || ckPresupuesto.StartsWith("ck_items_presupuesto_", StringComparison.Ordinal))
                    && ClasificarCheckDePresupuestos(ckPresupuesto) is { } checkPresupuesto =>
                (checkPresupuesto.EstadoHttp, checkPresupuesto.Titulo, checkPresupuesto.Codigo),

            // stage-17-presupuestos-y-remitos (Slice 4, tasks 4.24-4.26, db-error-backstops,
            // design decisión 18/Backstop Map, proposal §J): switch por nombre EXACTO detrás de
            // un guard de prefijo "ck_remitos_"/"ck_items_remito_" — mismo criterio que
            // ckPresupuesto de arriba. CINCO ramas (no tres): proposal §J agrupa las CHECKs 2/5/6/7
            // (cantidad Y costo) en una sola fila "exact-name 23514 mapping ... one test each", y
            // design.md's Backstop Map lista explícitamente CHECK 6/7 (costo) con la misma
            // mapping — el conteo de "3" de la Orchestrator Decision 9 de este archivo es un
            // artefacto de redacción (registrado como desvío, no una omisión): reconciliado a 5
            // para que el total del proposal (7 = 2 slice 1 + 5 slice 4) cierre. Todas
            // alcanzables solo por escritura cruda/fuera de banda — ServicioDeRemitos (slice 5)
            // ya valida cantidad en el camino de servicio antes de escribir; costo es
            // server-derivado, ningún input de cliente lo dispara.
            { SqlState: "23514", ConstraintName: string ckRemito }
                when (ckRemito.StartsWith("ck_remitos_", StringComparison.Ordinal)
                        || ckRemito.StartsWith("ck_items_remito_", StringComparison.Ordinal))
                    && ClasificarCheckDeRemitos(ckRemito) is { } checkRemito =>
                (checkRemito.EstadoHttp, checkRemito.Titulo, checkRemito.Codigo),

            // Backstop genérico (db-error-backstops, judgment-day slice 3 ronda 1): cualquier
            // valor numérico que desborda la precisión/escala de su columna (p.ej. un margen o
            // un límite de crédito por encima de lo que valida la capa de servicio) llega acá
            // como 22003 en vez de dejar pasar un 500 — no está atado a una constraint puntual
            // porque numeric_value_out_of_range aplica por igual a cualquier columna numeric(p,s).
            { SqlState: "22003" } =>
                (StatusCodes.Status400BadRequest, "El valor numérico está fuera de rango.", "valor_fuera_de_rango"),

            // stage-4-ofertas (Slice 1, task 1.7, db-error-backstops, design decision 8):
            // switch por nombre EXACTO detrás de un guard de prefijo "ck_ofertas_" — a
            // diferencia de ClasificarUnicidad (match por Contains/sufijo), acá no hay riesgo
            // de colisión de substring porque los cuatro nombres son literales completos y
            // mutuamente exclusivos. Agregado DESPUÉS de las dos ramas exactas existentes
            // (ck_clientes_cf_protegido/ck_precios_ventana_valida): cero cambio de
            // comportamiento para esas dos. ReglaDeOfertas ya valida los cuatro invariantes en
            // el camino de servicio (Slice 1, dominio; Slice 2, ServicioDeOfertas) — bajo
            // operación normal ninguna de las cuatro ramas de abajo es alcanzable, quedan como
            // backstop de una escritura cruda/fuera de banda (misma familia que las dos ramas
            // de arriba).
            { SqlState: "23514", ConstraintName: string ckOferta }
                when ckOferta.StartsWith("ck_ofertas_", StringComparison.Ordinal)
                    && ClasificarCheckDeOfertas(ckOferta) is { } checkOferta =>
                (checkOferta.EstadoHttp, checkOferta.Titulo, checkOferta.Codigo),

            // stage-4-ofertas (Slice 1, task 1.7): pk_ofertas_listas — la única superficie
            // genuinamente racy de esta etapa (design: Backstop Map). El replace-set de
            // ServicioDeOfertas (Slice 2: delete-all + insert transaccional, ids .Distinct()ed)
            // ya evita el duplicado en el camino normal; esto cubre dos PUT concurrentes que
            // reemplazan el mismo set de listas de una oferta y chocan acá — misma familia que
            // pk_articulos_empresas.
            { SqlState: "23505", ConstraintName: string pkOfertasListas }
                when string.Equals(pkOfertasListas, "pk_ofertas_listas", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "La lista de precios ya está en el subconjunto de targeting de la oferta.", "oferta_lista_duplicada"),

            // stage-5-pos-ventas (Slice 2, task 2.6, db-error-backstops, design: Backstop Map):
            // pk_numeraciones_comprobante — exención documentada de prueba de carrera. A
            // diferencia de pk_ofertas_listas/PK_articulos_empresas (que SÍ tienen un camino de
            // escritura normal que puede chocar), el único escritor de esta tabla
            // (AsignadorDeNumeroComprobante) inserta con ON CONFLICT DO NOTHING — nunca puede
            // disparar 23505 por construcción. Esta rama queda como defensa de esquema pura,
            // alcanzable solo por un INSERT crudo/fuera de banda que bypasee el asignador
            // (misma familia que pk_stock, Slice 3), probada con SQL directo, no con una
            // carrera real.
            { SqlState: "23505", ConstraintName: string pkNumeracion }
                when string.Equals(pkNumeracion, "pk_numeraciones_comprobante", StringComparison.OrdinalIgnoreCase) =>
                (StatusCodes.Status409Conflict, "Ya existe una numeración para ese punto de venta y tipo de comprobante.", "numeracion_duplicada"),

            // stage-19a-slice1 (task 1.22, db-error-backstops, design: mutation targets 4-11):
            // switch por nombre EXACTO de las 8 CHECKs nuevas de puntos_venta/comprobantes_venta/
            // certificados_fiscales/numeraciones_fiscales — sin prefijo compartido entre las
            // cuatro tablas (mismo criterio que ClasificarCheckDeVentas/ClasificarCheckDeCaja),
            // así que el caso del switch de arriba llama directo a esta función.
            { SqlState: "23514", ConstraintName: string ckFiscal }
                when ClasificarCheckDeFiscal(ckFiscal) is { } checkFiscal =>
                (checkFiscal.EstadoHttp, checkFiscal.Titulo, checkFiscal.Codigo),

            _ => null
        };

    /// <summary>Código y copia del COMMIT AMBIGUO de una ESCRITURA (<c>ef-retry-safe-writes</c>
    /// regla 4). La copia espeja la que <c>src/Ways.Web/src/api/bajas.ts</c> rendía a mano para el
    /// 5xx de las tres bajas: ahora nace en el servidor, así que las once escrituras sin reintento
    /// la comparten sin tocar una sola pantalla (toda pantalla rinde <c>ErrorApi.mensaje</c>, que
    /// es el <c>title</c> del ProblemDetails).</summary>
    internal const string CodigoResultadoIncierto = "resultado_incierto";

    internal const string MensajeResultadoIncierto =
        "No se pudo confirmar el resultado de la operación: verificá el listado antes de reintentar.";

    /// <summary>Código y copia del mismo fallo transitorio sobre un método SEGURO. Una lectura no
    /// deja residual: no hay nada que verificar antes de reintentar, y decirle a quien pidió un
    /// listado que "verifique el listado" es la copia de otra operación.</summary>
    internal const string CodigoServicioNoDisponible = "servicio_no_disponible";

    internal const string MensajeServicioNoDisponible =
        "No se pudo completar la consulta: reintentá en unos segundos.";

    /// <summary>503 en vez de 500 porque el resultado es DESCONOCIDO, no fallido. Sigue
    /// logueándose como error (el <c>if (estado >= 500)</c> de <see cref="TryHandleAsync"/>), así
    /// que no se pierde observabilidad.
    ///
    /// <para>El código y la copia se parten por MÉTODO HTTP: <c>EsTransitorio</c> incluye
    /// <c>IsTransient</c>, que una conexión cortada dispara igual en un <c>GET</c>, y ahí la copia
    /// del commit ambiguo miente — no hubo escritura, así que no hay nada que verificar antes de
    /// reintentar. Los métodos seguros (GET/HEAD/OPTIONS) llevan <c>servicio_no_disponible</c> con
    /// copia neutra; todo lo demás conserva <c>resultado_incierto</c> tal cual.</para></summary>
    private static (int EstadoHttp, string Titulo, string Codigo) RespuestaDeFalloTransitorio(
        HttpContext contexto) =>
        EsMetodoSeguro(contexto.Request.Method)
            ? (StatusCodes.Status503ServiceUnavailable, MensajeServicioNoDisponible, CodigoServicioNoDisponible)
            : (StatusCodes.Status503ServiceUnavailable, MensajeResultadoIncierto, CodigoResultadoIncierto);

    /// <summary>Los métodos que por definición no escriben (RFC 9110 §9.2.1). <c>TRACE</c> queda
    /// afuera porque la API no lo expone; cualquier método desconocido cae del lado NO seguro, que
    /// es el fail-closed correcto acá — asumir "no escribió" sobre algo que sí pudo escribir es el
    /// único de los dos errores que pierde datos.</summary>
    private static bool EsMetodoSeguro(string metodo) =>
        HttpMethods.IsGet(metodo) || HttpMethods.IsHead(metodo) || HttpMethods.IsOptions(metodo);

    /// <summary>Agrupa los índices únicos nuevos por familia a partir del sufijo de su
    /// nombre — evita repetir un caso por índice para <c>ux_areas_nombre_*</c>,
    /// <c>ux_marcas_nombre_*</c>, <c>ux_grupos_nombre_*</c>, <c>ux_medios_pago_nombre_*</c>,
    /// <c>ux_categorias_nombre_*</c>, <c>ux_alicuotas_iva_nombre</c>,
    /// <c>ux_condiciones_fiscales_codigo</c>, <c>ux_tipos_comprobante_codigo</c> y las tres de
    /// <c>parametros</c>. <c>ux_parametros_*</c> se resuelve antes que el resto porque no
    /// sigue el patrón "_nombre"/"_codigo".
    ///
    /// El match por sufijo es deliberadamente amplio a todo el esquema (judgment-day, slice 3
    /// ronda 2): no se restringe a una lista cerrada de índices, así que también cubre
    /// unicidades preexistentes solo de seed (p.ej. <c>ux_roles_nombre</c>) de forma inocua,
    /// porque esos índices nunca reciben un INSERT/UPDATE desde un camino de escritura de
    /// cliente. La familia <c>codigo_duplicado</c> de catálogos fiscales (alícuotas de IVA,
    /// condiciones fiscales, tipos de comprobante) hoy no tiene camino de escritura de cliente
    /// (son de solo lectura para un tenant), así que queda exenta de la prueba de carrera
    /// exigida por el punto de decisión del skill `db-error-backstops` — solo aplica el mapeo
    /// 23505, sin race test, hasta que exista un endpoint de alta/edición.</summary>
    private static (string Codigo, string Titulo)? ClasificarUnicidad(string nombreDeIndice)
    {
        if (nombreDeIndice is "ux_parametros_empresa" or "ux_parametros_punto_venta" or "ux_parametros_sucursal")
        {
            return ("parametro_duplicado", "Ya existe un parámetro con esa clave en este alcance.");
        }

        // stage-6-turnos-caja (Slice 1, task 1.7, db-error-backstops, design: Backstop Map):
        // ux_turnos_caja_abierto — backstop de "One Open Turno Per Punto De Venta" (spec:
        // turnos-de-caja). Sin trampa de ordering: el nombre no contiene ninguna de las
        // substrings que matchean más abajo (_cuit/_numero/_nombre/_codigo/_vigente/_default),
        // así que su posición acá no importa — se deja arriba, junto al otro literal exacto,
        // por prolijidad. La prueba de carrera real vive en Slice 2 (task 2.8); acá solo el
        // proof raw-SQL 23505 (task 1.9).
        if (nombreDeIndice == "ux_turnos_caja_abierto")
        {
            return ("turno_ya_abierto", "Ya existe un turno abierto en este punto de venta.");
        }

        // stage-6-turnos-caja (Slice 1, task 1.7, db-error-backstops, design: Backstop Map):
        // ux_arqueos_turno_medio — exención documentada de prueba de carrera: el cierre deriva
        // el set de filas dentro de su propio lock exclusivo (Slice 4), así que el camino normal
        // nunca puede chocar acá. Mismo motivo de "sin trampa de ordering" que el caso de arriba.
        if (nombreDeIndice == "ux_arqueos_turno_medio")
        {
            return ("arqueo_duplicado", "Ya existe un arqueo para ese medio de pago en este turno.");
        }

        // proveedores_dias_pedido: un par (pedido, entrega) figura una vez por proveedor. El servicio edita el conjunto bajo el
        // FOR UPDATE del proveedor, así que solo una escritura fuera de banda llega acá; igual por nombre exacto.
        if (nombreDeIndice == "ux_proveedores_dias_pedido_proveedor_dia_entrega")
        {
            return ("dia_pedido_repetido", "Un pedido y entrega no puede figurar dos veces para el mismo proveedor.");
        }

        // proveedores_dias_sin_pedido: una marca viva por proveedor, punto de venta y fecha. El servicio es idempotente (devuelve la marca ya
        // puesta y absorbe la carrera de dos marcas simultáneas), así que este brazo solo responde a una escritura que no pase por él.
        if (nombreDeIndice == "ux_proveedores_dias_sin_pedido_proveedor_punto_venta_fecha")
        {
            return ("sin_pedido_repetido", "Ese proveedor ya está marcado sin pedido ese día en este punto de venta.");
        }

        // stage-2-clientes-proveedores (task 1.12, backstop map): ux_proveedores_cuit —
        // spec "cuit Uniqueness Is Scoped Per Tenant". La exención de la prueba de carrera
        // (documentada en Slice 1/batch 4) cierra en la Slice 3: ServicioDeProveedores.
        // CrearAsync ya existe y ExigirCuitDisponibleAsync es un pre-chequeo best-effort, no
        // el backstop real — dos altas concurrentes con el mismo cuit pueden pasar las dos ese
        // chequeo y competir recién acá, en el SaveChangesAsync de la que pierde. La prueba de
        // carrera vive en ProveedoresEndpointsTests (task 3.5): a diferencia de
        // ux_clientes_numero, cuit es un valor provisto por el cliente HTTP (no asignado por
        // un contador atómico), así que no hay ningún lock de fila que serialice la carrera
        // por construcción — dos POST concurrentes con Task.WhenAll alcanzan (mismo patrón sin
        // rendezvous forzado que CatalogosTests, no el de ParametrosTests: acá el alta es un
        // INSERT incondicional con pre-chequeo, no un upsert).
        if (nombreDeIndice.Contains("_cuit", StringComparison.Ordinal))
        {
            return ("cuit_duplicado", "Ya existe un proveedor con ese CUIT en este tenant.");
        }

        // stage-2-clientes-proveedores (task 1.12, backstop map): ux_clientes_numero —
        // backstop del contador atómico de AsignadorDeNumeroCliente (spec: Atomic Per-Tenant
        // Numero Assignment); nunca debería chocar acá bajo operación normal.
        //
        // Ojo: la prueba de atomicidad y la prueba de backstop son cosas DISTINTAS (corregido,
        // judgment-day ronda 1). ClientesEndpointsTests.LaCreacionConcurrenteAsignaNumerosSecuencialesSinExponerElBackstop
        // (Slice 2, task 2.5) prueba que dos altas concurrentes NUNCA disparan esta rama — el
        // lock de fila de `UPDATE ... RETURNING` sobre `numeraciones_clientes` ya serializa las
        // dos transacciones (mismo hallazgo que AsignadorDeNumeroClienteConcurrenciaTests,
        // Slice 1 batch 3), así que esa prueba demuestra la AUSENCIA de esta rama en operación
        // normal, no su backstop. El backstop en sí — que esta rama SÍ traduce el 23505 a 409
        // cuando algo bypassea el contador — lo prueba
        // BackstopClientesYProveedoresTests.UnaFilaConNumeroDuplicadoInsertadaPorFueraDelContadorViolaLaUnicidad
        // (INSERT crudo por SQL que fuerza el duplicado, sin pasar por el contador atómico).
        if (nombreDeIndice.Contains("_numero", StringComparison.Ordinal))
        {
            return ("numero_duplicado", "Ya existe un cliente con ese número en este tenant.");
        }

        if (nombreDeIndice.Contains("_nombre", StringComparison.Ordinal))
        {
            return ("nombre_duplicado", "Ya existe un registro con ese nombre en este alcance.");
        }

        // stage-3-articulos-y-precios (task 1.10, db-error-backstops, ordering care): las dos
        // ramas de acá ABAJO tienen que ir ANTES de la rama genérica "_codigo" — ambos nombres
        // de índice contienen esa substring ("ux_articulos_codigo_interno" arranca justo con
        // "_codigo_interno", "ux_codigos_barra_codigo_tenant" arranca con "_codigo" dentro de
        // "_codigos_barra") y el match por Contains es de arriba hacia abajo: sin este orden,
        // los dos caerían en silencio en la familia genérica codigo_duplicado en vez de su
        // propio código de dominio.
        //
        // stage-3-articulos-y-precios (Slice 2, task 2.8): la prueba de carrera de este
        // backstop ya no está exenta — ServicioDeArticulos.CrearAsync es el camino de
        // escritura real. A diferencia de `ux_clientes_numero` (contador atómico con lock de
        // fila) pero IGUAL que `ux_proveedores_cuit`, el valor autogenerado SÍ tiene un lock de
        // fila que serializa la carrera (numeraciones_articulos, design decision 6) — la
        // carrera GENUINA es la del `codigo_interno` provisto por el cliente HTTP (sin ningún
        // contador de por medio), probada en
        // ArticulosEndpointsTests.LaCreacionConcurrenteConElMismoCodigoInternoProvistoDaExactamenteUnGanador.
        if (nombreDeIndice.Contains("_codigo_interno", StringComparison.Ordinal))
        {
            return ("codigo_interno_duplicado", "Ya existe un artículo con ese código interno en este tenant.");
        }

        // stage-3-articulos-y-precios (Slice 2, task 2.9): la prueba de carrera de este
        // backstop ya no está exenta — ServicioDeArticulos.AgregarCodigoBarraAsync es el camino
        // de escritura real. `codigo` es siempre un valor provisto por el cliente HTTP, sin
        // contador ni lock de fila que serialice nada por construcción (misma familia que
        // `ux_proveedores_cuit`, no la de `ux_clientes_numero`), probada en
        // ArticulosEndpointsTests.LaCreacionConcurrenteConElMismoCodigoDeBarraDaExactamenteUnGanador.
        if (nombreDeIndice.Contains("codigos_barra", StringComparison.Ordinal))
        {
            return ("codigo_barra_duplicado", "Ya existe ese código de barras en este tenant.");
        }

        // ux_codigos_proveedor_proveedor_codigo: también contiene "_codigo", así que va ANTES de la
        // rama genérica. Carrera probada en ArticulosCodigosProveedorTests (dos asociaciones
        // simultáneas del mismo código a artículos distintos: un 201 y un 409).
        if (nombreDeIndice.Contains("codigos_proveedor", StringComparison.Ordinal))
        {
            return ("codigo_proveedor_duplicado", "Ya existe ese código de proveedor para ese proveedor en este tenant.");
        }

        if (nombreDeIndice.Contains("_codigo", StringComparison.Ordinal))
        {
            return ("codigo_duplicado", "Ya existe un registro con ese código.");
        }

        // stage-3-articulos-y-precios (task 1.10): ux_precios_vigente — backstop de "at most
        // one pending future price" (design decisions 3/4). Sin colisión con ninguna otra
        // familia: "_vigente" no aparece en ningún otro nombre de índice del esquema.
        //
        // Slice 3 judgment-day ronda 1 (item 2), REEMPLAZA el comentario anterior sobre task
        // 3.11: ServicioDePrecios.AbrirNuevoPrecioAsync ahora toma un pg_advisory_xact_lock
        // determinístico por par (idArticulo, idListaPrecio) ANTES de leer nada de precios, así que
        // CUALQUIER escritura concurrente sobre el mismo par se serializa de verdad — el segundo
        // llamador espera el lock y, al retomarlo, ve el estado YA COMITEADO por el primero
        // (incluida la fila recién insertada si el primero fue el primer precio del par), y hace
        // un cierre-y-apertura legítimo en vez de chocar contra este índice. Por eso esta carrera
        // YA NO es alcanzable por el camino de servicio: el backstop sigue existiendo como
        // defensa de esquema, pero solo queda alcanzable por una escritura cruda/fuera de banda
        // que bypasee el servicio (misma familia que PK_articulos_empresas, Slice 2 judgment-day
        // ronda 2 — ver ArticulosEndpointsTests.UnaFilaDeSubsetDuplicadaInsertadaPorFueraDelServicioViolaLaPk).
        // La prueba HTTP de este par (antes "un ganador + un 409") se adaptó para probar la
        // serialización real en su lugar: PreciosEndpointsTests.
        // LaCreacionConcurrenteDeDosPrimerosPreciosSeSerializaYAmbosSuceden.
        if (nombreDeIndice.Contains("_vigente", StringComparison.Ordinal))
        {
            return ("precio_vigente_duplicado", "Ya existe un precio vigente para este artículo en esta lista.");
        }

        // ux_listas_precio_default_compartido/empresa (stage-2-clientes-proveedores, backstop
        // map): sembrado originalmente solo por provisioning/backfill (exento de race test en
        // esa etapa, sin camino de escritura de cliente). stage-3-articulos-y-precios (Slice 4,
        // task 4.1/db-error-backstops) cierra la exención: ServicioDeListasPrecio.
        // DesmarcarDefaultActualAsync es ahora el camino de escritura real del intercambio de
        // es_default — la carrera GENUINA (dos listas del mismo alcance compitiendo por
        // convertirse en la nueva default) queda probada en
        // ListasPrecioEndpointsTests.LaAsignacionConcurrenteDeEsDefaultAOtrasDosListasDaExactamenteUnGanador.
        if (nombreDeIndice.Contains("_default", StringComparison.Ordinal))
        {
            return ("default_duplicado", "Ya existe una lista de precios default en este alcance.");
        }

        return null;
    }

    /// <summary>Deja constancia en el log de qué FK disparó el backstop antes de traducirla a
    /// 400 (judgment-day, slice 3 ronda 2): como el match por prefijo también cubre FKs
    /// administradas por la plataforma, este warning es lo único que preserva observabilidad
    /// para ese caso — de otro modo pasaría de un 500 logueado a un 400 silencioso.</summary>
    private static (int EstadoHttp, string Titulo, string Codigo) LogYClasificarReferenciaInvalida(
        string nombreDeFk, ILogger log)
    {
        log.LogWarning("Referencia inválida por la restricción {NombreDeFk}.", nombreDeFk);
        return (StatusCodes.Status400BadRequest, "La referencia indicada no existe.", "referencia_invalida");
    }

    /// <summary>stage-4-ofertas (Slice 1, task 1.7, tasks.md "Orchestrator Decisions Recorded
    /// This Phase" #1): switch por nombre EXACTO de las cuatro CHECKs de <c>ofertas</c> — el
    /// código de las dos exclusividades sigue el código pineado por <c>specs/ofertas/spec.md</c>
    /// (<c>oferta_alcance_invalido</c>/<c>oferta_beneficio_invalido</c>, no el nombre borrador
    /// de <c>design.md</c>), las otras dos siguen el nombre de <c>design.md</c> tal cual
    /// (ningún escenario de spec las pinea distinto).</summary>
    private static (int EstadoHttp, string Titulo, string Codigo)? ClasificarCheckDeOfertas(string nombreDeCheck) =>
        nombreDeCheck switch
        {
            "ck_ofertas_alcance_exclusivo" =>
                (StatusCodes.Status400BadRequest,
                    "La oferta tiene que apuntar a exactamente un artículo, grupo, categoría o familia.",
                    "oferta_alcance_invalido"),

            "ck_ofertas_beneficio_exclusivo" =>
                (StatusCodes.Status400BadRequest,
                    "La oferta tiene que definir exactamente un beneficio: precio unitario, porcentaje o importe fijo.",
                    "oferta_beneficio_invalido"),

            "ck_ofertas_ventana_valida" =>
                (StatusCodes.Status400BadRequest,
                    "La ventana de vigencia de la oferta es inválida.",
                    "ventana_de_oferta_invalida"),

            "ck_ofertas_dias_semana" =>
                (StatusCodes.Status400BadRequest,
                    "Los días de semana de la oferta tienen que ser valores de 1 a 7 sin repetir.",
                    "dias_semana_invalidos"),

            // Nombre inesperado detrás del guard de prefijo "ck_ofertas_" (p.ej. una CHECK nueva
            // agregada al esquema sin actualizar este switch): cae al mismo 500 genérico que
            // cualquier otro caso no mapeado (mismo patrón que ClasificarUnicidad — null en vez
            // de lanzar desde el exception handler).
            _ => null
        };

    /// <summary>stage-5-pos-ventas (Slice 3, task 3.12, tasks.md "Orchestrator Decisions
    /// Recorded This Phase" #2, design: Backstop Map; ampliado en un follow-up con
    /// <c>ck_cobros_importe_no_negativo</c>, gate de DB aprobado 2026-08-04): switch
    /// por nombre EXACTO de las cuatro CHECKs nuevas de <c>comprobantes_venta</c>/
    /// <c>cobros</c>/<c>movimientos_stock</c> — sin prefijo compartido entre las tres
    /// tablas (a diferencia de <c>ClasificarCheckDeOfertas</c>, que sí puede filtrar por
    /// <c>"ck_ofertas_"</c> antes de llamar), así que el caso del switch de arriba llama directo
    /// a esta función.
    /// <c>vuelto_de_pago_negativo</c> se pinea DISTINTO del código de dominio
    /// <c>vuelto_invalido</c> de <c>ValidadorDePagos</c> (regla <c>Σ vuelto &gt; max(0, Σ
    /// importe − total)</c>): son dos familias de rechazo distintas — reusar el mismo texto de
    /// código las confundiría en un log o en el cliente.
    /// <c>pago_importe_negativo</c>, en cambio, REUSA el código de dominio de la regla 0 de
    /// <c>ValidadorDePagos</c> a propósito: es la MISMA regla de negocio (un importe negativo no
    /// tiene significado), esta CHECK es solo su backstop de esquema — un cliente nunca debería
    /// distinguir si el rechazo vino de la validación de aplicación o de la CHECK.</summary>
    private static (int EstadoHttp, string Titulo, string Codigo)? ClasificarCheckDeVentas(string nombreDeCheck) =>
        nombreDeCheck switch
        {
            "ck_comprobantes_venta_numero_positivo" =>
                (StatusCodes.Status400BadRequest,
                    "El número del comprobante tiene que ser positivo.",
                    "numero_de_comprobante_invalido"),

            "ck_cobros_vuelto_no_negativo" =>
                (StatusCodes.Status400BadRequest,
                    "El vuelto de un pago no puede ser negativo.",
                    "vuelto_de_pago_negativo"),

            "ck_cobros_importe_no_negativo" =>
                (StatusCodes.Status400BadRequest,
                    "El importe de un pago no puede ser negativo.",
                    "pago_importe_negativo"),

            "ck_movimientos_stock_cantidad_no_cero" =>
                (StatusCodes.Status400BadRequest,
                    "El movimiento de stock tiene que tener una cantidad distinta de cero.",
                    "movimiento_de_stock_sin_cantidad"),

            "ck_items_comprobante_venta_costo_no_negativo" =>
                (StatusCodes.Status400BadRequest,
                    "El costo de un item de venta no puede ser negativo.",
                    "costo_de_item_invalido"),

            "ck_items_comprobante_venta_estimado_con_costo" =>
                (StatusCodes.Status400BadRequest,
                    "Un item marcado como costo estimado tiene que tener un costo cargado.",
                    "costo_estimado_sin_costo"),

            // Reusa el código de dominio de ReglaDeAjusteManual a propósito: es la misma regla de
            // negocio y la CHECK es solo su backstop de esquema (mismo criterio que
            // pago_importe_negativo).
            "ck_items_comprobante_venta_ajuste_manual_porcentaje_valido" =>
                (StatusCodes.Status400BadRequest,
                    "El ajuste manual tiene que ser un porcentaje distinto de cero, entre -100 y 100.",
                    "ajuste_manual_invalido"),

            // Código distinto: ninguna regla de dominio produce un monto sin porcentaje, así que
            // llegar acá es una escritura fuera de banda, no un error del cliente.
            "ck_items_comprobante_venta_ajuste_manual_con_porcentaje" =>
                (StatusCodes.Status400BadRequest,
                    "Un item con monto de ajuste manual tiene que tener su porcentaje.",
                    "ajuste_manual_sin_porcentaje"),

            // E7-S2 (aplicaciones de cobros a ventas): al aplicar, ReglaDeAplicacionDeCobro valida las mismas reglas con
            // los mismos códigos bajo el FOR UPDATE de los comprobantes. Los triggers también disparan cuando otro escritor
            // cambia lo que miden (la anulación que libera aplicaciones, la edición de un cobro con aplicaciones), y para
            // la parte en cuenta corriente de la venta ServicioDeMediosPago no deja que un medio con cobros entre ni salga
            // de cuenta corriente. Estas ramas traducen lo que igual llegue a la base. Los constraint triggers son
            // diferidos: fallan al comitear, no al insertar. Las FKs fk_aplicaciones_cobro_* salen como
            // referencia_invalida por el backstop genérico de las fk_*.
            "ck_aplicaciones_cobro_importe_positivo" =>
                (StatusCodes.Status400BadRequest,
                    "El importe de una aplicación de cobro tiene que ser positivo.",
                    "aplicacion_importe_invalido"),

            "tg_aplicaciones_cobro_comprobantes_validos" =>
                (StatusCodes.Status409Conflict,
                    "El cobro solo se aplica de un recibo emitido a una venta emitida.",
                    "aplicacion_cobro_comprobante_invalido"),

            "tg_aplicaciones_cobro_no_excede_cobro" =>
                (StatusCodes.Status409Conflict,
                    "Las aplicaciones superan lo cobrado del recibo.",
                    "cobro_excede_disponible"),

            "tg_aplicaciones_cobro_no_excede_venta" =>
                (StatusCodes.Status409Conflict,
                    "Las aplicaciones superan la parte en cuenta corriente de la venta.",
                    "aplicacion_excede_saldo_de_venta"),

            "tg_aplicaciones_cobro_mismo_cliente" =>
                (StatusCodes.Status409Conflict,
                    "El recibo y la venta tienen que ser del mismo cliente.",
                    "aplicacion_cobro_otro_cliente"),

            _ => null
        };

    /// <summary>stage-6-turnos-caja (Slice 1, task 1.7, tasks.md "Orchestrator Decisions
    /// Recorded This Phase" — design decisión 8): switch por nombre EXACTO de las seis CHECKs
    /// nuevas de <c>turnos_caja</c>/<c>movimientos_caja</c>/<c>pagos</c>/
    /// <c>movimientos_tesoreria</c>. <c>ck_movimientos_caja_motivo_minimo</c> y
    /// <c>ck_movimientos_caja_importe</c> cubren, cada una, una sola regla UNIFORME sobre los
    /// tres <c>tipo_movimiento_caja</c> (design decisión 8: sin rama por tipo) — la CHECK en sí
    /// no puede distinguir qué tipo la disparó, así que su código de backstop es genérico y
    /// DISTINTO de los dos códigos de dominio que sí distinguen por tipo
    /// (<c>movimiento_de_caja_sin_motivo</c> para retiro/refuerzo,
    /// <c>motivo_de_apertura_cajon_invalido</c> para apertura_cajon — ambos de
    /// <c>ReglaDeMovimientosDeCaja</c>, Slice 2): mismo criterio que
    /// <c>ck_cobros_vuelto_no_negativo</c>, que tampoco reusa el código de una regla
    /// de dominio distinta.</summary>
    private static (int EstadoHttp, string Titulo, string Codigo)? ClasificarCheckDeCaja(string nombreDeCheck) =>
        nombreDeCheck switch
        {
            "ck_turnos_caja_fondo_inicial_no_negativo" =>
                (StatusCodes.Status400BadRequest,
                    "El fondo inicial no puede ser negativo.",
                    "fondo_inicial_negativo"),

            "ck_turnos_caja_cierre_consistente" =>
                (StatusCodes.Status400BadRequest,
                    "El turno quedó en un estado de cierre inconsistente.",
                    "turno_cierre_inconsistente"),

            // judgment-day JD-E5a-2 (DB CHANGE GATE aprobado): ck_turnos_caja_medio_efectivo_solo_cerrado
            // — defensa en profundidad de ServicioDeTurnos.InsertarArqueosYTesoreriaAsync, que
            // SIEMPRE fija id_medio_pago_efectivo después del UPDATE guardado que transiciona a
            // 'cerrado' (nunca antes). Inalcanzable por operación normal — backstop de una
            // escritura cruda/fuera de banda que intente pinear el ancla en un turno abierto.
            "ck_turnos_caja_medio_efectivo_solo_cerrado" =>
                (StatusCodes.Status400BadRequest,
                    "El medio de pago efectivo del cierre solo puede fijarse en un turno cerrado.",
                    "medio_efectivo_solo_en_cierre"),

            "ck_movimientos_caja_importe" =>
                (StatusCodes.Status400BadRequest,
                    "El importe del movimiento de caja no es válido para ese tipo.",
                    "movimiento_de_caja_importe_invalido"),

            "ck_movimientos_caja_motivo_minimo" =>
                (StatusCodes.Status400BadRequest,
                    "El motivo del movimiento de caja tiene que tener al menos 5 caracteres.",
                    "movimiento_de_caja_motivo_invalido"),

            "ck_pagos_importe_positivo" =>
                (StatusCodes.Status400BadRequest,
                    "El importe del gasto tiene que ser positivo.",
                    "gasto_importe_invalido"),

            // GastosOrigenFondosYTesoreriaPorEmpresa: defensa en profundidad de
            // ServicioDePagos.RegistrarAsync, que hoy solo emite origen_fondos = caja_turno y
            // siempre con un turno resuelto. Inalcanzable por operación normal — backstop de una
            // escritura cruda/fuera de banda (misma familia que ck_turnos_caja_medio_efectivo_solo_cerrado).
            "ck_pagos_caja_turno_requiere_turno" =>
                (StatusCodes.Status400BadRequest,
                    "Un gasto de caja de turno tiene que tener un turno.",
                    "gasto_caja_turno_requiere_turno"),

            // E2-S1 (líneas por medio de pago): ServicioDePagos escribe un ítem por línea, con el medio y el
            // importe validados por ReglaDeLineasDePago, así que ninguna de las tres ramas es alcanzable por operación
            // normal. Son backstops de una escritura cruda/fuera de banda; las FKs fk_items_pago_* salen como
            // referencia_invalida por el backstop genérico de las fk_*.
            "ck_items_pago_importe_positivo" =>
                (StatusCodes.Status400BadRequest,
                    "El importe de una línea de pago tiene que ser positivo.",
                    "item_de_pago_importe_invalido"),

            "ck_items_pago_referencia_longitud" =>
                (StatusCodes.Status400BadRequest,
                    "La referencia de una línea de pago no puede superar los 100 caracteres.",
                    "item_de_pago_referencia_invalida"),

            // Constraint trigger diferido: falla al comitear, no al insertar la línea.
            "tg_items_pago_suma_igual_importe" =>
                (StatusCodes.Status400BadRequest,
                    "La suma de las líneas del pago no coincide con su importe.",
                    "pago_suma_de_items_invalida"),

            // E3-S1a (aplicaciones de pagos a compras): los escritores (alta, vincular, aplicar, editar y baja de un
            // pago) calculan el tope de cada aplicación con los locks de todas las compras involucradas y del pago, así
            // que ninguna rama es alcanzable por operación normal; son el backstop de una escritura que se salte esos locks. Los dos constraint triggers son diferidos: fallan al comitear, no al insertar.
            // Las FKs fk_aplicaciones_pago_* salen como referencia_invalida por el backstop genérico de las fk_*.
            "ck_aplicaciones_pago_importe_positivo" =>
                (StatusCodes.Status400BadRequest,
                    "El importe de una aplicación de pago tiene que ser positivo.",
                    "aplicacion_importe_invalido"),

            "tg_aplicaciones_pago_no_excede_pago" =>
                (StatusCodes.Status409Conflict,
                    "Las aplicaciones superan el importe del pago, o el pago está dado de baja.",
                    "aplicacion_excede_pago"),

            // Aplicaciones de notas de crédito de compra a facturas: los escritores (aplicar, pagar una factura con crédito de
            // notas, la confirmación de una nota con factura asociada) calculan cada tope con los locks de la nota y de las
            // facturas, así que ninguna rama es alcanzable por operación normal; son el backstop de una escritura que se salte
            // esos locks. Los constraint triggers son diferidos: fallan al comitear, no al insertar. El tope combinado de una
            // factura (pagos más notas) sale por tg_aplicaciones_pago_no_excede_compra, de más abajo.
            // Las FKs fk_aplicaciones_nota_credito_compra_* salen como referencia_invalida por el backstop genérico de las fk_*.
            "ck_aplicaciones_nota_credito_compra_importe_positivo" =>
                (StatusCodes.Status400BadRequest,
                    "El importe de una aplicación de nota de crédito tiene que ser positivo.",
                    "aplicacion_importe_invalido"),

            "tg_aplicaciones_nota_credito_no_excede_nota" =>
                (StatusCodes.Status409Conflict,
                    "Las aplicaciones superan el total de la nota de crédito, o la nota no admite aplicaciones.",
                    "aplicacion_excede_nota_de_credito"),

            "tg_aplicaciones_nota_credito_no_excede_compra" =>
                (StatusCodes.Status409Conflict,
                    "La nota de crédito no se puede aplicar a esa compra: tiene que ser una factura confirmada del mismo proveedor.",
                    "aplicacion_nota_de_credito_no_admitida"),

            "tg_aplicaciones_pago_no_excede_compra" =>
                (StatusCodes.Status409Conflict,
                    "Las aplicaciones (pagos y notas de crédito) superan el total de la compra, o la compra o el pago no admiten aplicaciones.",
                    "aplicacion_excede_compra"),

            "ck_movimientos_tesoreria_cadena" =>
                (StatusCodes.Status400BadRequest,
                    "La cadena de tesorería es inconsistente (final tiene que ser inicio + ingreso − egreso).",
                    "tesoreria_cadena_invalida"),

            _ => null
        };

    /// <summary>stage-8-compras-transferencias-inventario (Slice 1, task 1.10, db-error-backstops,
    /// design: Backstop Map): switch por nombre EXACTO de las cinco CHECKs nuevas de
    /// <c>comprobantes_compra</c>/<c>items_comprobante_compra</c>, detrás del guard de prefijo
    /// del caso de arriba (el criterio de <c>ClasificarCheckDeOfertas</c>).</summary>
    private static (int EstadoHttp, string Titulo, string Codigo)? ClasificarCheckDeCompras(string nombreDeCheck) =>
        nombreDeCheck switch
        {
            "ck_comprobantes_compra_confirmada_completa" =>
                (StatusCodes.Status400BadRequest,
                    "La compra no puede confirmarse sin número de comprobante y fecha.",
                    "compra_incompleta_para_confirmar"),

            "ck_comprobantes_compra_total_no_negativo" =>
                (StatusCodes.Status400BadRequest,
                    "El total de la compra no puede ser negativo.",
                    "totales_de_compra_invalidos"),

            "ck_items_comprobante_compra_cantidad_no_cero" =>
                (StatusCodes.Status400BadRequest,
                    "La cantidad de un ítem de compra tiene que ser distinta de cero.",
                    "cantidad_de_item_invalida"),

            "ck_items_comprobante_compra_costo_no_negativo" =>
                (StatusCodes.Status400BadRequest,
                    "El costo unitario de un ítem de compra no puede ser negativo.",
                    "costo_de_item_invalido"),

            "ck_items_comprobante_compra_descuento_no_negativo" =>
                (StatusCodes.Status400BadRequest,
                    "El descuento de un ítem de compra no puede ser negativo.",
                    "importes_de_item_invalidos"),

            // stage-12-lotes-vencimientos (Slice 5, judgment-day, FIX 1b): backstop de
            // ck_items_comprobante_compra_lote_input — ServicioDeCompras.ValidarVencimientosDeRecepcion
            // (guard primario, FIX 1a) ya rechaza esto ANTES de tocar la base en el camino normal
            // (Crear/ActualizarBorradorAsync); esta rama queda como defensa de esquema pura ante
            // cualquier camino futuro que la esquive, mismo código de dominio
            // (lote_input_incompleto) para que el cliente nunca distinga cuál capa lo atajó.
            "ck_items_comprobante_compra_lote_input" =>
                (StatusCodes.Status400BadRequest,
                    "Un ítem con codigo_lote tiene que traer también fecha_vencimiento.",
                    "lote_input_incompleto"),

            // ReglaDePercepciones rechaza antes tipo, importes y alícuota fuera de rango; estas tres
            // ramas atrapan una escritura que esquive esa regla.
            "ck_percepciones_comprobante_compra_tipo" =>
                (StatusCodes.Status400BadRequest,
                    "El tipo de percepción tiene que ser 'iibb' o 'iva'.",
                    "percepcion_tipo_invalido"),

            "ck_percepciones_comprobante_compra_importes_no_negativos" =>
                (StatusCodes.Status400BadRequest,
                    "La base imponible y el importe de una percepción no pueden ser negativos.",
                    "percepcion_importes_invalidos"),

            "ck_percepciones_comprobante_compra_alicuota_rango" =>
                (StatusCodes.Status400BadRequest,
                    "La alícuota de una percepción tiene que estar entre 0 y 100.",
                    "percepcion_alicuota_invalida"),

            // Backstop de ck_items_comprobante_compra_concepto_sin_efectos — el servicio y
            // CalculadorDeCompra ya rechazan antes lote, bultos y actualizaCosto en una línea por
            // concepto; esta rama atrapa una escritura que esquive esos guards.
            "ck_items_comprobante_compra_concepto_sin_efectos" =>
                (StatusCodes.Status400BadRequest,
                    "Una línea por concepto no puede llevar lote, bultos, costo ni precio sugerido.",
                    "concepto_con_efectos"),

            // Backstop de ck_items_comprobante_compra_codigo_proveedor_normalizado — el servicio recorta el
            // código y trata el vacío como ausente antes de escribir; esta rama atrapa una escritura que lo esquive.
            "ck_items_comprobante_compra_codigo_proveedor_normalizado" =>
                (StatusCodes.Status400BadRequest,
                    "El código de proveedor de un ítem de compra tiene que venir recortado y no vacío.",
                    "codigo_proveedor_invalido"),

            _ => null
        };

    /// <summary>stage-16-ordenes-de-compra (Slice 1, task 1.19, design decisión 10, proposal §E):
    /// switch por nombre EXACTO de las tres CHECKs de <c>ordenes_compra</c>/
    /// <c>items_orden_compra</c>, detrás del guard de prefijo del caso de arriba. La CHECK de
    /// <c>ordenes_compra</c> es 409 (server-derivada, no entra por input de cliente — un rechazo de esquema acá
    /// solo puede significar una escritura cruda). Las dos de <c>items_orden_compra</c> son 400, misma familia y
    /// mismo status que <c>ck_items_comprobante_compra_cantidad_no_cero</c>/
    /// <c>..._costo_no_negativo</c> en <see cref="ClasificarCheckDeCompras"/>: ambas reciben
    /// input real de cliente (cantidad pedida, costo estimado) y el servicio ya las valida
    /// primero con el mismo código de dominio — esta rama es solo el backstop de esquema.</summary>
    private static (int EstadoHttp, string Titulo, string Codigo)? ClasificarCheckDeOrdenesDeCompra(string nombreDeCheck) =>
        nombreDeCheck switch
        {
            "ck_ordenes_compra_numero_asignado" =>
                (StatusCodes.Status409Conflict,
                    "Una orden de compra que no está anulada tiene que tener número.",
                    "orden_compra_sin_numero"),

            // Lote recurrente: server-derivadas (días y rango ya los valida el servicio con 400), así que acá solo llegan por
            // una escritura cruda.
            "ck_ordenes_compra_recurrentes_dias" =>
                (StatusCodes.Status400BadRequest,
                    "Los días de un lote recurrente son de lunes a domingo y tiene que haber al menos uno.",
                    "lote_dias_invalidos"),

            "ck_ordenes_compra_recurrentes_rango" =>
                (StatusCodes.Status400BadRequest,
                    "La fecha desde de un lote recurrente no puede ser posterior a la fecha hasta.",
                    "lote_rango_invalido"),

            "ck_items_orden_compra_cantidad_positiva" =>
                (StatusCodes.Status400BadRequest,
                    "La cantidad pedida de un ítem de orden de compra tiene que ser positiva.",
                    "cantidad_pedida_invalida"),

            "ck_items_orden_compra_costo_no_negativo" =>
                (StatusCodes.Status400BadRequest,
                    "El costo estimado de un ítem de orden de compra no puede ser negativo.",
                    "costo_estimado_invalido"),

            "ck_items_orden_compra_descuento_porcentaje" =>
                (StatusCodes.Status400BadRequest,
                    "El descuento de un ítem de orden de compra tiene que estar entre 0 y 100 por ciento.",
                    "descuento_de_item_invalido"),

            "ck_items_orden_compra_bultos_no_negativos" =>
                (StatusCodes.Status400BadRequest,
                    "Los bultos y las unidades por bulto de un ítem de orden de compra no pueden ser negativos.",
                    "cantidad_de_item_invalida"),

            "ck_items_orden_compra_concepto_sin_bultos" =>
                (StatusCodes.Status400BadRequest,
                    "Una línea por concepto de una orden de compra no admite bultos ni unidades por bulto.",
                    "concepto_con_bultos"),

            _ => null
        };

    /// <summary>stage-17-presupuestos-y-remitos (Slice 1, tasks 1.24-1.25, design decisión 18,
    /// proposal §J): switch por nombre EXACTO de las dos CHECKs nuevas de
    /// <c>presupuestos</c>/<c>items_presupuesto</c>, detrás del guard de prefijo del caso de
    /// arriba. Las dos son 409/400 respectivamente por el mismo criterio que
    /// <see cref="ClasificarCheckDeOrdenesDeCompra"/>: <c>ck_presupuestos_envio_completo</c> es
    /// server-derivada (ningún input de cliente la dispara directo, un rechazo de esquema acá
    /// solo puede significar una escritura cruda) → 409; <c>ck_items_presupuesto_cantidad_positiva</c>
    /// recibe input real de cliente (cantidad de línea) y el servicio ya la valida primero con
    /// el mismo código de dominio (<c>cantidad_de_linea_invalida</c>) → 400, esta rama es solo
    /// el backstop de esquema.</summary>
    private static (int EstadoHttp, string Titulo, string Codigo)? ClasificarCheckDePresupuestos(string nombreDeCheck) =>
        nombreDeCheck switch
        {
            "ck_presupuestos_envio_completo" =>
                (StatusCodes.Status409Conflict,
                    "El número, la fecha de envío y el vencimiento del presupuesto tienen que llegar juntos.",
                    "presupuesto_envio_incompleto"),

            "ck_items_presupuesto_cantidad_positiva" =>
                (StatusCodes.Status400BadRequest,
                    "La cantidad de una línea de presupuesto tiene que ser positiva.",
                    "cantidad_de_linea_invalida"),

            _ => null
        };

    /// <summary>stage-17-presupuestos-y-remitos (Slice 4, tasks 4.24-4.26, design decisión 18,
    /// proposal §J): switch por nombre EXACTO de las cinco CHECKs nuevas de
    /// <c>remitos</c>/<c>items_remito</c>, detrás del guard de prefijo del caso de arriba.
    /// <c>ck_remitos_salida_completa</c>/<c>ck_remitos_facturacion</c> son server-derivadas
    /// (ningún input de cliente las dispara directo) → 409, mismo criterio que
    /// <c>ck_presupuestos_envio_completo</c>. <c>ck_items_remito_cantidad_positiva</c> recibe
    /// input real de cliente y el servicio ya la valida primero con el mismo código de dominio
    /// (<c>cantidad_de_linea_invalida</c>) → 400. <c>ck_items_remito_costo_no_negativo</c>/
    /// <c>ck_items_remito_estimado_con_costo</c> son server-derivadas (el costo se congela al
    /// emitir, slice 5) → 400, mismo criterio que
    /// <see cref="ClasificarCheckDeVentas"/>'s CHECKs de costo.</summary>
    private static (int EstadoHttp, string Titulo, string Codigo)? ClasificarCheckDeRemitos(string nombreDeCheck) =>
        nombreDeCheck switch
        {
            "ck_remitos_salida_completa" =>
                (StatusCodes.Status409Conflict,
                    "El número y la fecha de salida del remito tienen que llegar juntos.",
                    "remito_salida_incompleta"),

            "ck_remitos_facturacion" =>
                (StatusCodes.Status409Conflict,
                    "El estado facturado y la factura ligada del remito tienen que llegar juntos.",
                    "remito_facturacion_incoherente"),

            "ck_items_remito_cantidad_positiva" =>
                (StatusCodes.Status400BadRequest,
                    "La cantidad de una línea de remito tiene que ser positiva.",
                    "cantidad_de_linea_invalida"),

            "ck_items_remito_costo_no_negativo" =>
                (StatusCodes.Status400BadRequest,
                    "El costo de una línea de remito no puede ser negativo.",
                    "costo_de_linea_invalido"),

            "ck_items_remito_estimado_con_costo" =>
                (StatusCodes.Status400BadRequest,
                    "Una línea de remito marcada como costo estimado tiene que tener un costo.",
                    "costo_estimado_invalido"),

            _ => null
        };

    /// <summary>stage-19a-slice1 (task 1.22, db-error-backstops, design.md mutation targets
    /// 4-11): switch por nombre EXACTO de las 8 CHECKs nuevas de <c>puntos_venta</c>/
    /// <c>comprobantes_venta</c>/<c>certificados_fiscales</c>/<c>numeraciones_fiscales</c>, sin
    /// prefijo compartido entre las cuatro tablas (mismo criterio que
    /// <see cref="ClasificarCheckDeVentas"/>/<see cref="ClasificarCheckDeCaja"/>). El criterio de
    /// status: una CHECK de FORMATO/RANGO de un valor (número, dígitos, tamaño de bytes) → 400;
    /// una CHECK de COHERENCIA entre dos columnas que tienen que llegar juntas/coincidir → 409,
    /// mismo criterio que <c>ck_remitos_facturacion</c>/<c>ck_ordenes_compra_envio_completo</c>
    /// en <see cref="ClasificarCheckDeOrdenesDeCompra"/>/<see cref="ClasificarCheckDeRemitos"/>.
    /// Sin camino de escritura de cliente en ESTA slice para ninguna de las 8 (el ABM de
    /// certificados y la emisión fiscal llegan en slices 4/5) — todas probadas con INSERT/UPDATE
    /// crudo, no con una carrera real.</summary>
    private static (int EstadoHttp, string Titulo, string Codigo)? ClasificarCheckDeFiscal(string nombreDeCheck) =>
        nombreDeCheck switch
        {
            "ck_puntos_venta_numero_fiscal_rango" =>
                (StatusCodes.Status400BadRequest,
                    "El número fiscal del punto de venta tiene que estar entre 1 y 99999.",
                    "numero_fiscal_invalido"),

            "ck_comprobantes_venta_fiscal_coherente" =>
                (StatusCodes.Status409Conflict,
                    "El estado fiscal del comprobante es inconsistente con su CAE.",
                    "comprobante_fiscal_incoherente"),

            "ck_comprobantes_venta_cae_digitos" =>
                (StatusCodes.Status400BadRequest,
                    "El CAE tiene que ser un número de 14 dígitos.",
                    "cae_invalido"),

            "ck_certificados_fiscales_vigencia" =>
                (StatusCodes.Status400BadRequest,
                    "La vigencia del certificado fiscal es inválida.",
                    "vigencia_de_certificado_invalida"),

            "ck_certificados_fiscales_cuit" =>
                (StatusCodes.Status400BadRequest,
                    "El CUIT titular del certificado tiene que tener 11 dígitos.",
                    "cuit_titular_invalido"),

            "ck_certificados_fiscales_material" =>
                (StatusCodes.Status400BadRequest,
                    "El material de clave cifrado del certificado es inválido.",
                    "material_de_clave_invalido"),

            "ck_numeraciones_fiscales_rango" =>
                (StatusCodes.Status400BadRequest,
                    "El número de la serie fiscal está fuera de rango.",
                    "numero_fiscal_de_serie_invalido"),

            "ck_numeraciones_fiscales_sincronizacion" =>
                (StatusCodes.Status409Conflict,
                    "El último autorizado por ARCA y su fecha de sincronización tienen que llegar juntos.",
                    "numeracion_fiscal_sincronizacion_incoherente"),

            _ => null
        };
}
