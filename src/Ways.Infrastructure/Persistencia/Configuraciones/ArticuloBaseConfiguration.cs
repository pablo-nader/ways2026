using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>Mapea <see cref="ArticuloBase"/> (doc 10 §3): tabla tenant-wide sin <c>id_empresa</c>, como
/// <c>familias</c>.</summary>
public class ArticuloBaseConfiguration : IEntityTypeConfiguration<ArticuloBase>
{
    public void Configure(EntityTypeBuilder<ArticuloBase> builder)
    {
        builder.ToTable("articulos_base", t => t.HasCheckConstraint(
            "ck_articulos_base_al_menos_uno",
            "id_producto IS NOT NULL OR id_marca IS NOT NULL OR id_variante IS NOT NULL"));

        builder.HasKey(b => b.Id).HasName("pk_articulos_base");

        builder.Property(b => b.Id)
            .HasColumnName("id_articulo_base")
            .UseIdentityByDefaultColumn();

        builder.Property(b => b.IdTenant).HasColumnName("id_tenant").IsRequired();

        // Habilita la FK compuesta (id_articulo_base, id_tenant) de articulos.
        builder.HasAlternateKey(b => new { b.Id, b.IdTenant })
            .HasName("ak_articulos_base_id_articulo_base_id_tenant");

        builder.Property(b => b.IdProducto).HasColumnName("id_producto");
        builder.Property(b => b.IdMarca).HasColumnName("id_marca");
        builder.Property(b => b.IdVariante).HasColumnName("id_variante");

        builder.Property(b => b.CreatedAt).HasColumnName("created_at").IsRequired();
        builder.Property(b => b.UpdatedAt).HasColumnName("updated_at").IsRequired();
        builder.Property(b => b.DeletedAt).HasColumnName("deleted_at");

        builder.Ignore(b => b.EstaEliminada);

        // NULLS NOT DISTINCT (Postgres 15+): dos bases con la misma combinación y partes en NULL también chocan.
        builder.HasIndex(b => new { b.IdTenant, b.IdProducto, b.IdMarca, b.IdVariante })
            .HasDatabaseName("ux_articulos_base_combinacion")
            .HasFilter("deleted_at IS NULL")
            .AreNullsDistinct(false)
            .IsUnique();

        builder.HasIndex(b => new { b.IdProducto, b.IdTenant }).HasDatabaseName("ix_articulos_base_producto");
        builder.HasIndex(b => new { b.IdMarca, b.IdTenant }).HasDatabaseName("ix_articulos_base_marca");
        builder.HasIndex(b => new { b.IdVariante, b.IdTenant }).HasDatabaseName("ix_articulos_base_variante");

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(b => b.IdTenant)
            .HasConstraintName("fk_articulos_base_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Producto>()
            .WithMany()
            .HasForeignKey(b => new { b.IdProducto, b.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_base_producto")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Marca>()
            .WithMany()
            .HasForeignKey(b => new { b.IdMarca, b.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_base_marca")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Variante>()
            .WithMany()
            .HasForeignKey(b => new { b.IdVariante, b.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_base_variante")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
