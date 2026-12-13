using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Catalogos;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

public class UnidadMedidaConfiguration : ConfiguracionDeCatalogo<UnidadMedida>
{
    protected override string Tabla => "unidades_medida";
    protected override string ColumnaId => "id_unidad_medida";

    protected override void ConfigurarPropio(EntityTypeBuilder<UnidadMedida> builder)
    {
        builder.Property(u => u.Abreviatura)
            .HasColumnName("abreviatura")
            .HasMaxLength(20)
            .IsRequired();

        builder.HasAlternateKey(u => new { u.Id, u.IdTenant })
            .HasName("ak_unidades_medida_id_unidad_medida_id_tenant");
    }
}
