using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Compras;
using Ways.Domain.Organizacion;
using Ways.Domain.Usuarios;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>
/// Mapea <see cref="AplicacionNotaCreditoCompra"/> (doc 10 §5, hija operativa de dos comprobantes de compra). Las CHECK
/// son defensa en profundidad; los constraint triggers <c>tg_aplicaciones_nota_credito_no_excede_nota</c>,
/// <c>tg_aplicaciones_nota_credito_no_excede_compra</c> y <c>tg_comprobantes_compra_admiten_aplicaciones_de_nota</c>, y la
/// ampliación de <c>fn_aplicaciones_pago_exigir_compra</c>, los crea la migración con SQL (EF no los modela). El origen es
/// texto con CHECK, no un enum nativo de Postgres.
/// </summary>
public class AplicacionNotaCreditoCompraConfiguration : IEntityTypeConfiguration<AplicacionNotaCreditoCompra>
{
    public void Configure(EntityTypeBuilder<AplicacionNotaCreditoCompra> builder)
    {
        builder.ToTable("aplicaciones_nota_credito_compra", t =>
        {
            t.HasCheckConstraint("ck_aplicaciones_nota_credito_compra_importe_positivo", "importe > 0");
            t.HasCheckConstraint("ck_aplicaciones_nota_credito_compra_origen", "origen IN ('manual', 'automatica')");
            t.HasCheckConstraint(
                "ck_aplicaciones_nota_credito_compra_comprobantes_distintos", "id_nota_credito <> id_comprobante_compra");
        });

        builder.HasKey(a => a.Id).HasName("pk_aplicaciones_nota_credito_compra");

        builder.Property(a => a.Id)
            .HasColumnName("id_aplicacion_nota_credito_compra")
            .UseIdentityByDefaultColumn();

        builder.Property(a => a.IdTenant).HasColumnName("id_tenant").IsRequired();
        builder.Property(a => a.IdNotaCredito).HasColumnName("id_nota_credito").IsRequired();
        builder.Property(a => a.IdComprobanteCompra).HasColumnName("id_comprobante_compra").IsRequired();
        builder.Property(a => a.Importe).HasColumnName("importe").HasColumnType("numeric(14,2)").IsRequired();

        builder.Property(a => a.Origen)
            .HasColumnName("origen")
            .HasColumnType("text")
            .HasConversion(
                o => o == OrigenAplicacionNotaCredito.Manual ? "manual" : "automatica",
                s => s == "manual" ? OrigenAplicacionNotaCredito.Manual : OrigenAplicacionNotaCredito.Automatica)
            .IsRequired();

        builder.Property(a => a.IdEmpleado).HasColumnName("id_empleado").IsRequired();
        builder.Property(a => a.Fecha).HasColumnName("fecha").IsRequired();

        builder.Property(a => a.CreatedAt).HasColumnName("created_at").IsRequired();
        builder.Property(a => a.UpdatedAt).HasColumnName("updated_at").IsRequired();
        builder.Property(a => a.DeletedAt).HasColumnName("deleted_at");

        builder.Ignore(a => a.EstaEliminada);

        builder.HasIndex(a => a.IdTenant).HasDatabaseName("ix_aplicaciones_nota_credito_compra_tenant");
        builder.HasIndex(a => new { a.IdNotaCredito, a.IdTenant }).HasDatabaseName("ix_aplicaciones_nota_credito_compra_nota");
        builder.HasIndex(a => new { a.IdComprobanteCompra, a.IdTenant })
            .HasDatabaseName("ix_aplicaciones_nota_credito_compra_compra");
        builder.HasIndex(a => a.IdEmpleado).HasDatabaseName("ix_aplicaciones_nota_credito_compra_empleado");

        // Una sola aplicación viva por par nota-factura: aplicar más es subir el importe de esa fila.
        builder.HasIndex(a => new { a.IdNotaCredito, a.IdComprobanteCompra, a.IdTenant })
            .IsUnique()
            .HasFilter("deleted_at IS NULL")
            .HasDatabaseName("ux_aplicaciones_nota_credito_compra_par");

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(a => a.IdTenant)
            .HasConstraintName("fk_aplicaciones_nota_credito_compra_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<ComprobanteCompra>()
            .WithMany()
            .HasForeignKey(a => new { a.IdNotaCredito, a.IdTenant })
            .HasPrincipalKey(c => new { c.Id, c.IdTenant })
            .HasConstraintName("fk_aplicaciones_nota_credito_compra_nota")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<ComprobanteCompra>()
            .WithMany()
            .HasForeignKey(a => new { a.IdComprobanteCompra, a.IdTenant })
            .HasPrincipalKey(c => new { c.Id, c.IdTenant })
            .HasConstraintName("fk_aplicaciones_nota_credito_compra_compra")
            .OnDelete(DeleteBehavior.Restrict);

        // id_empleado: FK simple, mismo motivo que AplicacionPagoConfiguration.fk_aplicaciones_pago_empleado.
        builder.HasOne<Usuario>()
            .WithMany()
            .HasForeignKey(a => a.IdEmpleado)
            .HasConstraintName("fk_aplicaciones_nota_credito_compra_empleado")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
