using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>
/// Mapea <see cref="ProveedorDiaPedido"/>: a lo sumo una fila viva por (proveedor, día de pedido). La FK al proveedor
/// se declara desde <see cref="ProveedorConfiguration"/> (navegación <c>DiasDePedido</c>).
/// </summary>
public class ProveedorDiaPedidoConfiguration : IEntityTypeConfiguration<ProveedorDiaPedido>
{
    public void Configure(EntityTypeBuilder<ProveedorDiaPedido> builder)
    {
        builder.ToTable("proveedores_dias_pedido", t =>
        {
            t.HasCheckConstraint("ck_proveedores_dias_pedido_dia_pedido", "dia_pedido BETWEEN 1 AND 7");
            t.HasCheckConstraint("ck_proveedores_dias_pedido_dia_entrega", "dia_entrega BETWEEN 1 AND 7");
        });

        builder.HasKey(d => d.Id);

        builder.Property(d => d.Id)
            .HasColumnName("id_proveedor_dia_pedido")
            .UseIdentityByDefaultColumn();

        builder.Property(d => d.IdTenant).HasColumnName("id_tenant").IsRequired();
        builder.Property(d => d.IdProveedor).HasColumnName("id_proveedor").IsRequired();
        builder.Property(d => d.DiaPedido).HasColumnName("dia_pedido").HasColumnType("smallint").IsRequired();
        builder.Property(d => d.DiaEntrega).HasColumnName("dia_entrega").HasColumnType("smallint").IsRequired();

        builder.Property(d => d.CreatedAt).HasColumnName("created_at").IsRequired();
        builder.Property(d => d.UpdatedAt).HasColumnName("updated_at").IsRequired();
        builder.Property(d => d.DeletedAt).HasColumnName("deleted_at");

        builder.Ignore(d => d.EstaEliminada);

        builder.HasIndex(d => new { d.IdProveedor, d.IdTenant, d.DiaPedido, d.DiaEntrega })
            .HasDatabaseName("ux_proveedores_dias_pedido_proveedor_dia_entrega")
            .HasFilter("deleted_at IS NULL")
            .IsUnique();

        builder.HasIndex(d => d.IdTenant).HasDatabaseName("ix_proveedores_dias_pedido_tenant");

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(d => d.IdTenant)
            .HasConstraintName("fk_proveedores_dias_pedido_tenant")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
