using System.ComponentModel;
using Microsoft.AspNetCore.Authorization;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Ways.Api.Seguridad;
using Ways.Application.Organizacion;
using Ways.Application.Parametros;
using Ways.Application.Usuarios;
using Ways.Application.Vitrinas;
using Ways.Domain.Common;
using static Ways.Api.ConectorMcp.TextosDeConsulta;

namespace Ways.Api.ConectorMcp;

/// <summary>Lecturas de la organización del tenant del conector MCP, cada sección con la política de su endpoint.</summary>
[McpServerToolType]
public sealed class HerramientasDeOrganizacion
{
    public const int TopeDeFilas = 100;
    public const int TopeDeUsuarios = 30;

    private const string PuntosDeVenta = "puntos_de_venta";
    private const string Sucursales = "sucursales";
    private const string Parametros = "parametros";
    private const string Empresas = "empresas";
    private const string Vitrina = "vitrina";
    private const string Usuarios = "usuarios";
    private const string Roles = "roles";

    private static readonly (string Seccion, string Politica)[] Secciones =
    [
        (PuntosDeVenta, Politicas.LecturaDePuntosVenta),
        (Sucursales, Politicas.LecturaDePuntosVenta),
        (Parametros, Politicas.OperacionDePos),
        (Empresas, Politicas.GestionDeOrganizacion),
        (Vitrina, Politicas.GestionDeOrganizacion),
        (Usuarios, Politicas.GestionDeUsuarios),
        (Roles, Politicas.GestionDeUsuarios)
    ];

    [McpServerTool(
        Name = "organizacion", Title = "Organización",
        ReadOnly = true, Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description(
        "La organización del negocio, según seccion. Para todos los roles: puntos_de_venta, sucursales y parametros (de una " +
        "empresa, con idEmpresa; con clave, el valor que rige). Solo para administradores: empresas, vitrina (con " +
        "idEmpresa), usuarios, roles y el detalle de un punto de venta por id. Muestra hasta 100 filas, o páginas de 30 " +
        "usuarios, y avisa si recorta.")]
    public static Task<CallToolResult> OrganizacionAsync(
        IAuthorizationService autorizacion,
        IHttpContextAccessor http,
        ServicioDeOrganizacion organizacion,
        ServicioDeParametros parametros,
        ServicioDeVitrinas vitrinas,
        ServicioDeUsuarios usuarios,
        ILogger<HerramientasDeOrganizacion> log,
        [Description("puntos_de_venta, sucursales, parametros, empresas, vitrina, usuarios o roles.")] string seccion,
        [Description("Id de un solo punto de venta, empresa o usuario.")] int? id = null,
        [Description("Empresa: obligatorio para parametros y vitrina; filtra sucursales.")] int? idEmpresa = null,
        [Description("Parámetros: clave a resolver.")] string? clave = null,
        [Description("Parámetros con clave: punto de venta del que se quiere el valor.")] int? idPuntoVenta = null,
        [Description("Parámetros con clave: sucursal de la que se quiere el valor.")] int? idSucursal = null,
        [Description("Usuarios: texto de búsqueda.")] string? busqueda = null,
        [Description("Usuarios: número de página, desde 1.")] int pagina = 1,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            var pedida = Elegir(seccion, "seccion", Secciones.Select(s => s.Seccion).ToList());
            var politica = pedida == PuntosDeVenta && id is not null
                ? Politicas.GestionDeOrganizacion
                : Secciones.Single(s => s.Seccion == pedida).Politica;
            await PermisoDelConector.ExigirAsync(autorizacion, http, politica, SinPermiso(pedida));

            var lineas = new List<string>();
            switch (pedida)
            {
                case PuntosDeVenta:
                    IReadOnlyList<PuntoVentaListado> puntos = id is { } unPunto
                        ? [await organizacion.ObtenerPuntoVentaAsync(unPunto, ct)]
                        : await organizacion.ListarPuntosVentaAsync(ct);
                    Tabla(
                        lineas, "Puntos de venta",
                        ["id", "nombre", "modo", "empresa", "sucursal", "domicilio", "horario", "whatsapp"],
                        puntos.Select(p => new[]
                        {
                            $"{p.Id}", p.Nombre, $"{p.Modo}", $"{p.RazonSocialEmpresa ?? "(sin empresa)"} (id {p.IdEmpresa})",
                            $"{p.NombreSucursal ?? "(sin sucursal)"} (id {p.IdSucursal})", Texto(p.Domicilio), Texto(p.Horario),
                            Texto(p.Whatsapp)
                        }).ToList(),
                        TopeDeFilas);
                    break;

                case Sucursales:
                    Tabla(
                        lineas, "Sucursales", ["id", "nombre", "empresa", "puntos de venta", "dirección"],
                        (await organizacion.ListarSucursalesAsync(idEmpresa, ct)).Select(s => new[]
                        {
                            $"{s.Id}", s.Nombre, $"{s.RazonSocialEmpresa ?? "(sin empresa)"} (id {s.IdEmpresa})",
                            $"{s.CantidadPuntosVenta}",
                            Texto(string.Join(" ", new[] { s.Calle, s.Altura, s.Ciudad, s.Provincia }.Where(x => !string.IsNullOrWhiteSpace(x))))
                        }).ToList(),
                        TopeDeFilas);
                    break;

                case Parametros:
                    var empresaDeParametros = idEmpresa ?? throw new ErrorDeHerramienta("parametros exige idEmpresa.");
                    if (clave is not null)
                    {
                        var resuelto = await parametros.ResolverEnAlcanceAsync(clave, empresaDeParametros, idPuntoVenta, idSucursal, ct);
                        lineas.Add($"{resuelto.Clave} = {resuelto.Valor}");
                    }
                    else
                    {
                        Tabla(
                            lineas, "Parámetros configurados de la empresa", ["clave", "valor", "alcance"],
                            (await parametros.ListarAsync(empresaDeParametros, ct)).Select(p => new[]
                            {
                                p.Clave, p.Valor,
                                p.IdPuntoVenta is { } caja ? $"punto de venta id {caja}"
                                    : p.IdSucursal is { } sucursal ? $"sucursal id {sucursal}"
                                    : "empresa"
                            }).ToList(),
                            TopeDeFilas);
                    }

                    break;

                case Empresas:
                    IReadOnlyList<EmpresaListado> empresas = id is { } unaEmpresa
                        ? [await organizacion.ObtenerEmpresaAsync(unaEmpresa, ct)]
                        : await organizacion.ListarEmpresasAsync(ct);
                    Tabla(
                        lineas, "Empresas",
                        ["id", "razón social", "fantasía", "CUIT", "percepción IIBB %", "percepción IVA %", "ingresos brutos", "inicio de actividades"],
                        empresas.Select(e => new[]
                        {
                            $"{e.Id}", e.RazonSocial, Texto(e.NombreFantasia), Texto(e.Cuit), Cantidad(e.AlicuotaPercepcionIibb),
                            Cantidad(e.AlicuotaPercepcionIva), Texto(e.IngresosBrutos), Fecha(e.InicioActividades)
                        }).ToList(),
                        TopeDeFilas);
                    break;

                case Vitrina:
                    var v = await vitrinas.ObtenerAsync(
                        idEmpresa ?? throw new ErrorDeHerramienta("vitrina exige idEmpresa."), ct);
                    lineas.Add(
                        $"Vitrina de la empresa id {v.IdEmpresa}: configurada: {SiNo(v.Existe)} | publicada: {SiNo(v.Publicada)} | " +
                        $"tema: {v.Tema} | color: {Texto(v.ColorAcento)} | logo: {SiNo(v.TieneLogo)}");
                    lineas.Add($"Lema: {Texto(v.Tagline)}");
                    lineas.Add($"Descripción: {Texto(v.Descripcion)}");
                    break;

                case Usuarios:
                    IReadOnlyList<UsuarioListado> filas;
                    int? total = null;
                    if (id is { } unUsuario)
                    {
                        filas = [await usuarios.ObtenerAsync(unUsuario, ct)];
                    }
                    else
                    {
                        var lista = await usuarios.ListarAsync(busqueda, false, Math.Max(pagina, 1), TopeDeUsuarios, ct: ct);
                        filas = lista.Items;
                        total = lista.Total - (lista.Pagina - 1) * TopeDeUsuarios;
                        lineas.Add($"Usuarios: {lista.Total} en total, página {lista.Pagina}.");
                    }

                    Tabla(
                        lineas, "Usuarios", ["id", "usuario", "mail", "rol", "estado"],
                        filas.Select(u => new[] { $"{u.Id}", u.Usuario, u.Mail, u.Rol, $"{u.Estado}" }).ToList(),
                        TopeDeUsuarios, total);
                    break;

                case Roles:
                    Tabla(
                        lineas, "Roles asignables", ["id", "nombre", "descripción"],
                        (await usuarios.RolesAsignablesAsync(ct))
                            .Select(r => new[] { $"{r.Id}", r.Nombre, Texto(r.Descripcion) }).ToList(),
                        TopeDeFilas);
                    break;
            }

            return string.Join(Environment.NewLine, lineas).Trim();
        }, log);
}
