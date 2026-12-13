using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Catalogos;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

public class ProductoConfiguration : ConfiguracionDeCatalogo<Producto>
{
    protected override string Tabla => "productos";
    protected override string ColumnaId => "id_producto";

    protected override void ConfigurarPropio(EntityTypeBuilder<Producto> builder) =>
        builder.HasAlternateKey(p => new { p.Id, p.IdTenant })
            .HasName("ak_productos_id_producto_id_tenant");
}
