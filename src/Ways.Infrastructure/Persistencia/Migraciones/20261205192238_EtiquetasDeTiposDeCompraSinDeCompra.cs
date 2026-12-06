using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Ways.Infrastructure.Persistencia.Migraciones
{
    /// <inheritdoc />
    public partial class EtiquetasDeTiposDeCompraSinDeCompra : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // tipos_comprobante es global (sin id_tenant ni RLS): el SET LOCAL no es necesario para que el UPDATE
            // alcance filas, pero se deja por la regla rls-migration-backfills, así la sentencia es correcta aunque
            // la tabla se enrole en RLS más adelante. Idempotente: solo toca la fila cuyo nombre todavía es el viejo.
            migrationBuilder.Sql(
                """
                SET LOCAL app.acceso = 'plataforma';
                UPDATE tipos_comprobante AS t
                   SET nombre = v.nuevo, updated_at = now()
                  FROM (VALUES
                        ('C-FA',  'Factura A de compra',          'Factura A'),
                        ('C-FB',  'Factura B de compra',          'Factura B'),
                        ('C-FC',  'Factura C de compra',          'Factura C'),
                        ('C-NCA', 'Nota de crédito A de compra',  'Nota de crédito A'),
                        ('C-NCB', 'Nota de crédito B de compra',  'Nota de crédito B'),
                        ('C-NCC', 'Nota de crédito C de compra',  'Nota de crédito C'),
                        ('C-RM',  'Remito / comprobante no fiscal', 'Remito')
                       ) AS v(codigo, viejo, nuevo)
                 WHERE t.clase = 'compra' AND t.codigo = v.codigo AND t.nombre = v.viejo;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(
                """
                SET LOCAL app.acceso = 'plataforma';
                UPDATE tipos_comprobante AS t
                   SET nombre = v.viejo, updated_at = now()
                  FROM (VALUES
                        ('C-FA',  'Factura A de compra',          'Factura A'),
                        ('C-FB',  'Factura B de compra',          'Factura B'),
                        ('C-FC',  'Factura C de compra',          'Factura C'),
                        ('C-NCA', 'Nota de crédito A de compra',  'Nota de crédito A'),
                        ('C-NCB', 'Nota de crédito B de compra',  'Nota de crédito B'),
                        ('C-NCC', 'Nota de crédito C de compra',  'Nota de crédito C'),
                        ('C-RM',  'Remito / comprobante no fiscal', 'Remito')
                       ) AS v(codigo, viejo, nuevo)
                 WHERE t.clase = 'compra' AND t.codigo = v.codigo AND t.nombre = v.nuevo;
                """);
        }
    }
}
