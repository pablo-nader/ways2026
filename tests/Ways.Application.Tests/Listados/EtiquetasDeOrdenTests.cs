using Ways.Application.Auditoria;
using Ways.Application.Caja;
using Ways.Domain.Pagos;

namespace Ways.Application.Tests.Listados;

/// <summary>Guarda contra el desfase entre las etiquetas del servidor (con las que se ordena) y las de la web
/// (las que se ven). Fija la lista literal de pares código-etiqueta; su espejo es el test de
/// <c>CATALOGO_DE_ACCIONES_AUDITADAS</c> en <c>Ways.Web/src/api/tipos.test.ts</c>, que fija la MISMA lista.</summary>
public class EtiquetasDeAccionTests
{
    private static readonly (string Codigo, string Etiqueta)[] Esperadas =
    [
        ("precio.cambio", "Cambio de precio"),
        ("venta.anulacion", "Anulación de venta"),
        ("compra.anulacion", "Anulación de compra"),
        ("compra.edicion", "Edición de compra"),
        ("compra.redondeo", "Ajuste de redondeo de compra"),
        ("pago.aplicacion", "Aplicación de pago a compras"),
        ("pago.desaplicacion", "Desaplicación de pago de una compra"),
        ("pago.redondeo", "Ajuste de redondeo de pago"),
        ("pago.reasignacion", "Reasignación de pago de sueldo"),
        ("cobro.aplicacion", "Aplicación de cobro a ventas"),
        ("cobro.desaplicacion", "Desaplicación de cobro de una venta"),
        ("compra.notaaplicacion", "Aplicación de nota de crédito a facturas"),
        ("compra.notadesaplicacion", "Desaplicación de nota de crédito de una factura"),
        ("stock.ajuste", "Ajuste de stock"),
        ("stock.decomiso", "Decomiso de stock"),
        ("stock.conteo", "Conteo de inventario"),
        ("cc.reliquidacion", "Reliquidación de cuenta corriente"),
        ("usuario.alta", "Alta de usuario"),
        ("usuario.actualizacion", "Actualización de usuario"),
        ("usuario.baja", "Baja de usuario"),
        ("usuario.desbloqueo", "Desbloqueo de usuario"),
        ("usuario.password", "Cambio de contraseña"),
        ("tenant.baja", "Baja de tenant"),
        ("empresa.baja", "Baja de empresa"),
        ("pv.baja", "Baja de punto de venta"),
        ("venta.medios", "Cambio de medios de pago de venta"),
        ("retiro.edicion", "Edición de retiro"),
        ("retiro.baja", "Baja de retiro"),
    ];

    [Fact]
    public void LasEtiquetasDelServidorSonExactamenteLaListaFijada()
    {
        Assert.Equal(
            Esperadas.Select(e => (e.Codigo, e.Etiqueta)).ToList(),
            ServicioDeConsultaDeAuditoria.EtiquetasDeAccion.Select(p => (p.Key, p.Value)).ToList());
    }
}

/// <summary>Espejo de este test: el de <c>CATEGORIAS_PAGO</c> en <c>Ways.Web/src/api/tipos.test.ts</c>.</summary>
public class EtiquetasDeCategoriaDePagoTests
{
    [Fact]
    public void LasEtiquetasDelServidorSonExactamenteLaListaFijada()
    {
        (string, string)[] esperadas =
        [
            ("Proveedor", "Proveedores"),
            ("Sueldos", "Sueldos"),
            ("Viaticos", "Viáticos"),
            ("Impuestos", "Impuestos"),
            ("Servicios", "Servicios"),
            ("Otros", "Otros"),
        ];

        Assert.Equal(
            esperadas.ToList(),
            EtiquetasDeCategoriaDePago.Todas.Select(p => (p.Key.ToString(), p.Value)).ToList());
    }

    [Fact]
    public void TodoValorDelEnumTieneEtiqueta()
    {
        foreach (var categoria in Enum.GetValues<CategoriaPago>())
        {
            Assert.True(EtiquetasDeCategoriaDePago.Todas.ContainsKey(categoria), $"Falta la etiqueta de {categoria}.");
        }
    }
}
