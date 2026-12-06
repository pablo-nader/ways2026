using Ways.Application.Abstracciones;
using Ways.Application.Bajas;
using Ways.Application.Organizacion;
using Ways.Application.Parametros;
using Ways.Application.Proveedores;
using Ways.Application.Stock;
using Ways.Application.Usuarios;
using Ways.Domain.Usuarios;
using Ways.Infrastructure.Persistencia;

namespace Ways.Application.Tests.Proveedores;

/// <summary>Arma <see cref="ServicioDeProveedores"/> sobre un contexto InMemory con todas sus dependencias reales.</summary>
internal static class FabricaDeServicioDeProveedores
{
    private sealed class ContextoFijo(int idTenant) : IContextoDeUsuario
    {
        public bool EstaAutenticado => true;
        public int UsuarioId => 999;
        public string NombreUsuario => "actor-de-prueba";
        public RolConocido Rol => RolConocido.Admin;
        public int? IdTenant { get; } = idTenant;
    }

    public static ServicioDeProveedores Crear(WaysDbContext contexto, IRelojDelSistema reloj, int idTenant) =>
        new(
            contexto,
            reloj,
            new GuardaDeReferencias(contexto, new InspectorDeUso(contexto)),
            new ServicioDeParametros(contexto, reloj, new ServicioDeLotes(contexto, reloj, new ContextoFijo(idTenant))));
}
