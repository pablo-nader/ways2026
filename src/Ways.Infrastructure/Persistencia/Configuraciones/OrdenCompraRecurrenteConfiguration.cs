using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Compras;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;
using Ways.Domain.Usuarios;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>Mapea <see cref="OrdenCompraRecurrente"/> (doc 10 §5): el lote de una orden recurrente, operativa-scoped como
/// <c>ordenes_compra</c>.</summary>
public class OrdenCompraRecurrenteConfiguration : IEntityTypeConfiguration<OrdenCompraRecurrente>
{
    public void Configure(EntityTypeBuilder<OrdenCompraRecurrente> builder)
    {
        builder.ToTable("ordenes_compra_recurrentes", t =>
        {
            t.HasCheckConstraint("ck_ordenes_compra_recurrentes_dias", "dias_semana BETWEEN 1 AND 127");
            t.HasCheckConstraint("ck_ordenes_compra_recurrentes_rango", "desde <= hasta");
        });

        builder.HasKey(r => r.Id).HasName("pk_ordenes_compra_recurrentes");

        builder.Property(r => r.Id)
            .HasColumnName("id_orden_compra_recurrente")
            .UseIdentityByDefaultColumn();

        builder.Property(r => r.IdTenant).HasColumnName("id_tenant").IsRequired();

        // Habilita la FK compuesta de ordenes_compra.id_orden_compra_recurrente.
        builder.HasAlternateKey(r => new { r.Id, r.IdTenant })
            .HasName("ak_ordenes_compra_recurrentes_id_orden_compra_recurrente_id_tenant");

        builder.Property(r => r.IdPuntoVenta).HasColumnName("id_punto_venta").IsRequired();
        builder.Property(r => r.IdProveedor).HasColumnName("id_proveedor").IsRequired();
        builder.Property(r => r.IdEmpleado).HasColumnName("id_empleado").IsRequired();
        builder.Property(r => r.Desde).HasColumnName("desde").HasColumnType("date").IsRequired();
        builder.Property(r => r.Hasta).HasColumnName("hasta").HasColumnType("date").IsRequired();
        builder.Property(r => r.DiasDeLaSemana).HasColumnName("dias_semana").HasColumnType("smallint").IsRequired();
        builder.Property(r => r.Observaciones).HasColumnName("observaciones").HasColumnType("text");

        builder.Property(r => r.ClaveDeIdempotencia).HasColumnName("clave_de_idempotencia").HasColumnType("uuid");
        builder.Property(r => r.HuellaDeSolicitud).HasColumnName("huella_de_solicitud").HasColumnType("character varying(64)").HasMaxLength(64);

        builder.Property(r => r.CreatedAt).HasColumnName("created_at").IsRequired();
        builder.Property(r => r.UpdatedAt).HasColumnName("updated_at").IsRequired();
        builder.Property(r => r.DeletedAt).HasColumnName("deleted_at");

        builder.Ignore(r => r.EstaEliminada);

        builder.HasIndex(r => r.IdTenant).HasDatabaseName("ix_ordenes_compra_recurrentes_tenant");

        // Árbitro de la idempotencia de la creación (S19). Los NULL de los lotes viejos no chocan entre sí.
        builder.HasIndex(r => new { r.IdTenant, r.ClaveDeIdempotencia })
            .IsUnique()
            .HasDatabaseName("ux_ordenes_compra_recurrentes_clave");

        // Cubre la FK a puntos_venta por prefijo de columna líder.
        builder.HasIndex(r => new { r.IdPuntoVenta, r.IdTenant }).HasDatabaseName("ix_ordenes_compra_recurrentes_punto_venta");
        builder.HasIndex(r => new { r.IdProveedor, r.IdTenant }).HasDatabaseName("ix_ordenes_compra_recurrentes_proveedor");

        // Simple, no compuesto: un índice liderado por id_tenant no cubre una FK simple.
        builder.HasIndex(r => r.IdEmpleado).HasDatabaseName("ix_ordenes_compra_recurrentes_empleado");

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(r => r.IdTenant)
            .HasConstraintName("fk_ordenes_compra_recurrentes_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<PuntoVenta>()
            .WithMany()
            .HasForeignKey(r => new { r.IdPuntoVenta, r.IdTenant })
            .HasPrincipalKey(p => new { p.Id, p.IdTenant })
            .HasConstraintName("fk_ordenes_compra_recurrentes_punto_venta")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Proveedor>()
            .WithMany()
            .HasForeignKey(r => new { r.IdProveedor, r.IdTenant })
            .HasPrincipalKey(p => new { p.Id, p.IdTenant })
            .HasConstraintName("fk_ordenes_compra_recurrentes_proveedor")
            .OnDelete(DeleteBehavior.Restrict);

        // FK simple, deliberada: igual que fk_ordenes_compra_empleado (usuarios no tiene id_tenant NOT NULL).
        builder.HasOne<Usuario>()
            .WithMany()
            .HasForeignKey(r => r.IdEmpleado)
            .HasConstraintName("fk_ordenes_compra_recurrentes_empleado")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
