using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Application.Usuarios;
using Ways.Domain.Common;
using Ways.Domain.Proveedores;
using static Ways.Application.Busqueda.BusquedaSinAcentos;

namespace Ways.Application.Proveedores;

/// <summary>
/// ABM de proveedores (design decision 1: entidad/servicio dedicados, no
/// <c>ServicioDeCatalogo&lt;T,..&gt;</c> — dedupe por <see cref="Proveedor.Cuit"/> tenant-wide,
/// no por nombre/empresa-par). Autorización: <c>Politicas.GestionDeCatalogo</c> aplicada en la
/// capa de API — sin chequeo de rol acá adentro, mismo criterio que
/// <see cref="Clientes.ServicioDeClientes"/>/<see cref="Catalogos.ServicioDeCatalogo{T,TListado,TAlta}"/>.
///
/// A diferencia de <see cref="Clientes.ServicioDeClientes"/>, no hay contador atómico ni
/// transacción explícita que envolver: el alta es un INSERT incondicional + <c>SaveChangesAsync</c>
/// directo, mismo shape que <see cref="Catalogos.ServicioDeCatalogo{T,TListado,TAlta}.CrearAsync"/>
/// (pre-chequeo de disponibilidad + INSERT, sin <c>AsignadorDeNumeroCliente</c> de por medio) —
/// esto también significa que, a diferencia de <c>ServicioDeClientes</c>, el alta completa SÍ es
/// testeable con el proveedor InMemory (ver <c>ServicioDeProveedoresTests</c>).
///
/// <see cref="EliminarAsync"/> (fix/bajas-catalogos-guarda-de-uso) SÍ abre transacción
/// explícita, a diferencia del resto de este servicio: la baja necesita el lock de
/// <see cref="GuardaDeReferencias.BloquearFilaAsync{T}"/> tomado ANTES de releer la fila — mismo
/// criterio que <see cref="Catalogos.ServicioDeCatalogo{T,TListado,TAlta}.EliminarAsync"/>, que
/// no reutiliza porque <see cref="Proveedor"/> no extiende <c>CatalogoSimple</c> (design decision
/// 1 de arriba).
/// </summary>
public class ServicioDeProveedores(IWaysDbContext db, IRelojDelSistema reloj, GuardaDeReferencias guarda)
{
    private const int DigitosDelCuit = 11;

    public async Task<PaginaDeProveedores> ListarAsync(
        string? busqueda = null,
        bool incluirEliminados = false,
        int pagina = 1,
        int tamanio = 25,
        string? cuit = null,
        FiltrosDeProveedores? filtros = null,
        string? orden = null,
        string? direccion = null,
        CancellationToken ct = default)
    {
        pagina = Math.Max(pagina, 1);
        tamanio = Math.Clamp(tamanio, 1, 200);

        // Antes de leer nada: un cuit que no tiene 11 dígitos o un orden desconocido es un pedido inválido aunque
        // no haya filas.
        var digitosDelCuit = cuit is null ? null : ExigirDigitosDeCuit(cuit);
        var ordenPedido = OrdenDeProveedores.Interpretar(orden, direccion);
        OrdenDeProveedores.InterpretarSaldo(filtros?.Saldo);

        var query = db.Proveedores.AsQueryable();

        if (incluirEliminados)
        {
            // Solo la baja lógica: ignorar todos los filtros de un tirón también saltearía
            // el de tenant (ADR-6) — mismo criterio que ServicioDeClientes.ListarAsync.
            query = query.IgnoreQueryFilters(["BajaLogica"]);
        }

        if (!string.IsNullOrWhiteSpace(busqueda))
        {
            // Sin mayúsculas ni acentos (BusquedaSinAcentos).
            var patron = PatronDeContiene(busqueda.Trim());
            query = query.Where(p =>
                Coincide(p.RazonSocial, patron) ||
                Coincide(p.NombreFantasia, patron) ||
                Coincide(p.Cuit, patron));
        }

        if (digitosDelCuit is not null)
        {
            query = ConCuit(query, digitosDelCuit);
        }

        if (filtros is not null)
        {
            query = OrdenDeProveedores.Filtrar(query, filtros);
        }

        var total = await query.CountAsync(ct);
        var (totalDebo, totalAFavor) = await OrdenDeProveedores.TotalizarAsync(query, ct);

        var items = await OrdenDeProveedores.Ordenar(query, ordenPedido)
            .Skip((pagina - 1) * tamanio)
            .Take(tamanio)
            .Select(p => Proyectar(p))
            .ToListAsync(ct);

        return new PaginaDeProveedores(items, total, pagina, tamanio, totalDebo, totalAFavor);
    }

    /// <summary>Proveedores vivos cuyo CUIT, comparando solo dígitos, es el pedido: <c>30-71234567-9</c>,
    /// <c>30712345679</c> y <c>30 71234567 9</c> son el mismo. El CUIT se guarda tal como se cargó, así que
    /// puede haber más de un match (la unicidad por tenant es sobre el texto exacto). Un CUIT que no tiene
    /// 11 dígitos es 400 <c>cuit_invalido</c>.</summary>
    public async Task<List<ProveedorListado>> BuscarPorCuitAsync(string cuit, CancellationToken ct = default)
    {
        var digitos = ExigirDigitosDeCuit(cuit);

        return await ConCuit(db.Proveedores.AsQueryable(), digitos)
            .OrderBy(p => p.RazonSocial)
            .Select(p => Proyectar(p))
            .ToListAsync(ct);
    }

    /// <summary>Igualdad sobre los dígitos del CUIT guardado, traducida a <c>cuit ~ patrón</c>. No se usa
    /// <c>Regex.Replace</c>: Npgsql lo traduce a <c>regexp_replace</c> sin la bandera <c>g</c>, que solo quita
    /// el primer separador. El patrón admite cualquier cantidad de no-dígitos entre los dígitos pedidos.</summary>
    private static IQueryable<Proveedor> ConCuit(IQueryable<Proveedor> query, string digitos)
    {
        var patron = "^[^0-9]*" + string.Join("[^0-9]*", digitos.Select(d => d.ToString())) + "[^0-9]*$";
        return query.Where(p => p.Cuit != null && Regex.IsMatch(p.Cuit, patron));
    }

    private static string ExigirDigitosDeCuit(string cuit)
    {
        var digitos = Regex.Replace(cuit, "[^0-9]", "");

        if (digitos.Length != DigitosDelCuit)
        {
            throw new ErrorDominio("cuit_invalido", "El CUIT tiene que tener 11 dígitos.", 400);
        }

        return digitos;
    }

    /// <summary>JD-A1 (judgment-day): fuente de <c>GET /api/proveedores/opciones</c>
    /// (<c>Politicas.OperacionDePos</c>) — a diferencia de <see cref="ListarAsync"/>, filtra por
    /// <see cref="Proveedor.Activo"/> (el selector del formulario de pagos no tiene que ofrecer
    /// proveedores inactivos) y proyecta solo <see cref="OpcionDeProveedor"/>, nunca
    /// <see cref="ProveedorListado"/> completo. La baja lógica y el alcance de tenant siguen
    /// aplicados por los filtros globales de EF/RLS de <c>db.Proveedores</c>, igual que en
    /// <see cref="ListarAsync"/> — acá no se llama <c>IgnoreQueryFilters</c>.</summary>
    public async Task<List<OpcionDeProveedor>> ListarOpcionesAsync(CancellationToken ct = default) =>
        await db.Proveedores
            .Where(p => p.Activo)
            .OrderBy(p => p.RazonSocial)
            .Select(p => new OpcionDeProveedor(p.Id, p.RazonSocial, p.NombreFantasia))
            .ToListAsync(ct);

    public async Task<ProveedorListado> ObtenerAsync(int id, CancellationToken ct = default)
    {
        var proveedor = await BuscarAsync(id, ct);
        return Proyectar(proveedor);
    }

    public async Task<ProveedorListado> CrearAsync(AltaProveedor datos, CancellationToken ct = default)
    {
        var razonSocial = NormalizarRequerido(datos.RazonSocial, "razon_social", 150);
        var nombreFantasia = NormalizarOpcional(datos.NombreFantasia, "nombre_fantasia", 150);
        var cuit = NormalizarCuit(datos.Cuit);
        var domicilio = NormalizarOpcional(datos.Domicilio, "domicilio", 255);
        var telefono = NormalizarOpcional(datos.Telefono, "telefono", 50);
        var email = NormalizarOpcional(datos.Email, "email", 255);
        var vendedor = NormalizarOpcional(datos.Vendedor, "vendedor", 150);
        var celularVendedor = NormalizarOpcional(datos.CelularVendedor, "celular_vendedor", 50);
        var supervisor = NormalizarOpcional(datos.Supervisor, "supervisor", 150);
        var celularSupervisor = NormalizarOpcional(datos.CelularSupervisor, "celular_supervisor", 50);
        var observaciones = NormalizarOpcional(datos.Observaciones, "observaciones", null);

        ExigirIdRequerido(datos.IdCondicionFiscal, "id_condicion_fiscal");
        ExigirMargenValido(datos.Margen);
        await ExigirCondicionFiscalValidaAsync(datos.IdCondicionFiscal, ct);
        await ExigirEmpresaValidaAsync(datos.IdEmpresa, ct);

        // db-error-backstops: pre-chequeo best-effort — el backstop real sigue siendo
        // ux_proveedores_cuit (23505 -> 409 cuit_duplicado, ManejadorDeErrores). No reemplaza
        // la constraint: dos altas concurrentes con el mismo cuit pueden pasar las dos este
        // chequeo y competir recién en el SaveChangesAsync (spec: Concurrent creation race
        // yields exactly one winner).
        await ExigirCuitDisponibleAsync(cuit, excluirId: null, ct);

        var ahora = reloj.Ahora;
        var proveedor = new Proveedor
        {
            RazonSocial = razonSocial,
            NombreFantasia = nombreFantasia,
            Cuit = cuit,
            IdCondicionFiscal = datos.IdCondicionFiscal,
            Domicilio = domicilio,
            Telefono = telefono,
            Email = email,
            Vendedor = vendedor,
            CelularVendedor = celularVendedor,
            Supervisor = supervisor,
            CelularSupervisor = celularSupervisor,
            Margen = datos.Margen,
            Observaciones = observaciones,
            IdEmpresa = datos.IdEmpresa,
            Activo = datos.Activo,
            PercibeIibb = datos.PercibeIibb,
            PercibeIva = datos.PercibeIva,
            PreciosIncluyenIva = datos.PreciosIncluyenIva,
            CreatedAt = ahora,
            UpdatedAt = ahora
        };

        db.Proveedores.Add(proveedor);
        await db.SaveChangesAsync(ct);

        return Proyectar(proveedor);
    }

    public async Task<ProveedorListado> ActualizarAsync(int id, EdicionProveedor datos, CancellationToken ct = default)
    {
        var proveedor = await BuscarAsync(id, ct);

        var razonSocial = NormalizarRequerido(datos.RazonSocial, "razon_social", 150);
        var nombreFantasia = NormalizarOpcional(datos.NombreFantasia, "nombre_fantasia", 150);
        var cuit = NormalizarCuit(datos.Cuit, cuitGuardado: proveedor.Cuit);
        var domicilio = NormalizarOpcional(datos.Domicilio, "domicilio", 255);
        var telefono = NormalizarOpcional(datos.Telefono, "telefono", 50);
        var email = NormalizarOpcional(datos.Email, "email", 255);
        var vendedor = NormalizarOpcional(datos.Vendedor, "vendedor", 150);
        var celularVendedor = NormalizarOpcional(datos.CelularVendedor, "celular_vendedor", 50);
        var supervisor = NormalizarOpcional(datos.Supervisor, "supervisor", 150);
        var celularSupervisor = NormalizarOpcional(datos.CelularSupervisor, "celular_supervisor", 50);
        var observaciones = NormalizarOpcional(datos.Observaciones, "observaciones", null);

        ExigirIdRequerido(datos.IdCondicionFiscal, "id_condicion_fiscal");
        ExigirMargenValido(datos.Margen);
        await ExigirCondicionFiscalValidaAsync(datos.IdCondicionFiscal, ct);
        await ExigirEmpresaValidaAsync(datos.IdEmpresa, ct);
        await ExigirCuitDisponibleAsync(cuit, excluirId: id, ct);

        proveedor.RazonSocial = razonSocial;
        proveedor.NombreFantasia = nombreFantasia;
        proveedor.Cuit = cuit;
        proveedor.IdCondicionFiscal = datos.IdCondicionFiscal;
        proveedor.Domicilio = domicilio;
        proveedor.Telefono = telefono;
        proveedor.Email = email;
        proveedor.Vendedor = vendedor;
        proveedor.CelularVendedor = celularVendedor;
        proveedor.Supervisor = supervisor;
        proveedor.CelularSupervisor = celularSupervisor;
        proveedor.Margen = datos.Margen;
        proveedor.Observaciones = observaciones;
        proveedor.IdEmpresa = datos.IdEmpresa;
        proveedor.Activo = datos.Activo;
        proveedor.PercibeIibb = datos.PercibeIibb;
        proveedor.PercibeIva = datos.PercibeIva;
        proveedor.PreciosIncluyenIva = datos.PreciosIncluyenIva;
        proveedor.UpdatedAt = reloj.Ahora;

        await db.SaveChangesAsync(ct);

        return Proyectar(proveedor);
    }

    /// <summary>Baja lógica: escribe <c>deleted_at</c>, no borra la fila. Sin guard de fila
    /// protegida (a diferencia de <c>ServicioDeClientes.EliminarAsync</c>) — proveedores no
    /// tiene un equivalente al Consumidor Final. Desde fix/bajas-catalogos-guarda-de-uso, SÍ
    /// exige que ninguna fila lo referencie (ver el doc-comment de la clase y el de
    /// <see cref="GuardaDeReferencias"/> — mismo shape sin reintento + lock antes de la carga que
    /// <c>ServicioDeCatalogo{T,TListado,TAlta}.EliminarAsync</c>).</summary>
    public async Task EliminarAsync(int id, CancellationToken ct = default)
    {
        var estrategia = FabricaDeEstrategiaSinReintento.CrearEstrategiaSinReintento(db);

        await estrategia.ExecuteAsync(async () =>
        {
            await using var transaccion = await db.Database.BeginTransactionAsync(ct);

            await guarda.BloquearFilaAsync<Proveedor>(id, ct);

            var proveedor = await BuscarAsync(id, ct);

            await guarda.ExigirSinReferenciasAsync(
                proveedor, "proveedor_en_uso", "el proveedor", etiquetasPropias: null, ct);

            var ahora = reloj.Ahora;
            proveedor.DeletedAt = ahora;
            proveedor.UpdatedAt = ahora;

            await db.SaveChangesAsync(ct);
            await transaccion.CommitAsync(ct);
        });
    }

    private async Task<Proveedor> BuscarAsync(int id, CancellationToken ct) =>
        await db.Proveedores.FirstOrDefaultAsync(p => p.Id == id, ct)
            // El filtro de EF (+ RLS por debajo) ya deja invisible la fila de otro tenant —
            // esto solo cubre "no existe en absoluto" (ADR-8: mismo 404 en los dos casos).
            ?? throw ErrorDominio.NoEncontrado($"No existe el proveedor {id}.");

    private static void ExigirIdRequerido(int valor, string campo)
    {
        if (valor <= 0)
        {
            throw new ErrorDominio($"{campo}_requerido", $"El campo {campo} es obligatorio.", 400);
        }
    }

    /// <summary>Mismo criterio que <c>ServicioDeClientes.ExigirLimiteCreditoValido</c>
    /// (judgment-day ronda 1 de Slice 2) aplicado proactivamente acá: sin CHECK de esquema
    /// (fuera del gate NO-schema-changes de esta slice), solo validación de servicio.
    /// Judgment-day ronda 1 de Slice 3: también rechaza valores que desbordan la columna
    /// <c>numeric(5,2)</c> (mayores o iguales a 1000) — sin este chequeo, Postgres respondería
    /// con <c>22003</c> y, sin el backstop del item 2, terminaba en un 500.</summary>
    private static void ExigirMargenValido(decimal? margen)
    {
        if (margen is not { } valor)
        {
            return;
        }

        if (valor < 0 || valor >= 1000)
        {
            throw new ErrorDominio("margen_invalido", "El margen debe estar entre 0 y 999.99.", 400);
        }
    }

    /// <summary>db-error-backstops: pre-chequeo de existencia antes del INSERT — el backstop
    /// real sigue siendo la FK (23503 -> 400 referencia_invalida, genérico desde la Slice 1).
    /// condiciones_fiscales es [global] (no EntidadTenant): sin alcance de tenant que
    /// filtrar.</summary>
    private async Task ExigirCondicionFiscalValidaAsync(int id, CancellationToken ct)
    {
        if (!await db.CondicionesFiscales.AnyAsync(c => c.Id == id, ct))
        {
            throw new ErrorDominio("referencia_invalida", $"No existe la condición fiscal {id}.", 400);
        }
    }

    /// <summary>Mismo criterio que <see cref="ExigirCondicionFiscalValidaAsync"/>, para
    /// fk_proveedores_empresa (compuesta) — pre-chequeo tenant-scoped antes del
    /// INSERT/UPDATE, sin reemplazar el backstop de la FK. IdEmpresa es nullable (NULL =>
    /// compartido por todas las empresas del tenant, ADR-10): sin chequeo cuando se
    /// omite.</summary>
    private async Task ExigirEmpresaValidaAsync(int? id, CancellationToken ct)
    {
        if (id is null)
        {
            return;
        }

        if (!await db.Empresas.AnyAsync(e => e.Id == id, ct))
        {
            throw new ErrorDominio("referencia_invalida", $"No existe la empresa {id}.", 400);
        }
    }

    /// <summary>Pre-chequeo tenant-scoped (spec: cuit Uniqueness Is Scoped Per Tenant) — el
    /// filtro de EF ya limita <c>db.Proveedores</c> al tenant actual, así que no hace falta el
    /// contexto plateado-keyed que exige el skill db-error-backstops para unicidades GLOBALES
    /// (p.ej. ux_usuarios_mail). Sin chequeo cuando <paramref name="cuit"/> es <c>null</c>: el
    /// índice parcial nunca compara NULLs entre sí (spec: NULL cuit never collides).</summary>
    private async Task ExigirCuitDisponibleAsync(string? cuit, int? excluirId, CancellationToken ct)
    {
        if (cuit is null)
        {
            return;
        }

        var tomado = await db.Proveedores.AnyAsync(p => p.Cuit == cuit && p.Id != excluirId, ct);

        if (tomado)
        {
            throw ErrorDominio.Conflicto("cuit_duplicado", $"Ya existe un proveedor con el CUIT {cuit} en este tenant.");
        }
    }

    /// <summary>El dígito verificador se exige al crear y al cambiar el CUIT; si en la edición el CUIT
    /// normalizado es el mismo que ya estaba guardado no se revalida, para que un proveedor heredado
    /// con un CUIT inválido siga siendo editable en los demás campos.</summary>
    private static string? NormalizarCuit(string? valor, string? cuitGuardado = null)
    {
        var limpio = valor?.Trim();

        if (string.IsNullOrEmpty(limpio))
        {
            return null;
        }

        if (limpio.Length > 13)
        {
            throw new ErrorDominio("cuit_muy_largo", "El campo cuit no puede superar los 13 caracteres.", 400);
        }

        if (limpio != cuitGuardado && !ValidadorDeCuit.EsValido(limpio))
        {
            throw new ErrorDominio("cuit_invalido", "El CUIT no es válido: el dígito verificador no coincide.", 400);
        }

        return limpio;
    }

    private static string? NormalizarOpcional(string? valor, string campo, int? largoMaximo)
    {
        var limpio = valor?.Trim();

        if (string.IsNullOrEmpty(limpio))
        {
            return null;
        }

        if (largoMaximo is { } maximo && limpio.Length > maximo)
        {
            throw new ErrorDominio(
                $"{campo}_muy_largo", $"El campo {campo} no puede superar los {maximo} caracteres.", 400);
        }

        return limpio;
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

    private static ProveedorListado Proyectar(Proveedor p) => new(
        p.Id, p.RazonSocial, p.NombreFantasia, p.Cuit, p.IdCondicionFiscal, p.Domicilio, p.Telefono,
        p.Email, p.Vendedor, p.CelularVendedor, p.Supervisor, p.CelularSupervisor, p.Margen,
        p.Observaciones, p.Activo, p.IdEmpresa, p.PercibeIibb, p.PercibeIva, p.PreciosIncluyenIva, p.Saldo);
}
