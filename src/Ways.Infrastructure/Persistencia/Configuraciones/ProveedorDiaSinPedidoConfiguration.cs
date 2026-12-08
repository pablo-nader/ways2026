using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>
/// Mapea <see cref="ProveedorDiaSinPedido"/>: a lo sumo una marca viva por (proveedor, punto de venta, fecha); desmarcar la da de baja y una
/// marca nueva inserta otra fila.
/// </summary>
public class ProveedorDiaSinPedidoConfiguration : IEntityTypeConfiguration<ProveedorDiaSinPedido>
{
    public void Configure(EntityTypeBuilder<ProveedorDiaSinPedido> builder)
    {
        builder.ToTable("proveedores_dias_sin_pedido");

        builder.HasKey(d => d.Id);

        builder.Property(d => d.Id)
            .HasColumnName("id_proveedor_dia_sin_pedido")
            .UseIdentityByDefaultColumn();

        builder.Property(d => d.IdTenant).HasColumnName("id_tenant").IsRequired();
        builder.Property(d => d.IdProveedor).HasColumnName("id_proveedor").IsRequired();
        builder.Property(d => d.IdPuntoVenta).HasColumnName("id_punto_venta").IsRequired();
        builder.Property(d => d.Fecha).HasColumnName("fecha").HasColumnType("date").IsRequired();
        builder.Property(d => d.IdUsuario).HasColumnName("id_usuario").IsRequired();

        builder.Property(d => d.CreatedAt).HasColumnName("created_at").IsRequired();
        builder.Property(d => d.UpdatedAt).HasColumnName("updated_at").IsRequired();
        builder.Property(d => d.DeletedAt).HasColumnName("deleted_at");

        builder.Ignore(d => d.EstaEliminada);

        builder.HasIndex(d => new { d.IdProveedor, d.IdTenant, d.IdPuntoVenta, d.Fecha })
            .HasDatabaseName("ux_proveedores_dias_sin_pedido_proveedor_punto_venta_fecha")
            .HasFilter("deleted_at IS NULL")
            .IsUnique();

        builder.HasIndex(d => d.IdTenant).HasDatabaseName("ix_proveedores_dias_sin_pedido_tenant");
        builder.HasIndex(d => new { d.IdPuntoVenta, d.IdTenant }).HasDatabaseName("ix_proveedores_dias_sin_pedido_punto_venta");
        builder.HasIndex(d => d.IdUsuario).HasDatabaseName("ix_proveedores_dias_sin_pedido_usuario");

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(d => d.IdTenant)
            .HasConstraintName("fk_proveedores_dias_sin_pedido_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        // Nunca en cascada: el proveedor no se borra físico, y su baja lógica da de baja las marcas.
        builder.HasOne<Proveedor>()
            .WithMany()
            .HasForeignKey(d => new { d.IdProveedor, d.IdTenant })
            .HasPrincipalKey(p => new { p.Id, p.IdTenant })
            .HasConstraintName("fk_proveedores_dias_sin_pedido_proveedor")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<PuntoVenta>()
            .WithMany()
            .HasForeignKey(d => new { d.IdPuntoVenta, d.IdTenant })
            .HasPrincipalKey(p => new { p.Id, p.IdTenant })
            .HasConstraintName("fk_proveedores_dias_sin_pedido_punto_venta")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Usuario>()
            .WithMany()
            .HasForeignKey(d => d.IdUsuario)
            .HasConstraintName("fk_proveedores_dias_sin_pedido_usuario")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
