using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.Extensions.Options;
using Ways.Api.ConectorMcp;
using Ways.Api.Dominios;
using Ways.Api.Endpoints;
using Ways.Api.MercadoPago;
using Ways.Api.OpenApi;
using Ways.Api.Seguridad;
using Ways.Api.Spa;
using Ways.Application;
using Ways.Application.Abstracciones;
using Ways.Application.Dominios;
using Ways.Infrastructure;
using Ways.Infrastructure.Persistencia;

// El content root se fija al directorio del ensamblado en vez de heredarlo del working
// directory. Algunos paneles arrancan el contenedor con otro cwd, y ahí wwwroot deja de
// resolverse y el front no se sirve.
var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = AppContext.BaseDirectory
});

// --- Capas ---
builder.Services.AgregarApplication();
builder.Services.AgregarInfrastructure(builder.Configuration);

// --- Contexto del usuario autenticado ---
builder.Services.AddHttpContextAccessor();
builder.Services.AddScoped<IContextoDeUsuario, ContextoDeUsuarioHttp>();

// --- Dominio por el que llegó la request ---
// El middleware ResolucionDeDominioMiddleware completa DominioActual antes de la autenticación; el
// login, las páginas públicas y la guarda de sesión por host leen IDominioActual.
builder.Services.Configure<OpcionesDePlataforma>(
    builder.Configuration.GetSection(OpcionesDePlataforma.Seccion));
builder.Services.AddScoped<DominioActual>();
builder.Services.AddScoped<IDominioActual>(sp => sp.GetRequiredService<DominioActual>());

// --- Detrás de un proxy inverso (EasyPanel, Traefik, nginx) ---
// El proxy termina el TLS y habla HTTP con el contenedor. Sin esto la app cree que
// la conexión es insegura y nunca marca la cookie de sesión como Secure.
// Se vacían las redes y proxies conocidos porque en Docker la IP del proxy es dinámica;
// es seguro mientras el contenedor solo sea alcanzable a través del proxy.
builder.Services.Configure<ForwardedHeadersOptions>(opciones =>
{
    opciones.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    opciones.KnownIPNetworks.Clear();
    opciones.KnownProxies.Clear();
});

// --- Autenticación por cookie + bearer ---
// stage-desktop-pos, slice bearer: agrega un segundo transporte para la MISMA sesión de cajero
// —un token bearer opaco, ver FormateadorDeTicketBearer— sin tocar el contrato de la cookie. El
// shell de escritorio (Tauri, slice 3) va a correr en http://tauri.localhost, cross-site
// respecto de la API; SameSite=Lax nunca manda la cookie ahí, así que necesita este segundo
// camino. AddPolicyScheme elige por request, sin que ninguna policy nombrada (Politicas.cs) ni
// el fallback tengan que enumerar los dos esquemas a mano.
//
// judgment-day ronda 1 (hallazgo WARNING, ambos jueces): el selector NO puede despachar a bearer
// por la mera PRESENCIA del header `Authorization` — `Authorization: Basic ...`,
// `Authorization: Dispositivo <secreto>` (el que usa `POST /auth/login-dispositivo`) o
// cualquier header espurio empujaban una request con una cookie `ways.sesion` perfectamente
// válida a autenticar por bearer, que devuelve `NoResult()` para cualquier prefijo que no sea
// `Bearer `, y esa `NoResult` nunca cae de vuelta a la cookie — 401 sin motivo. Solo el prefijo
// `Bearer ` (RFC 7235, sin distinguir mayúsculas/minúsculas) decide bearer; cualquier otro valor,
// incluido `Dispositivo ...`, sigue yendo por cookie exactamente como antes de este slice. Un
// `Bearer <token>` inválido SIGUE sin caer a la cookie — eso lo garantiza
// `ManejadorBearerDeSesion` fallando en vez de devolver `NoResult` (ver ese archivo).
builder.Services
    .AddAuthentication(opciones =>
    {
        opciones.DefaultScheme = EsquemasWays.Selector;
        opciones.DefaultAuthenticateScheme = EsquemasWays.Selector;
    })
    .AddPolicyScheme(EsquemasWays.Selector, "Cookie o bearer", opciones =>
    {
        opciones.ForwardDefaultSelector = contexto =>
            contexto.Request.Headers["Authorization"].ToString()
                .StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)
                ? EsquemasWays.Bearer
                : CookieAuthenticationDefaults.AuthenticationScheme;
    })
    .AddScheme<AuthenticationSchemeOptions, ManejadorBearerDeSesion>(EsquemasWays.Bearer, _ => { })
    // La sesión vive mientras haya actividad: expiración deslizante de 1 hora.
    // Cada request dentro de la ventana renueva la cookie; una hora de inactividad la vence.
    .AddCookie(CookieAuthenticationDefaults.AuthenticationScheme, opciones =>
    {
        opciones.Cookie.Name = "ways.sesion";
        opciones.Cookie.HttpOnly = true;
        opciones.Cookie.SameSite = SameSiteMode.Lax;
        // SameAsRequest para que también funcione detrás de un proxy que no termina TLS.
        opciones.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
        opciones.Cookie.IsEssential = true;

        opciones.ExpireTimeSpan = TimeSpan.FromHours(1);
        opciones.SlidingExpiration = true;

        // Es una API: nunca redirige a una página de login, devuelve el código y listo.
        opciones.Events.OnRedirectToLogin = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return Task.CompletedTask;
        };
        opciones.Events.OnRedirectToAccessDenied = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return Task.CompletedTask;
        };

        // Una cuenta bloqueada, inactiva o dada de baja pierde la sesión en la request
        // siguiente, sin esperar a que venza la cookie. Slice bearer: el chequeo de vigencia en
        // sí vive en ValidadorDeSesion.EsVigenteAsync — el ÚNICO lugar que lo implementa, para
        // que el esquema bearer (ManejadorBearerDeSesion) no pueda tener una copia que
        // diverja. Acá solo queda la parte propia de la cookie: RejectPrincipal + SignOutAsync.
        //
        // judgment-day ronda 1 (hallazgo WARNING, juez A): antes de este slice, la rama de claim
        // `ClaimTypes.NameIdentifier` ausente/inválido hacía únicamente `RejectPrincipal(); return;`
        // SIN `SignOutAsync` — una asimetría heredada de cuando esa validación vivía inline y
        // distinguía "el claim ni siquiera parsea" de "el claim parsea pero la cuenta ya no es
        // válida". Ahora que ValidadorDeSesion.EsVigenteAsync unificó los dos motivos detrás de un
        // solo booleano, esta rama pasa por el mismo RejectPrincipal + SignOutAsync que el resto —
        // decisión DELIBERADA, no un efecto colateral de la unificación: un principal sin claim de
        // usuario nunca debería seguir viajando en la cookie del cliente, y SignOutAsync es
        // idempotente (falla cerrado igual si ya no hay nada que borrar), así que el caso borde
        // no tiene ningún costo — uniformar es más simple de razonar y no reintroduce la sesión
        // colgada que la asimetría original evitaba por accidente, no a propósito.
        //
        // Mutation-proof: mutado a mano ValidadorDeSesion.EsVigenteAsync para que el chequeo de
        // dispositivo devuelva siempre `true` (nunca rechaza) y corridos
        // DispositivosTests.RevocarElDispositivoCortaUnaSesionDeCajeroYaAbierta y
        // .DarDeBajaElPuntoDeVentaCortaUnaSesionDeCajeroYaAbierta — los dos pasaron de VERDE
        // a ROJO (`Expected: Unauthorized, Actual: OK`); revertido, los dos vuelven a VERDE.
        opciones.Events.OnValidatePrincipal = async ctx =>
        {
            var db = ctx.HttpContext.RequestServices.GetRequiredService<WaysDbContext>();

            if (ctx.Principal is null || !await ValidadorDeSesion.EsVigenteAsync(ctx.Principal, ctx.HttpContext, db))
            {
                ctx.RejectPrincipal();
                await ctx.HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            }
        };
    });

builder.Services.AddSingleton<FormateadorDeTicketBearer>();

// stage-desktop-pos, slice 3: el shell de escritorio (Tauri) pasa a servir el POS desde una
// página LOCAL (`http://tauri.localhost` en Windows — confirmado contra la config de Tauri y su
// documentación, ver `Ways.Desktop/src-tauri/src/config.rs`), que llama a esta API por red. Sin
// esta política, ese `fetch` cross-site lo bloquea el navegador embebido antes de que la
// respuesta llegue a JavaScript. Política DELIBERADAMENTE angosta: un solo origen exacto (nunca
// `AllowAnyOrigin`/wildcard) y SIN `AllowCredentials` — la sesión bajo Tauri viaja por
// `Authorization: Bearer <token>` (`ManejadorBearerDeSesion`), nunca por cookie, precisamente
// para no depender de credenciales cross-site. Habilitar `AllowCredentials` acá no habilitaría
// nada que el bearer no cubra ya, y sí ensancharía la superficie (un fetch con
// `credentials: 'include'` desde ese origen podría, en teoría, viajar con cookies de la API si
// alguna vez existieran). El navegador normal (same-origin, servido por esta misma API desde
// `wwwroot`) nunca activa CORS: esta política no lo afecta.
const string PoliticaCorsPosLocal = "pos-local";
builder.Services.AddCors(opciones =>
{
    opciones.AddPolicy(PoliticaCorsPosLocal, politica =>
        politica
            .WithOrigins("http://tauri.localhost")
            .WithMethods("GET", "POST", "PUT", "DELETE")
            // If-None-Match: el refresco condicional de la instantánea del POS (304 sin cuerpo).
            .WithHeaders("Content-Type", "Authorization", "Accept", "If-None-Match")
            // Content-Disposition no esta en la lista CORS-safelisted de headers de respuesta:
            // sin exponerlo, el JS del shell de escritorio (`cliente.ts`, `nombreDeArchivo`) no
            // puede leerlo y toda descarga (por ejemplo la Caja Z XLSX) cae al nombre generico.
            // ETag, por lo mismo: sin leerlo el POS no puede pedir el refresco condicional.
            .WithExposedHeaders("Content-Disposition", "ETag"));
});

// Compresión solo para la instantánea del POS (ver el UseWhen más abajo): es la única respuesta
// grande que se pide periódicamente. No refleja nada del request ni lleva secretos, así que
// comprimirla bajo HTTPS no abre la clase de ataque BREACH.
builder.Services.AddResponseCompression(opciones =>
{
    opciones.EnableForHttps = true;
    opciones.Providers.Add<BrotliCompressionProvider>();
    opciones.Providers.Add<GzipCompressionProvider>();
});

// No hay zonas públicas: todo pide sesión salvo lo marcado con AllowAnonymous.
builder.Services
    .AddAuthorizationBuilder()
    .SetFallbackPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build())
    .AgregarPoliticasWays();

// Los enums viajan por JSON como texto ("Activo"), no como el ordinal.
// Un número obliga al front a conocer el orden de declaración del enum de C#,
// que es exactamente el problema de los `tipo` numéricos del sistema viejo.
builder.Services.ConfigureHttpJsonOptions(opciones =>
{
    opciones.SerializerOptions.Converters.Add(new JsonStringEnumConverter());
});

// En Development el framework ya tira BadHttpRequestException cuando el binding de un endpoint
// rechaza la solicitud (JSON que no deserializa, enum desconocido, query que no parsea); en los demás
// entornos responde con el estado y el cuerpo vacío. Tirarla siempre deja que ManejadorDeErrores la
// traduzca a un ProblemDetails con código en todos los entornos por igual.
builder.Services.Configure<RouteHandlerOptions>(opciones => opciones.ThrowOnBadRequest = true);

builder.Services.AddProblemDetails();
builder.Services.AddExceptionHandler<ManejadorDeErrores>();
builder.Services.AddOpenApi(opciones => opciones.DocumentarCamposOpcionales());

// Conector MCP (experimental, ver ConectorMcp/): con Mcp:Habilitado apagado no registra, mapea ni
// loguea nada; con una configuración inválida queda deshabilitado sin impedir el arranque.
var conectorMcp = builder.AgregarConectorMcp();

// Renovación automática de los tokens de Mercado Pago (se apaga sola sin credenciales).
builder.Services.AddHostedService<RenovacionDeConexionesMercadoPago>();

// Con la política de ruteo por Content-Type, un endpoint con cuerpo JSON queda descartado ante un
// Content-Type que no es JSON o ante ninguno, y la ruta de respaldo, que acepta cualquier tipo, responde 404.
// Sin ella el endpoint se selecciona igual y es el binding el que rechaza la solicitud (415 si el cuerpo no
// es JSON), que ManejadorDeErrores traduce a solicitud_invalida. A cambio, dos endpoints no pueden compartir
// ruta y método distinguiéndose solo por el Content-Type. Va después de todo registro de servicios porque un
// AddRouting posterior la volvería a agregar, y Single hace fallar el arranque si el framework renombra el tipo.
var politicaPorContentType = builder.Services.Single(servicio =>
    servicio.ServiceType == typeof(MatcherPolicy)
    && servicio.ImplementationType?.FullName == "Microsoft.AspNetCore.Routing.Matching.AcceptsMatcherPolicy");
builder.Services.Remove(politicaPorContentType);

var app = builder.Build();

// Tiene que ir primero: todo lo que sigue depende de saber el esquema real.
app.UseForwardedHeaders();

// El host se resuelve acá y no más abajo: el conector MCP reescribe Request.Host en sus rutas (a la URL
// pública), y el dominio es el que llegó, no el reescrito. Va antes del manejador de errores, así que
// responde por su cuenta los casos que tiene (host desconocido, fallo de la base). Y antes de los
// archivos estáticos y de la autenticación: un host que no es de la plataforma ni un dominio verificado
// no llega a servir el front ni la API.
app.UsarResolucionDeDominio();

// Antes de UseExceptionHandler: la línea de diagnóstico del conector registra el estado que deja el
// manejador de errores, no el 200 que tiene la respuesta mientras la excepción sube.
app.UsarConectorMcp(conectorMcp);

app.UseExceptionHandler();

// --- Migraciones y semilla ---
await using (var alcance = app.Services.CreateAsyncScope())
{
    var inicializador = alcance.ServiceProvider.GetRequiredService<InicializadorDeBaseDeDatos>();
    var semilla = alcance.ServiceProvider.GetRequiredService<IOptions<SemillaRoot>>().Value;

    await inicializador.EjecutarAsync(semilla);
}

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi().AllowAnonymous();
}

// Antes de los archivos estáticos: la raíz de la plataforma no sirve la landing, va a /admin.
app.UsarRedireccionesDeLaSpa();

app.UseDefaultFiles();
app.UseStaticFiles();

// Tiene que ir ANTES de UseAuthentication/UseAuthorization: un 401/403 de un endpoint protegido
// corta la ejecución del pipeline (nunca llega a UseCors si este middleware fuera posterior), y
// esa respuesta de error TAMBIÉN necesita el header Access-Control-Allow-Origin — sin él, el
// navegador la ve como un error de red opaco en vez de una respuesta 401 legible por JavaScript
// (`cliente.ts` sí la lee: parsea el cuerpo, dispara `alPerderLaSesion`).
app.UseCors(PoliticaCorsPosLocal);

app.UseWhen(
    ctx => ctx.Request.Path.Equals("/api/pos/instantanea", StringComparison.OrdinalIgnoreCase),
    rama => rama.UseResponseCompression());

app.UseAuthentication();
app.UseAuthorization();

app.MapearSalud();
app.MapearAuth();
app.MapearUsuarios();
app.MapearCatalogos();
app.MapearParametros();
app.MapearAprovisionamiento();
// Dominios propios de cada tenant (solo plataforma) y la descripción pública del sitio.
app.MapearDominios();
app.MapearPublico();
app.MapearOrganizacion();
// Vitrina de cada empresa (landing del comercio): administración bajo GestionDeOrganizacion.
app.MapearVitrinas();
// stage-desktop-pos: vinculación de dispositivos de escritorio + su login por usuario.
app.MapearDispositivos();
app.MapearClientes();
app.MapearProveedores();
app.MapearPersonal();
app.MapearCuentasTesoreria();
app.MapearTesoreria();
app.MapearMercadoPago();
app.MapearCuentaDePersonal();
app.MapearCargaSemanalDeHoras();
app.MapearArticulos();
app.MapearArticulosBase();
app.MapearComposicion();
// Familias de artículos (doc 10 §3): gestión, solo admin.
app.MapearFamilias();
app.MapearOfertas();
app.MapearCombos();
app.MapearEtiquetas();
app.MapearVentas();
// stage-pos-venta-offline-backend (Parte A): instantánea de venta offline, device-only.
app.MapearPos();
app.MapearFaltantes();
app.MapearPropuestasAsistente();
app.MapearPedidosDelDiaDePos();
app.MapearStock();
app.MapearCaja();
app.MapearPagos();
app.MapearAplicacionesDeNotasDeCredito();
app.MapearCuentaCorriente();
// E7-S3: aplicar y liberar cobros de recibos a ventas en cuenta corriente.
app.MapearCobros();
app.MapearCompras();
// stage-16-ordenes-de-compra, Slice 2: borrador CRUD + enviar (numeración propia, serie 'OC').
app.MapearOrdenesDeCompra();
// stage-15-cc-proveedores-ledger, Slice 4: estado de cuenta paginado del proveedor.
app.MapearCuentaCorrienteDeProveedor();
// stage-17-presupuestos-y-remitos, Slice 2: ABM + numeración de presupuestos (serie 'PRES').
// OperacionDePos únicamente, nada apilado (proposal decisión 10) — la conversión llega en Slice 3.
app.MapearPresupuestos();
// stage-17-presupuestos-y-remitos, Slice 5: ABM + emitir/anular de remitos (serie 'REM'), el
// cuarto write site de stock. OperacionDePos únicamente — la consolidación llega en Slice 6.
app.MapearRemitos();
app.MapearReportes();
app.MapearAuditoria();
// stage-19a-slice4: ABM de certificados fiscales + condición fiscal de empresa / número fiscal de
// PV, bajo Politicas.AdministracionFiscal. La emisión fiscal en sí llega en Slice 5.
app.MapearFiscal();

await app.MapearConectorMcpAsync(conectorMcp);

// Cualquier ruta que no sea /api la resuelve el router de React, con la entrada de su prefijo
// (/admin, /online o la landing). Una /api/... inexistente tiene que dar 404, no devolver un HTML.
app.MapearFallbackDeLaSpa();

app.Run();

/// <summary>Hace público el <c>Program</c> implícito de top-level statements para que
/// <c>WebApplicationFactory&lt;Program&gt;</c> lo vea desde <c>Ways.IntegrationTests</c>.</summary>
public partial class Program;
