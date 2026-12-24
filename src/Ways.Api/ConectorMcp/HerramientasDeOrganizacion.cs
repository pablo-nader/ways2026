using System.ComponentModel;
using Microsoft.AspNetCore.Authorization;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;
using Ways.Api.Seguridad;
using Ways.Application.Organizacion;
using Ways.Application.Parametros;
using Ways.Application.Usuarios;
using Ways.Application.Vitrinas;
using Ways.Domain.Catalogos;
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

    /// <summary>Los parámetros que dejan ver márgenes o comisiones.</summary>
    private static readonly string[] ParametrosDeCostos =
        [ParametroConocido.MargenMinimoCostoPorcentaje.Clave, ParametroConocido.ComisionPorcentaje.Clave];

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
        "idEmpresa), usuarios, roles y el detalle de un punto de venta por id. Los parámetros de margen mínimo y de comisión " +
        "solo los ven Supervisor y Admin. Cada sección rechaza los argumentos que no usa. Muestra hasta 100 filas, o páginas " +
        "de 30 usuarios, y avisa si recorta.")]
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
        [Description("Usuarios: número de página, desde 1 y hasta 10000.")] int? pagina = null,
        CancellationToken ct = default) =>
        ResultadoDeHerramienta.EjecutarAsync(async () =>
        {
            var pedida = Elegir(seccion, "seccion", Secciones.Select(s => s.Seccion).ToList());
            var politica = pedida == PuntosDeVenta && id is not null
                ? Politicas.GestionDeOrganizacion
                : Secciones.Single(s => s.Seccion == pedida).Politica;
            await PermisoDelConector.ExigirAsync(autorizacion, http, politica, SinPermiso(pedida));

            var porParametros = pedida == Parametros;
            var resolviendo = porParametros && clave is not null;
            var porUsuarios = pedida == Usuarios && id is null;
            Rechazar(
                $"seccion={pedida}",
                ("id", pedida is PuntosDeVenta or Empresas or Usuarios ? null : id),
                ("idEmpresa", porParametros || pedida is Sucursales or Vitrina ? null : idEmpresa),
                ("clave", porParametros ? null : clave),
                ("idPuntoVenta", resolviendo ? null : idPuntoVenta),
                ("idSucursal", resolviendo ? null : idSucursal),
                ("busqueda", porUsuarios ? null : busqueda),
                ("pagina", porUsuarios ? null : pagina));

            var verCostos = porParametros && await PermisoDelConector.CumpleAsync(autorizacion, http, Politicas.LecturaDeCostos);
            if (!verCostos && clave is not null && ParametrosDeCostos.Contains(clave, StringComparer.OrdinalIgnoreCase))
            {
                throw new ErrorDeHerramienta(SinPermiso($"el parámetro {clave}"));
            }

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
                        var configurados = await parametros.ListarAsync(empresaDeParametros, ct);
                        var visibles = configurados
                            .Where(p => verCostos || !ParametrosDeCostos.Contains(p.Clave, StringComparer.OrdinalIgnoreCase))
                            .ToList();
                        Tabla(
                            lineas, "Parámetros configurados de la empresa", ["clave", "valor", "alcance"],
                            visibles.Select(p => new[]
                            {
                                p.Clave, p.Valor,
                                p.IdPuntoVenta is { } caja ? $"punto de venta id {caja}"
                                    : p.IdSucursal is { } sucursal ? $"sucursal id {sucursal}"
                                    : "empresa"
                            }).ToList(),
                            TopeDeFilas);
                        if (visibles.Count < configurados.Count)
                        {
                            lineas.Add("Tu rol no ve algunos parámetros configurados: no se muestran.");
                        }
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
                    string[] encabezado = ["id", "usuario", "mail", "rol", "estado"];
                    static string[] Fila(UsuarioListado u) => [$"{u.Id}", u.Usuario, u.Mail, u.Rol, $"{u.Estado}"];
                    if (id is { } unUsuario)
                    {
                        Tabla(lineas, "Usuarios", encabezado, [Fila(await usuarios.ObtenerAsync(unUsuario, ct))], TopeDeUsuarios);
                    }
                    else
                    {
                        var lista = await usuarios.ListarAsync(busqueda, false, Pagina(pagina), TopeDeUsuarios, ct: ct);
                        lineas.Add($"Usuarios: {lista.Total} en total, página {lista.Pagina}.");
                        TablaPaginada(
                            lineas, "Usuarios", encabezado, lista.Items.Select(Fila).ToList(), TopeDeUsuarios, lista.Total,
                            lista.Pagina);
                    }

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
