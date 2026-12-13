using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Articulos;
using Ways.Domain.Composicion;
using Ways.Domain.Organizacion;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>
/// Mapea <see cref="ArticuloComponente"/>: sin auditoría ni baja lógica. Un artículo figura una sola vez por receta. La
/// prohibición de anidar compuestos no está en el esquema a propósito (vive en <see cref="ReglaDeComposicion"/>).
/// </summary>
public class ArticuloComponenteConfiguration : IEntityTypeConfiguration<ArticuloComponente>
{
    public void Configure(EntityTypeBuilder<ArticuloComponente> builder)
    {
        builder.ToTable("articulos_componentes", t =>
        {
            t.HasCheckConstraint(
                "ck_articulos_componentes_alcance_exclusivo", "num_nonnulls(id_componente, concepto) = 1");
            t.HasCheckConstraint(
                "ck_articulos_componentes_costo_de_concepto", "(costo_unitario IS NOT NULL) = (concepto IS NOT NULL)");
            t.HasCheckConstraint("ck_articulos_componentes_cantidad_positiva", "cantidad > 0");
            t.HasCheckConstraint(
                "ck_articulos_componentes_costo_no_negativo", "costo_unitario IS NULL OR costo_unitario >= 0");
            t.HasCheckConstraint(
                "ck_articulos_componentes_no_si_mismo", "id_componente IS NULL OR id_componente <> id_articulo");
            t.HasCheckConstraint(
                "ck_articulos_componentes_concepto_valido",
                "concepto IS NULL OR (concepto = btrim(concepto) AND concepto <> '')");
        });

        builder.HasKey(c => c.Id);

        builder.Property(c => c.Id)
            .HasColumnName("id_articulo_componente")
            .UseIdentityByDefaultColumn();

        builder.Property(c => c.IdTenant).HasColumnName("id_tenant").IsRequired();
        builder.Property(c => c.IdArticulo).HasColumnName("id_articulo").IsRequired();
        builder.Property(c => c.IdComponente).HasColumnName("id_componente");
        builder.Property(c => c.Concepto).HasColumnName("concepto").HasMaxLength(ReglaDeComposicion.LargoMaximoDeConcepto);
        builder.Property(c => c.CostoUnitario).HasColumnName("costo_unitario").HasColumnType("numeric(14,2)");
        builder.Property(c => c.Cantidad).HasColumnName("cantidad").HasColumnType("numeric(12,3)").IsRequired();

        builder.HasIndex(c => c.IdTenant).HasDatabaseName("ix_articulos_componentes_tenant");
        builder.HasIndex(c => new { c.IdArticulo, c.IdTenant }).HasDatabaseName("ix_articulos_componentes_articulo");
        builder.HasIndex(c => new { c.IdComponente, c.IdTenant }).HasDatabaseName("ix_articulos_componentes_componente");

        builder.HasIndex(c => new { c.IdArticulo, c.IdComponente })
            .HasDatabaseName("ux_articulos_componentes_componente")
            .HasFilter("id_componente IS NOT NULL")
            .IsUnique();

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(c => c.IdTenant)
            .HasConstraintName("fk_articulos_componentes_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Articulo>()
            .WithMany()
            .HasForeignKey(c => new { c.IdArticulo, c.IdTenant })
            .HasPrincipalKey(a => new { a.Id, a.IdTenant })
            .HasConstraintName("fk_articulos_componentes_articulo")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Articulo>()
            .WithMany()
            .HasForeignKey(c => new { c.IdComponente, c.IdTenant })
            .HasPrincipalKey(a => new { a.Id, a.IdTenant })
            .HasConstraintName("fk_articulos_componentes_componente")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
