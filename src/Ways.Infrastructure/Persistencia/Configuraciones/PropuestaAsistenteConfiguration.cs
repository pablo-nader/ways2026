using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Asistente;
using Ways.Domain.Organizacion;
using Ways.Domain.Usuarios;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>Mapea <see cref="PropuestaAsistente"/> (doc 10 §12), tenant-scoped.</summary>
public class PropuestaAsistenteConfiguration : IEntityTypeConfiguration<PropuestaAsistente>
{
    public void Configure(EntityTypeBuilder<PropuestaAsistente> builder)
    {
        builder.ToTable("propuestas_asistente", t =>
        {
            t.HasCheckConstraint(
                "ck_propuestas_asistente_estado",
                "estado IN ('pendiente', 'confirmada', 'descartada', 'vencida')");

            // Una pendiente no tiene resolutor ni fecha; confirmada y descartada tienen los dos; la vencida tiene fecha y el
            // resolutor es opcional (la marca el sistema).
            t.HasCheckConstraint(
                "ck_propuestas_asistente_resolucion",
                "(estado = 'pendiente' AND id_usuario_resolvio IS NULL AND resuelta_el IS NULL) " +
                "OR (estado IN ('confirmada', 'descartada') AND id_usuario_resolvio IS NOT NULL AND resuelta_el IS NOT NULL) " +
                "OR (estado = 'vencida' AND resuelta_el IS NOT NULL)");
        });

        builder.HasKey(p => p.Id).HasName("pk_propuestas_asistente");

        builder.Property(p => p.Id)
            .HasColumnName("id_propuesta_asistente")
            .UseIdentityByDefaultColumn();

        builder.Property(p => p.IdTenant).HasColumnName("id_tenant").IsRequired();
        builder.Property(p => p.Tipo)
            .HasColumnName("tipo")
            .HasMaxLength(PropuestaAsistente.LargoMaximoDeTipo)
            .IsRequired();
        builder.Property(p => p.Payload).HasColumnName("payload").HasColumnType("jsonb").IsRequired();
        builder.Property(p => p.Resumen)
            .HasColumnName("resumen")
            .HasMaxLength(PropuestaAsistente.LargoMaximoDeResumen)
            .IsRequired();
        builder.Property(p => p.Estado).HasColumnName("estado").HasMaxLength(16).IsRequired();
        builder.Property(p => p.IdUsuarioAutor).HasColumnName("id_usuario_autor").IsRequired();
        builder.Property(p => p.VenceEl).HasColumnName("vence_el").IsRequired();
        builder.Property(p => p.IdUsuarioResolvio).HasColumnName("id_usuario_resolvio");
        builder.Property(p => p.ResueltaEl).HasColumnName("resuelta_el");
        builder.Property(p => p.IdEntidadResultante).HasColumnName("id_entidad_resultante");

        builder.Property(p => p.CreatedAt).HasColumnName("created_at").IsRequired();
        builder.Property(p => p.UpdatedAt).HasColumnName("updated_at").IsRequired();
        builder.Property(p => p.DeletedAt).HasColumnName("deleted_at");

        builder.Ignore(p => p.EstaEliminada);

        builder.HasIndex(p => new { p.IdTenant, p.Estado, p.CreatedAt }).HasDatabaseName("ix_propuestas_asistente_estado");
        builder.HasIndex(p => p.IdUsuarioAutor).HasDatabaseName("ix_propuestas_asistente_autor");
        builder.HasIndex(p => p.IdUsuarioResolvio).HasDatabaseName("ix_propuestas_asistente_resolutor");

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(p => p.IdTenant)
            .HasConstraintName("fk_propuestas_asistente_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        // Simples: usuarios no tiene id_tenant NOT NULL para una FK compuesta.
        builder.HasOne<Usuario>()
            .WithMany()
            .HasForeignKey(p => p.IdUsuarioAutor)
            .HasConstraintName("fk_propuestas_asistente_autor")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Usuario>()
            .WithMany()
            .HasForeignKey(p => p.IdUsuarioResolvio)
            .HasConstraintName("fk_propuestas_asistente_resolutor")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
