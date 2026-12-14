using Ways.Application.Exportacion;

namespace Ways.Application.Articulos;

/// <summary>Mapper puro del export de <c>GET /api/articulos/grilla/export</c>: una fila por artículo ya filtrado y
/// ordenado por <see cref="ServicioDeGrillaDeArticulos.ListarParaExportacionAsync"/>. La columna Costo solo existe
/// para el rol que ve costos; para los demás se omite entera, no queda vacía.</summary>
public static class ExportacionDeGrillaDeArticulos
{
    public const string SinFamilia = "—";

    public static TablaExportable De(GrillaParaExportacion grilla, ContextoDeExportacion ctx)
    {
        var columnas = new List<ColumnaExportable>
        {
            new("Código", TipoDeColumna.Texto),
            new("Nombre", TipoDeColumna.Texto),
            new("Familia", TipoDeColumna.Texto),
            new("Proveedor", TipoDeColumna.Texto),
        };
        if (grilla.IncluyeCostos)
        {
            columnas.Add(new("Costo", TipoDeColumna.Moneda));
        }

        columnas.Add(new("Precio", TipoDeColumna.Moneda));
        columnas.Add(new("Stock", TipoDeColumna.Cantidad));
        columnas.Add(new("Estado", TipoDeColumna.Texto));

        var filas = grilla.Filas
            .Select(f =>
            {
                var celdas = new List<Celda>
                {
                    Celda.Texto(f.CodigoInterno),
                    Celda.Texto(f.Nombre),
                    Celda.Texto(f.Familia ?? SinFamilia),
                    Celda.Texto(f.Proveedor),
                };
                if (grilla.IncluyeCostos)
                {
                    celdas.Add(Celda.Moneda(f.CostoNominal));
                }

                celdas.Add(Celda.Moneda(f.Precio));
                celdas.Add(Celda.Cantidad(f.EsCompuesto ? f.AlcanzaPara : f.Stock));
                celdas.Add(Celda.Texto(f.Activo ? "Activo" : "Inactivo"));
                return (IReadOnlyList<Celda>)celdas;
            })
            .ToList();

        return new TablaExportable("Artículos", ctx, columnas, filas);
    }
}
