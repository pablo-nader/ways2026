using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>
/// Mapea <see cref="Proveedor"/> (design decision 1, Table Shapes): entidad dedicada, dedupe
/// por <c>cuit</c> tenant-wide, no por <c>nombre</c>/empresa como
/// <c>ConfiguracionDeCatalogo&lt;T&gt;</c>.
/// </summary>
public class ProveedorConfiguration : IEntityTypeConfiguration<Proveedor>
{
    public void Configure(EntityTypeBuilder<Proveedor> builder)
    {
        builder.ToTable("proveedores", t => t.HasCheckConstraint(
            "ck_proveedores_demora_entrega", "demora_entrega_dias IN (0, 1, 2, 3, 5, 7)"));

        builder.HasKey(p => p.Id);

        builder.Property(p => p.Id)
            .HasColumnName("id_proveedor")
            .UseIdentityByDefaultColumn();

        builder.Property(p => p.IdTenant)
            .HasColumnName("id_tenant")
            .IsRequired();

        builder.Property(p => p.IdEmpresa)
            .HasColumnName("id_empresa");

        builder.Property(p => p.RazonSocial)
            .HasColumnName("razon_social")
            .HasColumnType("citext")
            .HasMaxLength(150)
            .IsRequired();

        builder.Property(p => p.NombreFantasia)
            .HasColumnName("nombre_fantasia")
            .HasColumnType("citext")
            .HasMaxLength(150);

        // Sin citext (a diferencia del resto de los campos de texto de esta tabla): el cuit
        // es un valor formateado, no un texto buscado case-insensitive (mismo criterio que
        // Empresa.Cuit).
        builder.Property(p => p.Cuit)
            .HasColumnName("cuit")
            .HasMaxLength(13);

        builder.Property(p => p.IdCondicionFiscal)
            .HasColumnName("id_condicion_fiscal")
            .IsRequired();

        builder.Property(p => p.Domicilio)
            .HasColumnName("domicilio")
            .HasColumnType("citext")
            .HasMaxLength(255);

        builder.Property(p => p.Telefono)
            .HasColumnName("telefono")
            .HasColumnType("citext")
            .HasMaxLength(50);

        builder.Property(p => p.Email)
            .HasColumnName("email")
            .HasColumnType("citext")
            .HasMaxLength(255);

        builder.Property(p => p.Vendedor)
            .HasColumnName("vendedor")
            .HasColumnType("citext")
            .HasMaxLength(150);

        builder.Property(p => p.CelularVendedor)
            .HasColumnName("celular_vendedor")
            .HasColumnType("citext")
            .HasMaxLength(50);

        builder.Property(p => p.Supervisor)
            .HasColumnName("supervisor")
            .HasColumnType("citext")
            .HasMaxLength(150);

        builder.Property(p => p.CelularSupervisor)
            .HasColumnName("celular_supervisor")
            .HasColumnType("citext")
            .HasMaxLength(50);

        builder.Property(p => p.Margen)
            .HasColumnName("margen")
            .HasColumnType("numeric(5,2)");

        builder.Property(p => p.Observaciones)
            .HasColumnName("observaciones")
            .HasColumnType("text");

        builder.Property(p => p.Activo)
            .HasColumnName("activo")
            .HasDefaultValue(true)
            .IsRequired();

        builder.Property(p => p.PercibeIibb).HasColumnName("percibe_iibb").HasDefaultValue(false).IsRequired();
        builder.Property(p => p.PercibeIva).HasColumnName("percibe_iva").HasDefaultValue(false).IsRequired();
        builder.Property(p => p.PreciosIncluyenIva).HasColumnName("precios_incluyen_iva").HasDefaultValue(false).IsRequired();

        // ValueGeneratedNever: sin él EF toma el valor por defecto de CLR (false, 0) por "no informado" y manda el DEFAULT
        // de la base, así que una demora de 0 días quedaría guardada como 1.
        builder.Property(p => p.SePideCualquierDia)
            .HasColumnName("se_pide_cualquier_dia").HasDefaultValue(true).ValueGeneratedNever().IsRequired();
        builder.Property(p => p.DemoraEntregaDias)
            .HasColumnName("demora_entrega_dias").HasColumnType("smallint").HasDefaultValue(1).ValueGeneratedNever().IsRequired();

        builder.Property(p => p.SeCompraPersonalmente)
            .HasColumnName("se_compra_personalmente").HasDefaultValue(false).IsRequired();

        // stage-15-cc-proveedores-ledger, Slice 1 (gate §C): cache mantenida por
        // EscriturasDeCuentaCorrienteProveedor — el libro es movimientos_cuenta_corriente_proveedor
        // (mismo criterio que Cliente.Saldo, doc-10:169-170). Sin CHECK: un saldo negativo es un
        // "saldo a favor" legítimo (decisión 5).
        builder.Property(p => p.Saldo)
            .HasColumnName("saldo")
            .HasColumnType("numeric(14,2)")
            .HasDefaultValue(0m)
            .IsRequired();

        builder.Property(p => p.CreatedAt).HasColumnName("created_at").IsRequired();
        builder.Property(p => p.UpdatedAt).HasColumnName("updated_at").IsRequired();
        builder.Property(p => p.DeletedAt).HasColumnName("deleted_at");

        builder.Ignore(p => p.EstaEliminada);

        // Spec "cuit Uniqueness Is Scoped Per Tenant": único por tenant, sin id_empresa en
        // la clave (a propósito — el mismo proveedor puede repetirse entre empresas del
        // mismo tenant), NULL permitido y no comparado.
        builder.HasIndex(p => new { p.IdTenant, p.Cuit })
            .HasDatabaseName("ux_proveedores_cuit")
            .HasFilter("deleted_at IS NULL AND cuit IS NOT NULL")
            .IsUnique();

        builder.HasIndex(p => p.IdTenant).HasDatabaseName("ix_proveedores_tenant");
        builder.HasIndex(p => new { p.IdEmpresa, p.IdTenant }).HasDatabaseName("ix_proveedores_empresa");

        // Nombre explícito en snake_case (doc 10), mismo motivo que ClienteConfiguration.
        builder.HasIndex(p => p.IdCondicionFiscal).HasDatabaseName("ix_proveedores_condicion_fiscal");

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(p => p.IdTenant)
            .HasConstraintName("fk_proveedores_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        // Los días de pedido se borran de a uno (baja lógica) y nunca en cascada: el proveedor tampoco se borra físico.
        builder.HasMany(p => p.DiasDePedido)
            .WithOne()
            .HasForeignKey(d => new { d.IdProveedor, d.IdTenant })
            .HasPrincipalKey(p => new { p.Id, p.IdTenant })
            .HasConstraintName("fk_proveedores_dias_pedido_proveedor")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Empresa>()
            .WithMany()
            .HasForeignKey(p => new { p.IdEmpresa, p.IdTenant })
            .HasPrincipalKey(e => new { e.Id, e.IdTenant })
            .HasConstraintName("fk_proveedores_empresa")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<CondicionFiscal>()
            .WithMany()
            .HasForeignKey(p => p.IdCondicionFiscal)
            .HasConstraintName("fk_proveedores_condicion_fiscal")
            .OnDelete(DeleteBehavior.Restrict);

        // stage-3-articulos-y-precios (DB CHANGE GATE, design decision 7): habilita la FK
        // compuesta fk_articulos_proveedor_habitual — mismo motivo que Area/Marca/Grupo.
        // Declarada DESPUÉS de las relaciones de arriba (mismo orden que
        // ListaPrecioConfiguration/CategoriaConfiguration, vía ConfigurarPropio corriendo
        // después del Configure() base): declararla ANTES de fk_proveedores_empresa (que
        // también usa IdTenant en su FK compuesta) confunde al proveedor InMemory de EF Core
        // ("Proveedor.IdTenant is unknown... principal entity in the relationship is not
        // known") al guardar un Proveedor nuevo — no reproduce contra Npgsql, pero rompía los
        // tests unitarios de ServicioDeProveedoresTests.
        builder.HasAlternateKey(p => new { p.Id, p.IdTenant })
            .HasName("ak_proveedores_id_proveedor_id_tenant");
    }
}
