using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Catalogos;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

public class VarianteConfiguration : ConfiguracionDeCatalogo<Variante>
{
    protected override string Tabla => "variantes";
    protected override string ColumnaId => "id_variante";

    protected override void ConfigurarPropio(EntityTypeBuilder<Variante> builder) =>
        builder.HasAlternateKey(v => new { v.Id, v.IdTenant })
            .HasName("ak_variantes_id_variante_id_tenant");
}
