using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using ModelContextProtocol.AspNetCore;
using ModelContextProtocol.AspNetCore.Authentication;
using ModelContextProtocol.Authentication;
using OpenIddict.Abstractions;
using OpenIddict.Server;
using OpenIddict.Server.AspNetCore;
using OpenIddict.Validation;
using OpenIddict.Validation.AspNetCore;
using Ways.Infrastructure.Persistencia;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace Ways.Api.ConectorMcp;

/// <summary>
/// Conector MCP (experimental): servidor MCP remoto (<c>/mcp</c>) protegido por OAuth, con
/// OpenIddict como servidor de autorización dentro del mismo proceso. <c>Program.cs</c> llama a
/// estos tres métodos siempre; con <c>Mcp:Habilitado</c> apagado ninguno registra, mapea ni loguea
/// nada.
/// </summary>
public static class RegistroDelConectorMcp
{
    private const string CategoriaDeLog = "Ways.Api.ConectorMcp";

    private const string Instrucciones =
        "Servidor MCP de Ways, un sistema de gestión comercial y punto de venta. Es experimental y todas sus " +
        "herramientas son de solo lectura salvo crear_borrador_de_compra, proponer_ajuste_de_stock, " +
        "descartar_propuesta, asociar_codigo_de_barras y asociar_codigo_de_proveedor. Cada herramienta corre con el usuario y el tenant que autorizaron la conexión, " +
        "y el rol de ese usuario decide cuáles puede usar: quien_soy, articulo_info, listar_articulos, detalle_de_articulo, " +
        "catalogos, ofertas_y_combos, stock_de_articulo, buscar_clientes, cliente_info y organizacion, todos los roles, con " +
        "algunas secciones reservadas; ventas_resumen, ventas_agrupadas, ventas_por_articulo, movimientos_de_stock y " +
        "proveedor_info, Supervisor y Admin; familias, contexto_de_compras, buscar_proveedor, buscar_articulos, " +
        "crear_borrador_de_compra, asociar_codigo_de_barras, asociar_codigo_de_proveedor, proponer_ajuste_de_stock, " +
        "mis_propuestas y descartar_propuesta, solo Admin. Con un rol sin permiso, las consultas de ventas responden un " +
        "texto que lo explica, no un error; las demás responden un error sin datos, y ninguna escribe " +
        "nada. quien_soy informa el usuario, el rol y el tenant de la conexión. " +
        "Las consultas de ventas: ventas_resumen responde cuánto se vendió (por ejemplo, '¿cuánto vendimos hoy?'); " +
        "ventas_agrupadas lo abre por punto de venta, sucursal, medio de pago, vendedor, día, área, grupo, categoría o marca " +
        "('¿cuánto vendió cada vendedor esta semana?', '¿qué marca vendió más este mes?'); ventas_por_articulo lista " +
        "los artículos más vendidos, con filtros por texto, área, grupo, categoría, marca y proveedor ('¿cuánto se " +
        "vendió de Coca-Cola el mes pasado?'). El período se indica con un nombre (hoy, ayer, esta_semana, " +
        "semana_pasada, este_mes, mes_pasado), que se resuelve en la zona horaria de cada empresa, o con desde y " +
        "hasta (yyyy-MM-dd, ambos inclusivos, separados como máximo 366 días). articulo_info es la ficha de un " +
        "artículo ('¿qué precio y stock tiene Cola 2L?', '¿a qué precio lo compramos la última vez y a quién?'): " +
        "precios vigentes por lista, stock por sucursal, ventas de los últimos 30 días y últimas compras; las " +
        "ventas, el costo y las compras solo se muestran a Supervisor y Admin. " +
        "Para consultar los datos: listar_articulos busca en el catálogo y detalle_de_articulo abre uno por secciones; " +
        "catalogos, ofertas_y_combos y familias leen las tablas; stock_de_articulo dice cuánto hay y movimientos_de_stock " +
        "por qué cambió; proveedor_info (por id o por nombre) y cliente_info, con sus secciones, la ficha y la cuenta corriente; organizacion, " +
        "empresas, sucursales, puntos de venta, parámetros y usuarios. El costo y el margen no se le muestran al Vendedor. " +
        "Cada listado tiene un tope y avisa cuando recorta. " +
        "Para cargar una factura de proveedor: primero contexto_de_compras (puntos de venta, percepciones por " +
        "defecto de cada empresa, tipos de comprobante de compra, alícuotas de IVA y el rol del usuario), después " +
        "buscar_proveedor (por CUIT o nombre), después buscar_articulos con todas las líneas de la factura en una " +
        "sola llamada y, con los ids resueltos, crear_borrador_de_compra, que la guarda como borrador sin mover " +
        "stock ni cuenta corriente; si el proveedor ya tiene una compra no anulada con ese número, la informa y no " +
        "crea nada. La compra la confirma el usuario en la web, desde el link que devuelve. " +
        "Los códigos de la factura se pueden dejar asociados para la próxima: si buscar_articulos no encontró una " +
        "línea por el código del proveedor y el usuario confirma cuál es el artículo, asociar_codigo_de_proveedor " +
        "guarda ese código para ese proveedor, y la próxima factura con ese código lo encuentra; lo mismo hace " +
        "asociar_codigo_de_barras con los dígitos impresos debajo de las barras. Las dos solo agregan códigos. Si " +
        "el código de barras no es un GTIN estándar, hay que confirmar los dígitos con el usuario antes de repetir " +
        "la llamada con confirmarCodigoNoEstandar. " +
        "Los cambios riesgosos no se ejecutan desde acá: proponer_ajuste_de_stock deja una propuesta pendiente (no mueve " +
        "stock) y devuelve el link para que el usuario la confirme en la web; mis_propuestas dice cuáles siguen pendientes " +
        "y cuáles ya se aplicaron, y descartar_propuesta cierra una propia sin ejecutarla. Ninguna herramienta confirma.";

    private static readonly string[] EsquemasDelConector =
    [
        OpenIddictServerAspNetCoreDefaults.AuthenticationScheme,
        OpenIddictValidationAspNetCoreDefaults.AuthenticationScheme,
        McpAuthenticationDefaults.AuthenticationScheme,
        ConstantesDeMcp.EsquemaDeToken
    ];

    public static EstadoDelConectorMcp AgregarConectorMcp(this WebApplicationBuilder builder)
    {
        // TryParse y no GetValue<bool>: un valor mal escrito no puede impedir el arranque.
        if (!bool.TryParse(builder.Configuration[$"{OpcionesDeMcp.Seccion}:{nameof(OpcionesDeMcp.Habilitado)}"], out var habilitado) ||
            !habilitado)
        {
            return EstadoDelConectorMcp.Apagado();
        }

        var seccion = builder.Configuration.GetSection(OpcionesDeMcp.Seccion);
        OpcionesDeMcp opciones;
        try
        {
            // Nunca devuelve null acá: la sección tiene al menos Habilitado.
            opciones = seccion.Get<OpcionesDeMcp>()!;
        }
        catch (InvalidOperationException error)
        {
            return EstadoDelConectorMcp.Deshabilitado($"la sección Mcp tiene un valor inválido ({error.Message}).");
        }

        var validacion = ValidacionDelConector.Validar(opciones, builder.Environment.IsDevelopment());
        if (validacion.Error is { } motivo)
        {
            return EstadoDelConectorMcp.Deshabilitado(motivo);
        }

        var urlPublica = validacion.UrlPublica;
        var recursos = UrlsDelConector.RecursosRegistrables(builder.Configuration, urlPublica);

        builder.Services.AddScoped<LectorDeNombresDelConector>();
        builder.Services.Configure<OpcionesDeMcp>(seccion);
        builder.Services.AddSingleton(new UrlsDelConector(urlPublica, recursos));

        // OpenIddict registra cada solicitud completa en nivel Information y no oculta el
        // code_verifier. Esta regla se agrega después de las de configuración, así que la categoría
        // queda en Warning aunque Logging:LogLevel:OpenIddict pida otro nivel.
        builder.Logging.AddFilter("OpenIddict", LogLevel.Warning);

        var cadena = CadenaDeConexion.Resolver(builder.Configuration);
        builder.Services.AddDbContext<ContextoOAuthDelConector>(opcionesDeEf =>
            ContextoOAuthDelConector.Configurar(opcionesDeEf, cadena));

        var estado = EstadoDelConectorMcp.Registrado();
        builder.Services.AddHostedService(servicios => new PodaDelAlmacenDelConector(
            servicios.GetRequiredService<IServiceScopeFactory>(),
            estado,
            servicios.GetRequiredService<TimeProvider>(),
            servicios.GetRequiredService<ILogger<PodaDelAlmacenDelConector>>()));

        builder.Services.AddOpenIddict()
            .AddCore(core => core
                .UseEntityFrameworkCore()
                .UseDbContext<ContextoOAuthDelConector>())
            .AddServer(servidor =>
            {
                servidor
                    .SetAuthorizationEndpointUris(ConstantesDeMcp.RutaDeAutorizacion.TrimStart('/'))
                    .SetTokenEndpointUris(ConstantesDeMcp.RutaDeToken.TrimStart('/'));

                servidor.AllowAuthorizationCodeFlow().AllowRefreshTokenFlow();
                servidor.RequireProofKeyForCodeExchange();
                servidor.RegisterScopes(ConstantesDeMcp.AlcanceMcp);
                servidor.RegisterResources([.. recursos]);
                servidor.SetAccessTokenLifetime(TimeSpan.FromMinutes(opciones.MinutosDeAccessToken));

                if (opciones.SegundosDeToleranciaDeReusoDeRefresh is { } segundos)
                {
                    servidor.SetRefreshTokenReuseLeeway(TimeSpan.FromSeconds(segundos));
                }

                // Access tokens, códigos y refresh tokens se protegen con el anillo de claves de Data
                // Protection de la app, que vive en la base: siguen siendo válidos después de un
                // reinicio o un deploy. OpenIddict exige igual credenciales de firma y cifrado; las
                // efímeras no protegen ningún token emitido porque el flujo no emite identity tokens.
                servidor.UseDataProtection();
                servidor.AddEphemeralEncryptionKey().AddEphemeralSigningKey();

                if (urlPublica is not null)
                {
                    servidor.SetIssuer(urlPublica);
                }

                // Solo S256, y "none" en la metadata porque el cliente de Claude es público (sin secreto).
                servidor.Configure(opcionesDelServidor =>
                {
                    opcionesDelServidor.CodeChallengeMethods.Remove(CodeChallengeMethods.Plain);
                    opcionesDelServidor.ClientAuthenticationMethods.Add(ClientAuthenticationMethods.None);
                });

                servidor.AddEventHandler<OpenIddictServerEvents.ExtractAuthorizationRequestContext>(manejador => manejador
                    .UseInlineHandler(EndpointsDeAutorizacion.RechazarFormularioIlegibleAsync)
                    .SetOrder(OpenIddictServerAspNetCoreHandlers.ExtractGetOrPostRequest<
                        OpenIddictServerEvents.ExtractAuthorizationRequestContext>.Descriptor.Order - 1_000));
                servidor.AddEventHandler<OpenIddictServerEvents.ExtractTokenRequestContext>(manejador => manejador
                    .UseInlineHandler(EndpointsDeAutorizacion.RechazarFormularioIlegibleAsync)
                    .SetOrder(OpenIddictServerAspNetCoreHandlers.ExtractPostRequest<
                        OpenIddictServerEvents.ExtractTokenRequestContext>.Descriptor.Order - 1_000));

                var aspNetCore = servidor.UseAspNetCore()
                    .EnableAuthorizationEndpointPassthrough()
                    .EnableTokenEndpointPassthrough();

                if (builder.Environment.IsDevelopment())
                {
                    aspNetCore.DisableTransportSecurityRequirement();
                }
            })
            .AddValidation(validacionDeTokens =>
            {
                validacionDeTokens.UseLocalServer();
                validacionDeTokens.UseDataProtection();

                // Sin estas dos validaciones un access token sigue sirviendo hasta vencer aunque
                // OpenIddict haya revocado su entrada (por ejemplo, toda la cadena al detectar el
                // reuso de un refresh token) o su autorización. EnableTokenEntryValidation tiene que
                // ir después de UseLocalServer, que la fija según UseReferenceAccessTokens.
                validacionDeTokens.EnableTokenEntryValidation();
                validacionDeTokens.EnableAuthorizationEntryValidation();

                validacionDeTokens.UseAspNetCore();
            });

        builder.Services
            .AddAuthentication()
            .AddMcp(mcp =>
            {
                mcp.ForwardAuthenticate = ConstantesDeMcp.EsquemaDeToken;

                // El esquema MCP responde tanto la URL con la ruta del recurso como la raíz de
                // /.well-known/oauth-protected-resource, y las dos devuelven este documento: Claude
                // consulta primero la URL con la ruta y después la raíz.
                mcp.Events.OnResourceMetadataRequest = contexto =>
                {
                    var urls = contexto.HttpContext.RequestServices.GetRequiredService<UrlsDelConector>();
                    contexto.ResourceMetadata = new ProtectedResourceMetadata
                    {
                        Resource = urls.Recurso(contexto.HttpContext),
                        AuthorizationServers = [urls.Emisor(contexto.HttpContext)],
                        ScopesSupported = [ConstantesDeMcp.AlcanceMcp],
                        ResourceName = "Ways"
                    };
                    return Task.CompletedTask;
                };
            })
            .AddScheme<AuthenticationSchemeOptions, ManejadorDeTokenMcp>(ConstantesDeMcp.EsquemaDeToken, _ => { });

        builder.Services.AddAuthorizationBuilder()
            .AddPolicy(ConstantesDeMcp.PoliticaDeAcceso, politica => politica
                .AddAuthenticationSchemes(McpAuthenticationDefaults.AuthenticationScheme)
                .RequireAuthenticatedUser());

        // Solo registra los servicios: ningún endpoint de la app pasa a exigir antiforgery. La
        // página de consentimiento lo valida a mano (EndpointsDeAutorizacion).
        builder.Services.AddAntiforgery(antiforgery =>
        {
            antiforgery.Cookie.Name = "ways.mcp.antiforgery";
            antiforgery.Cookie.Path = ConstantesDeMcp.RutaDeAutorizacion;
            antiforgery.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;

            // La página manda su propio X-Frame-Options (DENY) en lugar del SAMEORIGIN de antiforgery.
            antiforgery.SuppressXFrameOptionsHeader = true;
        });

        builder.Services
            .AddMcpServer(servidorMcp =>
            {
                servidorMcp.ServerInfo = new() { Name = "ways", Title = "Ways", Version = "0.1.0-experimental" };
                servidorMcp.ServerInstructions = Instrucciones;
            })
            .WithHttpTransport(transporte => transporte.SessionMode = HttpServerSessionMode.Stateless)
            .WithToolsFromAssembly(typeof(RegistroDelConectorMcp).Assembly);

        return estado;
    }

    public static WebApplication UsarConectorMcp(this WebApplication app, EstadoDelConectorMcp estado)
    {
        if (estado.Motivo is { } motivo)
        {
            Logueador(app).LogError("El conector MCP quedó deshabilitado: {Motivo}", motivo);
        }

        if (!estado.Activo)
        {
            return app;
        }

        var urlPublica = app.Services.GetRequiredService<UrlsDelConector>().UrlPublica;
        var logueador = app.Services.GetRequiredService<ILoggerFactory>().CreateLogger($"{CategoriaDeLog}.Diagnostico");

        app.Use(async (http, siguiente) =>
        {
            if (!estado.Activo || !DiagnosticoDelConector.EsRutaDelConector(http.Request.Path))
            {
                await siguiente(http);
                return;
            }

            // OpenIddict y el esquema MCP derivan sus URLs (endpoints, metadata, WWW-Authenticate)
            // de la request: con URL pública se fijan esquema y host para que coincidan con ella
            // aunque el proxy reescriba el Host o no mande X-Forwarded-Proto.
            if (urlPublica is not null)
            {
                http.Request.Scheme = urlPublica.Scheme;
                http.Request.Host = UrlsDelConector.HostFijado(urlPublica);
            }

            await DiagnosticoDelConector.RegistrarAsync(http, siguiente, logueador);
        });

        return app;
    }

    public static async Task MapearConectorMcpAsync(this WebApplication app, EstadoDelConectorMcp estado)
    {
        if (!estado.Activo)
        {
            return;
        }

        try
        {
            await InicializarAsync(app);
            MapearEndpoints(app);
        }
        catch (Exception error)
        {
            // Los manejadores de OpenIddict y del esquema MCP atienden todas las requests de la app:
            // se quitan sus esquemas para que el resto siga funcionando como con el flag apagado.
            var esquemas = app.Services.GetRequiredService<IAuthenticationSchemeProvider>();
            foreach (var esquema in EsquemasDelConector)
            {
                esquemas.RemoveScheme(esquema);
            }

            estado.Desactivar(error.Message);
            Logueador(app).LogError(error, "El conector MCP no pudo inicializarse y quedó deshabilitado.");
        }
    }

    private static async Task InicializarAsync(WebApplication app)
    {
        // Valida ahora las opciones de OpenIddict: si fallaran recién en la primera request, la
        // excepción saldría en cada request de la app.
        _ = app.Services.GetRequiredService<IOptionsMonitor<OpenIddictServerOptions>>().CurrentValue;
        _ = app.Services.GetRequiredService<IOptionsMonitor<OpenIddictValidationOptions>>().CurrentValue;

        await using var alcance = app.Services.CreateAsyncScope();
        var servicios = alcance.ServiceProvider;
        var opciones = servicios.GetRequiredService<IOptions<OpcionesDeMcp>>().Value;
        var urls = servicios.GetRequiredService<UrlsDelConector>();
        var aplicaciones = servicios.GetRequiredService<IOpenIddictApplicationManager>();

        await servicios.GetRequiredService<ContextoOAuthDelConector>().Database.MigrateAsync();

        var descriptor = new OpenIddictApplicationDescriptor
        {
            ClientId = opciones.IdDeCliente,
            ClientType = ClientTypes.Public,
            ConsentType = ConsentTypes.Explicit,
            DisplayName = "Claude"
        };

        foreach (var uri in ConstantesDeMcp.UrisDeRedireccionDeClaude)
        {
            descriptor.RedirectUris.Add(new Uri(uri));
        }

        descriptor.Permissions.UnionWith(
        [
            Permissions.Endpoints.Authorization,
            Permissions.Endpoints.Token,
            Permissions.GrantTypes.AuthorizationCode,
            Permissions.GrantTypes.RefreshToken,
            Permissions.ResponseTypes.Code,
            Permissions.Prefixes.Scope + ConstantesDeMcp.AlcanceMcp,
            .. urls.RecursosRegistrados.Select(recurso => Permissions.Prefixes.Resource + recurso)
        ]);

        await SincronizarClienteAsync(aplicaciones, descriptor);

        Logueador(app).LogInformation(
            "Conector MCP (experimental) habilitado: cliente {Cliente}, recursos registrados {Recursos}, " +
            "URL pública {UrlPublica}, mails habilitados {CantidadDeMails}.",
            opciones.IdDeCliente,
            string.Join(", ", urls.RecursosRegistrados),
            urls.UrlPublica?.ToString() ?? "(derivada de cada request)",
            new ListaDeMailsHabilitados(opciones.MailsHabilitados).Cantidad);
    }

    /// <summary>El cliente configurado queda igual a <paramref name="descriptor"/> (redirect URIs,
    /// permisos y recursos salen de la configuración de este arranque) y cualquier otro cliente se
    /// borra con sus autorizaciones y tokens: cambiar <c>Mcp:IdDeCliente</c> deja sin acceso al
    /// anterior.</summary>
    private static async Task SincronizarClienteAsync(
        IOpenIddictApplicationManager aplicaciones, OpenIddictApplicationDescriptor descriptor)
    {
        if (await aplicaciones.FindByClientIdAsync(descriptor.ClientId!) is { } existente)
        {
            await aplicaciones.UpdateAsync(existente, descriptor);
        }
        else
        {
            await aplicaciones.CreateAsync(descriptor);
        }

        var otros = new List<object>();
        await foreach (var aplicacion in aplicaciones.ListAsync())
        {
            if (!string.Equals(await aplicaciones.GetClientIdAsync(aplicacion), descriptor.ClientId, StringComparison.Ordinal))
            {
                otros.Add(aplicacion);
            }
        }

        foreach (var aplicacion in otros)
        {
            await aplicaciones.DeleteAsync(aplicacion);
        }
    }

    private static void MapearEndpoints(WebApplication app)
    {
        // Sin la política de ruteo por Content-Type (ver Program.cs) el POST llega al SDK con cualquier
        // tipo de contenido, y el SDK lee el cuerpo como JSON con una excepción que saldría como 500. Se
        // rechaza antes, como lo hace el binding de los demás endpoints: 415 con solicitud_invalida.
        app.MapMcp(ConstantesDeMcp.RutaMcp)
            .RequireAuthorization(ConstantesDeMcp.PoliticaDeAcceso)
            .AddEndpointFilter((contexto, siguiente) => contexto.HttpContext.Request.HasJsonContentType()
                ? siguiente(contexto)
                : throw new BadHttpRequestException(
                    "El cuerpo de /mcp no es JSON.", StatusCodes.Status415UnsupportedMediaType));

        // En modo sin estado el SDK solo mapea POST: sin esto, GET y DELETE caerían en el
        // fallback de la SPA.
        app.MapMethods(ConstantesDeMcp.RutaMcp, [HttpMethods.Get, HttpMethods.Delete], (HttpContext http) =>
            {
                http.Response.Headers.Allow = HttpMethods.Post;
                return Results.StatusCode(StatusCodes.Status405MethodNotAllowed);
            })
            .RequireAuthorization(ConstantesDeMcp.PoliticaDeAcceso)
            .ExcludeFromDescription();

        app.MapearEndpointsDeAutorizacion();

        // Los documentos conocidos los responden OpenIddict y el esquema MCP antes de llegar a los
        // endpoints; cualquier otro /.well-known/* da 404 en lugar de caer en el fallback de la SPA.
        app.MapGet("/.well-known/{**resto}", () => Results.NotFound())
            .AllowAnonymous()
            .ExcludeFromDescription();
    }

    private static ILogger Logueador(WebApplication app) =>
        app.Services.GetRequiredService<ILoggerFactory>().CreateLogger(CategoriaDeLog);
}
