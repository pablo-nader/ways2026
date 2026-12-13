using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Ways.Domain.Articulos;
using Ways.Domain.Catalogos;
using Ways.Domain.Organizacion;
using Ways.Domain.Proveedores;

namespace Ways.Infrastructure.Persistencia.Configuraciones;

/// <summary>
/// Mapea <see cref="Articulo"/> (design decision 1, Table Shapes): entidad dedicada,
/// tenant-wide sin <c>id_empresa</c> — a diferencia de <c>ConfiguracionDeCatalogo&lt;T&gt;</c>,
/// no tiene dedupe por nombre ni alcance opcional a empresa.
/// </summary>
public class ArticuloConfiguration : IEntityTypeConfiguration<Articulo>
{
    public void Configure(EntityTypeBuilder<Articulo> builder)
    {
        builder.ToTable("articulos", t =>
        {
            t.HasCheckConstraint("ck_articulos_costo_lista_por", "costo_lista_por IN ('Unidad', 'Bulto')");
            t.HasCheckConstraint("ck_articulos_tecla_atajo", "tecla_atajo IN ('F5', 'F6', 'F7', 'F8')");
            t.HasCheckConstraint(
                "ck_articulos_tecla_atajo_solo_importe", "tecla_atajo IS NULL OR unidad_venta = 'importe'");
            t.HasCheckConstraint(
                "ck_articulos_importe_no_acumula", "unidad_venta <> 'importe' OR acumula_en_venta = false");
            t.HasCheckConstraint("ck_articulos_tamano", "tamano IS NULL OR tamano > 0");
        });

        builder.HasKey(a => a.Id);

        builder.Property(a => a.Id)
            .HasColumnName("id_articulo")
            .UseIdentityByDefaultColumn();

        builder.Property(a => a.IdTenant)
            .HasColumnName("id_tenant")
            .IsRequired();

        // Habilita las FKs compuestas de los dependientes (codigos_barra, articulos_empresas,
        // precios) — mismo patrón que Empresa/Categoria/ListaPrecio (ADR-9).
        builder.HasAlternateKey(a => new { a.Id, a.IdTenant })
            .HasName("ak_articulos_id_articulo_id_tenant");

        builder.Property(a => a.CodigoInterno)
            .HasColumnName("codigo_interno")
            .HasColumnType("citext")
            .HasMaxLength(30)
            .IsRequired();

        builder.Property(a => a.Nombre)
            .HasColumnName("nombre")
            .HasColumnType("citext")
            .HasMaxLength(150)
            .IsRequired();

        builder.Property(a => a.Descripcion)
            .HasColumnName("descripcion")
            .HasColumnType("text");

        builder.Property(a => a.IdArea).HasColumnName("id_area").IsRequired();
        builder.Property(a => a.IdCategoria).HasColumnName("id_categoria");
        builder.Property(a => a.IdMarca).HasColumnName("id_marca");
        builder.Property(a => a.IdGrupo).HasColumnName("id_grupo");
        builder.Property(a => a.IdProveedorHabitual).HasColumnName("id_proveedor_habitual");
        builder.Property(a => a.IdAlicuotaIva).HasColumnName("id_alicuota_iva").IsRequired();

        builder.Property(a => a.UnidadVenta)
            .HasColumnName("unidad_venta")
            .HasColumnType("unidad_venta")
            .IsRequired();

        builder.Property(a => a.UnidadesPorBulto)
            .HasColumnName("unidades_por_bulto")
            .HasColumnType("numeric(10,2)");

        builder.Property(a => a.EsProducto)
            .HasColumnName("es_producto")
            .IsRequired();

        builder.Property(a => a.CostoLista)
            .HasColumnName("costo_lista")
            .HasColumnType("numeric(14,2)");

        builder.Property(a => a.CostoListaPor)
            .HasColumnName("costo_lista_por")
            .HasColumnType("text")
            .HasConversion<string>()
            .HasDefaultValue(CostoListaPor.Unidad)
            .IsRequired();

        builder.Property(a => a.CostoListaIncluyeIva)
            .HasColumnName("costo_lista_incluye_iva")
            .HasDefaultValue(true)
            .IsRequired();

        builder.Property(a => a.DescuentoProveedor)
            .HasColumnName("descuento_proveedor")
            .HasColumnType("numeric(5,2)")
            .HasDefaultValue(0m);

        builder.Property(a => a.ImpuestoInterno)
            .HasColumnName("impuesto_interno")
            .HasColumnType("numeric(14,2)")
            .HasDefaultValue(0m)
            .IsRequired();

        builder.Property(a => a.CostoNominal)
            .HasColumnName("costo_nominal")
            .HasColumnType("numeric(14,2)");

        builder.Property(a => a.DisponibleParaTodas)
            .HasColumnName("disponible_para_todas")
            .HasDefaultValue(true)
            .IsRequired();

        builder.Property(a => a.Activo)
            .HasColumnName("activo")
            .HasDefaultValue(true)
            .IsRequired();

        builder.Property(a => a.DisponibleOnline)
            .HasColumnName("disponible_online")
            .HasDefaultValue(true)
            .IsRequired();

        builder.Property(a => a.DisponibleVenta)
            .HasColumnName("disponible_venta")
            .HasDefaultValue(true)
            .IsRequired();

        // Etapa 12 (proposal decisión 1, gate §E).
        builder.Property(a => a.ControlaLote)
            .HasColumnName("controla_lote")
            .HasDefaultValue(false)
            .IsRequired();

        builder.Property(a => a.AcumulaEnVenta)
            .HasColumnName("acumula_en_venta")
            .HasDefaultValue(true)
            .IsRequired();

        builder.Property(a => a.IdFamilia).HasColumnName("id_familia");

        builder.Property(a => a.TeclaAtajo)
            .HasColumnName("tecla_atajo")
            .HasColumnType("text")
            .HasConversion<string>();

        builder.Property(a => a.IdArticuloBase).HasColumnName("id_articulo_base");
        builder.Property(a => a.IdProducto).HasColumnName("id_producto");
        builder.Property(a => a.IdVariante).HasColumnName("id_variante");
        builder.Property(a => a.IdPresentacion).HasColumnName("id_presentacion");
        builder.Property(a => a.Tamano).HasColumnName("tamano").HasColumnType("numeric(12,3)");
        builder.Property(a => a.IdUnidadMedida).HasColumnName("id_unidad_medida");

        // El centinela en true hace que un false explícito viaje en el INSERT en vez de tomar el default de la columna.
        builder.Property(a => a.NombrePersonalizado)
            .HasColumnName("nombre_personalizado")
            .HasDefaultValue(true)
            .HasSentinel(true)
            .IsRequired();

        builder.Property(a => a.CreatedAt).HasColumnName("created_at").IsRequired();
        builder.Property(a => a.UpdatedAt).HasColumnName("updated_at").IsRequired();
        builder.Property(a => a.DeletedAt).HasColumnName("deleted_at");

        builder.Ignore(a => a.EstaEliminada);

        // spec "codigo_interno Mandatory And Autogenerated": único por tenant, backstop del
        // pre-chequeo de ServicioDeArticulos (Slice 2) — bajo operación normal el chequeo
        // previo ya evita el choque, esto cubre la carrera.
        builder.HasIndex(a => new { a.IdTenant, a.CodigoInterno })
            .HasDatabaseName("ux_articulos_codigo_interno")
            .HasFilter("deleted_at IS NULL")
            .IsUnique();

        // Una tecla de atajo del POS apunta a un solo artículo vivo por tenant. Backstop del pre-chequeo de
        // ServicioDeArticulos (409 tecla_atajo_duplicada): cubre la carrera.
        builder.HasIndex(a => new { a.IdTenant, a.TeclaAtajo })
            .HasDatabaseName("ux_articulos_tecla_atajo")
            .HasFilter("deleted_at IS NULL AND tecla_atajo IS NOT NULL")
            .IsUnique();

        builder.HasIndex(a => a.IdTenant).HasDatabaseName("ix_articulos_tenant");

        // Etapa 12 (proposal decisión 1, gate §E): sirve tanto el conjunto de reconciliación
        // (ServicioDeLotes.ReconciliarAsync, slice 4) como el listado de artículos lot-effective.
        // Overload nombrado: mismo property set que ix_articulos_tenant, pero es un índice
        // distinto (parcial) — sin el nombre explícito, EF los trata como el mismo slot de
        // metadata y uno pisa al otro.
        builder.HasIndex(a => a.IdTenant, "ix_articulos_controla_lote")
            .HasDatabaseName("ix_articulos_controla_lote")
            .HasFilter("controla_lote AND deleted_at IS NULL");

        // El catálogo público lee solo lo disponible online y a la venta (y activo y vivo): parcial, con el mismo
        // predicado que la policy articulos_publico_lectura, y la lectura siempre es de un tenant.
        builder.HasIndex(a => a.IdTenant, "ix_articulos_disponible_online")
            .HasDatabaseName("ix_articulos_disponible_online")
            .HasFilter("disponible_online AND disponible_venta AND activo AND deleted_at IS NULL");

        // Nombres explícitos en snake_case (doc 10): sin esto EF nombra los índices de
        // soporte de cada FK con su convención propia (IX_articulos_id_area, PascalCase),
        // rompiendo la convención del resto del esquema — mismo fix que stage 2 aplicó antes
        // de generar su migración.
        builder.HasIndex(a => new { a.IdArea, a.IdTenant }).HasDatabaseName("ix_articulos_area");
        builder.HasIndex(a => new { a.IdCategoria, a.IdTenant }).HasDatabaseName("ix_articulos_categoria");
        builder.HasIndex(a => new { a.IdMarca, a.IdTenant }).HasDatabaseName("ix_articulos_marca");
        builder.HasIndex(a => new { a.IdGrupo, a.IdTenant }).HasDatabaseName("ix_articulos_grupo");
        builder.HasIndex(a => new { a.IdProveedorHabitual, a.IdTenant }).HasDatabaseName("ix_articulos_proveedor_habitual");
        builder.HasIndex(a => a.IdAlicuotaIva).HasDatabaseName("ix_articulos_alicuota_iva");

        // Parcial a propósito: sin backfill, casi todos los artículos tienen id_familia NULL, y lo
        // que se busca con este índice —los miembros de una familia, el chequeo de la FK al tocar
        // una familia— es siempre por un valor no nulo.
        builder.HasIndex(a => new { a.IdFamilia, a.IdTenant })
            .HasDatabaseName("ix_articulos_familia")
            .HasFilter("id_familia IS NOT NULL");

        // Parciales, como ix_articulos_familia: solo se busca por un valor cargado.
        builder.HasIndex(a => new { a.IdArticuloBase, a.IdTenant })
            .HasDatabaseName("ix_articulos_articulo_base")
            .HasFilter("id_articulo_base IS NOT NULL");
        builder.HasIndex(a => new { a.IdProducto, a.IdTenant })
            .HasDatabaseName("ix_articulos_producto")
            .HasFilter("id_producto IS NOT NULL");
        builder.HasIndex(a => new { a.IdVariante, a.IdTenant })
            .HasDatabaseName("ix_articulos_variante")
            .HasFilter("id_variante IS NOT NULL");
        builder.HasIndex(a => new { a.IdPresentacion, a.IdTenant })
            .HasDatabaseName("ix_articulos_presentacion")
            .HasFilter("id_presentacion IS NOT NULL");
        builder.HasIndex(a => new { a.IdUnidadMedida, a.IdTenant })
            .HasDatabaseName("ix_articulos_unidad_medida")
            .HasFilter("id_unidad_medida IS NOT NULL");

        builder.HasOne<ArticuloBase>()
            .WithMany()
            .HasForeignKey(a => new { a.IdArticuloBase, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_articulo_base")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Producto>()
            .WithMany()
            .HasForeignKey(a => new { a.IdProducto, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_producto")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Variante>()
            .WithMany()
            .HasForeignKey(a => new { a.IdVariante, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_variante")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Presentacion>()
            .WithMany()
            .HasForeignKey(a => new { a.IdPresentacion, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_presentacion")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<UnidadMedida>()
            .WithMany()
            .HasForeignKey(a => new { a.IdUnidadMedida, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_unidad_medida")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Tenant>()
            .WithMany()
            .HasForeignKey(a => a.IdTenant)
            .HasConstraintName("fk_articulos_tenant")
            .OnDelete(DeleteBehavior.Restrict);

        // Composite FKs (design decision 7): un articulo del tenant 1 no puede referenciar el
        // area/categoria/marca/grupo/proveedor del tenant 2 ni por bug — antes de este gate,
        // area/marca/grupo/proveedores no tenían la clave alterna (Id, IdTenant) que esto
        // necesita; categorias ya la tenía (stage 2 hardening).
        builder.HasOne<Area>()
            .WithMany()
            .HasForeignKey(a => new { a.IdArea, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_area")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Categoria>()
            .WithMany()
            .HasForeignKey(a => new { a.IdCategoria, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_categoria")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Marca>()
            .WithMany()
            .HasForeignKey(a => new { a.IdMarca, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_marca")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Grupo>()
            .WithMany()
            .HasForeignKey(a => new { a.IdGrupo, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_grupo")
            .OnDelete(DeleteBehavior.Restrict);

        builder.HasOne<Proveedor>()
            .WithMany()
            .HasForeignKey(a => new { a.IdProveedorHabitual, a.IdTenant })
            .HasPrincipalKey(x => new { x.Id, x.IdTenant })
            .HasConstraintName("fk_articulos_proveedor_habitual")
            .OnDelete(DeleteBehavior.Restrict);

        // FK compuesta opcional a familias: MATCH SIMPLE salta el chequeo cuando id_familia es NULL
        // (mismo mecanismo que categoria/marca/grupo). Sin esto un artículo podría quedar en la
        // familia de otro tenant.
        builder.HasOne<Familia>()
            .WithMany()
            .HasForeignKey(a => new { a.IdFamilia, a.IdTenant })
            .HasPrincipalKey(f => new { f.Id, f.IdTenant })
            .HasConstraintName("fk_articulos_familia")
            .OnDelete(DeleteBehavior.Restrict);

        // Simple (no compuesta): alicuotas_iva es un catálogo [global] sin id_tenant
        // (ADR-11, gate #4) — no hay tenant que cruzar.
        builder.HasOne<AlicuotaIva>()
            .WithMany()
            .HasForeignKey(a => a.IdAlicuotaIva)
            .HasConstraintName("fk_articulos_alicuota_iva")
            .OnDelete(DeleteBehavior.Restrict);
    }
}
