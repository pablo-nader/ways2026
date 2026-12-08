using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Articulos;
using Ways.Domain.Dispositivos;
using Ways.Domain.Faltantes;
using Ways.Domain.Organizacion;
using Ways.Domain.Usuarios;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>Mapea <see cref="Faltante"/> (doc 10 §6), operativa-scoped (<c>id_tenant</c> + <c>id_empresa</c>).</summary>
public class FaltanteConfiguration : IEntityTypeConfiguration<Faltante>
{
    public void Configure(EntityTypeBuilder<Faltante> builder)
    {
        builder.ToTable("faltantes", t => t.HasCheckConstraint(
            "ck_faltantes_repuesto_completo", "(fecha_repuesto IS NULL) = (id_usuario_repuso IS NULL)"));

        builder.HasKey(f => f.Id).HasName("pk_faltantes");

        builder.Property(f => f.Id)
            .HasColumnName("id_faltante")
            .UseIdentityByDefaultColumn();

        builder.Property(f => f.IdTenant).HasColumnName("id_tenant").IsRequired();
        builder.Property(f => f.IdEmpresa).HasColumnName("id_empresa").IsRequired();
        builder.Property(f => f.IdPuntoVenta).HasColumnName("id_punto_venta").IsRequired();
        builder.Property(f => f.IdDispositivo).HasColumnName("id_dispositivo").IsRequired();
        builder.Property(f => f.IdUsuario).HasColumnName("id_usuario").IsRequired();
        builder.Property(f => f.IdArticulo).HasColumnName("id_articulo");
        builder.Property(f => f.Descripcion)
            .HasColumnName("descripcion")
            .HasMaxLength(ReglaDeFaltantes.LargoMaximoDeTexto)
            .IsRequired();
        builder.Property(f => f.Observacion)
            .HasColumnName("observacion")
            .HasMaxLength(ReglaDeFaltantes.LargoMaximoDeObservacion);
        builder.Property(f => f.Fecha).HasColumnName("fecha").IsRequired();
        builder.Property(f => f.FechaRepuesto).HasColumnName("fecha_repuesto");
        builder.Property(f => f.IdUsuarioRepuso).HasColumnName("id_usuario_repuso");
        builder.Property(f => f.IdLocal).HasColumnName("id_local").HasColumnType("uuid").IsRequired();

        builder.Property(f => f.CreatedAt).HasColumnName("created_at").IsRequired();
        builder.Property(f => f.UpdatedAt).HasColumnName("updated_at").IsRequired();
        builder.Property(f => f.DeletedAt).HasColumnName("deleted_at");

        builder.Ignore(f => f.EstaEliminada);

        // Árbitro de la idempotencia del alta.
        builder.HasIndex(f => new { f.IdTenant, f.IdLocal })
            .IsUnique()
            .HasDatabaseName("ux_faltantes_id_local");

        builder.HasIndex(f => f.IdTenant).HasDatabaseName("ix_faltantes_tenant");

        // Cubre la FK a empresas y el listado del POS, que ordena por fecha.
        builder.HasIndex(f => new { f.IdEmpresa, f.IdTenant, f.Fecha }).HasDatabaseName("ix_faltantes_empresa_fecha");
        builder.HasIndex(f => new { f.IdPuntoVenta, f.IdTenant }).HasDatabaseName("ix_faltantes_punto_venta");
        builder.HasIndex(f => new { f.IdDispositivo, f.IdTenant }).HasDatabaseName("ix_faltantes_dispositivo");
        builder.HasIndex(f => new { f.IdArticulo, f.IdTenant }).HasDatabaseName("ix_faltantes_articulo");
        builder.HasIndex(f => f.IdUsuario).HasDatabaseName("ix_faltantes_usuario");
        builder.HasIndex(f => f.IdUsuarioRepuso).HasDatabaseName("ix_faltantes_usuario_repuso");

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(f => f.IdTenant)
            .HasConstraintName("fk_faltantes_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Empresa>()
            .WithMany()
            .HasForeignKey(f => new { f.IdEmpresa, f.IdTenant })
            .HasPrincipalKey(e => new { e.Id, e.IdTenant })
            .HasConstraintName("fk_faltantes_empresa")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<PuntoVenta>()
            .WithMany()
            .HasForeignKey(f => new { f.IdPuntoVenta, f.IdTenant })
            .HasPrincipalKey(p => new { p.Id, p.IdTenant })
            .HasConstraintName("fk_faltantes_punto_venta")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Dispositivo>()
            .WithMany()
            .HasForeignKey(f => new { f.IdDispositivo, f.IdTenant })
            .HasPrincipalKey(d => new { d.Id, d.IdTenant })
            .HasConstraintName("fk_faltantes_dispositivo")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Articulo>()
            .WithMany()
            .HasForeignKey(f => new { f.IdArticulo, f.IdTenant })
            .HasPrincipalKey(a => new { a.Id, a.IdTenant })
            .HasConstraintName("fk_faltantes_articulo")
            .OnDelete(DeleteBehavior.Restrict);

        // Simples: usuarios no tiene id_tenant NOT NULL para una FK compuesta.
        builder.HasOne<Usuario>()
            .WithMany()
            .HasForeignKey(f => f.IdUsuario)
            .HasConstraintName("fk_faltantes_usuario")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Usuario>()
            .WithMany()
            .HasForeignKey(f => f.IdUsuarioRepuso)
            .HasConstraintName("fk_faltantes_usuario_repuso")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
