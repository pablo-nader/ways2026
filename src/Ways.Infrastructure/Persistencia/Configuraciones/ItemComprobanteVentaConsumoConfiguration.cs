using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Articulos;
using Ways.Domain.Organizacion;
using Ways.Domain.Stock;
using Ways.Domain.Ventas;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>Mapea <see cref="ItemComprobanteVentaConsumo"/>: una foto de lo consumido, sin auditoría ni baja lógica.</summary>
public class ItemComprobanteVentaConsumoConfiguration : IEntityTypeConfiguration<ItemComprobanteVentaConsumo>
{
    public void Configure(EntityTypeBuilder<ItemComprobanteVentaConsumo> builder)
    {
        builder.ToTable("items_comprobante_venta_consumos", t =>
        {
            t.HasCheckConstraint("ck_items_comprobante_venta_consumos_cantidad_no_negativa", "cantidad >= 0");
        });

        builder.HasKey(c => c.Id);

        builder.Property(c => c.Id)
            .HasColumnName("id_consumo")
            .UseIdentityByDefaultColumn();

        builder.Property(c => c.IdTenant).HasColumnName("id_tenant").IsRequired();
        builder.Property(c => c.IdItemComprobanteVenta).HasColumnName("id_item_comprobante_venta").IsRequired();
        builder.Property(c => c.IdArticulo).HasColumnName("id_articulo").IsRequired();
        builder.Property(c => c.IdLote).HasColumnName("id_lote");
        builder.Property(c => c.Cantidad).HasColumnName("cantidad").HasColumnType("numeric(12,3)").IsRequired();

        builder.HasIndex(c => new { c.IdItemComprobanteVenta, c.IdArticulo })
            .HasDatabaseName("ux_items_comprobante_venta_consumos_articulo")
            .IsUnique();

        builder.HasIndex(c => c.IdTenant).HasDatabaseName("ix_items_comprobante_venta_consumos_tenant");
        builder.HasIndex(c => new { c.IdItemComprobanteVenta, c.IdTenant })
            .HasDatabaseName("ix_items_comprobante_venta_consumos_item");
        builder.HasIndex(c => new { c.IdArticulo, c.IdTenant })
            .HasDatabaseName("ix_items_comprobante_venta_consumos_id_articulo");
        builder.HasIndex(c => new { c.IdLote, c.IdArticulo, c.IdTenant })
            .HasDatabaseName("ix_items_comprobante_venta_consumos_lote");

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(c => c.IdTenant)
            .HasConstraintName("fk_items_comprobante_venta_consumos_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<ItemComprobanteVenta>()
            .WithMany()
            .HasForeignKey(c => new { c.IdItemComprobanteVenta, c.IdTenant })
            .HasPrincipalKey(i => new { i.Id, i.IdTenant })
            .HasConstraintName("fk_items_comprobante_venta_consumos_item")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Articulo>()
            .WithMany()
            .HasForeignKey(c => new { c.IdArticulo, c.IdTenant })
            .HasPrincipalKey(a => new { a.Id, a.IdTenant })
            .HasConstraintName("fk_items_comprobante_venta_consumos_articulo")
            .OnDelete(DeleteBehavior.Restrict);

        // MATCH SIMPLE: sin lote la FK no se evalúa; con lote, el lote es del mismo artículo.
        builder.HasOne<Lote>()
            .WithMany()
            .HasForeignKey(c => new { c.IdLote, c.IdArticulo, c.IdTenant })
            .HasPrincipalKey(l => new { l.Id, l.IdArticulo, l.IdTenant })
            .HasConstraintName("fk_items_comprobante_venta_consumos_lote")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
