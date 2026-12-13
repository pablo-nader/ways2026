using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Catalogos;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

public class PresentacionConfiguration : ConfiguracionDeCatalogo<Presentacion>
{
    protected override string Tabla => "presentaciones";
    protected override string ColumnaId => "id_presentacion";

    protected override void ConfigurarPropio(EntityTypeBuilder<Presentacion> builder)
    {
        builder.Property(p => p.Abreviatura)
            .HasColumnName("abreviatura")
            .HasMaxLength(20);

        builder.HasAlternateKey(p => new { p.Id, p.IdTenant })
            .HasName("ak_presentaciones_id_presentacion_id_tenant");
    }
}
