import { BrowserRouter, Navigate, Route, Routes } from 'react-router'
import { AuthProvider } from './auth/AuthContext'
import { RutaProtegida } from './auth/RutaProtegida'
import { Layout } from './componentes/Layout'
import { Articulos } from './paginas/Articulos'
import { Auditoria } from './paginas/Auditoria'
import { PropuestasAsistente } from './paginas/PropuestasAsistente'
import { Caja } from './paginas/Caja'
import { CajaZ } from './paginas/CajaZ'
import { CierreDeCaja } from './paginas/CierreDeCaja'
import { Categorias } from './paginas/Categorias'
import { CatalogosFiscales } from './paginas/CatalogosFiscales'
import { Clientes } from './paginas/Clientes'
import { Compras } from './paginas/Compras'
import { CompraEditor } from './paginas/CompraEditor'
import { ConsultaPrecios } from './paginas/ConsultaPrecios'
import { ConteoDeInventario } from './paginas/ConteoDeInventario'
import { CuentaCorriente } from './paginas/CuentaCorriente'
import { CuentaCorrienteDeProveedor } from './paginas/CuentaCorrienteDeProveedor'
import { Descargar } from './paginas/Descargar'
import { Dominios } from './paginas/Dominios'
import { Vitrina } from './paginas/Vitrina'
import { Empresas } from './paginas/Empresas'
import { EquiposPos } from './paginas/EquiposPos'
import { Existencias } from './paginas/Existencias'
import { Faltantes } from './paginas/Faltantes'
import { Familia } from './paginas/Familia'
import { Familias } from './paginas/Familias'
import { ArticulosBase } from './paginas/ArticulosBase'
import { Presentaciones } from './paginas/Presentaciones'
import { HistoricoDeCajas } from './paginas/HistoricoDeCajas'
import { Inicio } from './paginas/Inicio'
import { Login } from './paginas/Login'
import { EtiquetasGondola } from './paginas/EtiquetasGondola'
import { Ofertas } from './paginas/Ofertas'
import { Combos } from './paginas/Combos'
import { OrdenDeCompra } from './paginas/OrdenDeCompra'
import { OrdenesDeCompra } from './paginas/OrdenesDeCompra'
import { PaginaCatalogo } from './paginas/PaginaCatalogo'
import { PedidosYEntregas } from './paginas/PedidosYEntregas'
import { Parametros } from './paginas/Parametros'
import { Pos } from './paginas/Pos'
import { Presupuesto } from './paginas/Presupuesto'
import { Presupuestos } from './paginas/Presupuestos'
import { CargaSemanalDeHoras } from './paginas/CargaSemanalDeHoras'
import { CuentaDePersonal } from './paginas/CuentaDePersonal'
import { Personal } from './paginas/Personal'
import { ConciliacionMercadoPago } from './paginas/ConciliacionMercadoPago'
import { CuentasTesoreria } from './paginas/CuentasTesoreria'
import { Proveedores } from './paginas/Proveedores'
import { PuntosVenta } from './paginas/PuntosVenta'
import { Sucursales } from './paginas/Sucursales'
import { FacturarRemitos } from './paginas/FacturarRemitos'
import { Pagos } from './paginas/Pagos'
import { RetirosDeAdministracion } from './paginas/RetirosDeAdministracion'
import { VentasDeAdministracion } from './paginas/VentasDeAdministracion'
import { LibroIva } from './paginas/LibroIva'
import { Remito } from './paginas/Remito'
import { Remitos } from './paginas/Remitos'
import { ReporteDeArticulos } from './paginas/ReporteDeArticulos'
import { ReporteDeVentasPorArticulo } from './paginas/ReporteDeVentasPorArticulo'
import { ReporteDeVentasPorHora } from './paginas/ReporteDeVentasPorHora'
import { ReporteDeValoracion } from './paginas/ReporteDeValoracion'
import { Reposicion } from './paginas/Reposicion'
import { RutaCatalogo } from './paginas/RutaCatalogo'
import { Tablero } from './paginas/Tablero'
import { Tenants } from './paginas/Tenants'
import { Tesoreria } from './paginas/Tesoreria'
import { Transferencias } from './paginas/Transferencias'
import { Usuarios } from './paginas/Usuarios'
import { Vencimientos } from './paginas/Vencimientos'
import { PuertaDePuntoVenta } from './puntoVenta/PuertaDePuntoVenta'
import { descriptorListasPrecio } from './api/catalogos'
import { ROL } from './api/tipos'
import { PREFIJO_ADMIN } from './config/rutasPublicas'
import { Toaster } from './toasts/Toaster'

export function App() {
  return (
    <BrowserRouter basename={PREFIJO_ADMIN}>
      <AuthProvider>
        <Routes>
          {/* Rutas públicas, sin sesión. */}
          <Route path="/login" element={<Login />} />
          <Route path="/descargar" element={<Descargar />} />

          <Route
            element={
              <RutaProtegida>
                <PuertaDePuntoVenta>
                  <Layout />
                </PuertaDePuntoVenta>
              </RutaProtegida>
            }
          >
            <Route path="/" element={<Inicio />} />

            {/* stage-10-agregacion-dashboard (Slice 7, design: Web Composition, spec tablero):
                G1 parity — ventas y pagos de los últimos 7 días por defecto, ticket promedio.
                Politicas.LecturaDeReportes del lado del servidor: Supervisor + Admin, ni
                Vendedor ni Root. */}
            <Route
              path="/tablero"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <Tablero />
                </RutaProtegida>
              }
            />

            {/* stage-5-pos-ventas (Slice 6, design: POS Screen Composition): pantalla dedicada,
                admite Vendedor + Supervisor + Admin (Politicas.OperacionDePos) — no solo Admin
                como el resto del ABM. Ruta propia, no la máquina genérica de catálogos. */}
            <Route
              path="/pos"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <Pos />
                </RutaProtegida>
              }
            />
            {/* stage-18-etiquetas-y-consulta (Slice 4, design decisión 11): pantalla de salón,
                misma política que /pos (Politicas.OperacionDePos) — la superficie sin login (OD2)
                queda diferida, esta ruta sigue exigiendo la sesión existente. */}
            <Route
              path="/consulta-precios"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <ConsultaPrecios />
                </RutaProtegida>
              }
            />
            {/* stage-6-turnos-caja (Slice 6, design: Web Composition): turno de caja del punto
                de venta — apertura, movimientos y resumen parcial. Misma política de rol que
                /pos (Politicas.OperacionDePos): Vendedor + Supervisor + Admin. */}
            <Route
              path="/caja"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <Caja />
                </RutaProtegida>
              }
            />
            {/* stage-6-turnos-caja (Slice 7, design: Web Composition): cierre de turno — el
                turno lo trae la URL (`?idTurno=`), se navega acá desde el panel del turno
                abierto en /caja. Misma política de rol. */}
            <Route
              path="/caja/cierre"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <CierreDeCaja />
                </RutaProtegida>
              }
            />
            {/* stage-11-exportacion-reportes (Slice 6b, design: Web Composition): Caja Z —
                mismo gate que /caja (Politicas.OperacionDePos), el cajero lee su propio cierre. */}
            <Route
              path="/caja/turnos/:id/z"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <CajaZ />
                </RutaProtegida>
              }
            />
            {/* stage-11-exportacion-reportes (Slice 6a, design: Web Composition, spec
                historico-de-cajas: Role Split): G2 — mismo gate que /tablero
                (Politicas.LecturaDeReportes), vista de gestión sobre turnos ajenos. */}
            <Route
              path="/caja/historico"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <HistoricoDeCajas />
                </RutaProtegida>
              }
            />
            {/* stage-11-exportacion-reportes (Slice 7, design: Web Composition, spec tesoreria):
                G3 — mismo gate que /tablero (Politicas.LecturaDeReportes). */}
            <Route
              path="/caja/tesoreria"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <Tesoreria />
                </RutaProtegida>
              }
            />
            {/* Ventas y retiros de la administración: lectura Supervisor + Admin (Politicas.LecturaDeReportes), la
                corrección es solo Admin y la pantalla oculta esas acciones al Supervisor. Cuelgan de /caja para no
                sumar un primer segmento a la lista de rutas del servidor. */}
            <Route
              path="/caja/ventas"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <VentasDeAdministracion />
                </RutaProtegida>
              }
            />
            <Route
              path="/caja/retiros"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <RetirosDeAdministracion />
                </RutaProtegida>
              }
            />
            {/* ABM de cuentas de tesorería: admin-only de punta a punta (Politicas.GestionDeCatalogo, también
                para leer). Cuelga de /caja para no sumar un primer segmento a la lista de rutas del servidor. */}
            <Route
              path="/caja/cuentas-tesoreria"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <CuentasTesoreria />
                </RutaProtegida>
              }
            />
            {/* Conciliación de Mercado Pago: lectura de Supervisor y Admin (Politicas.LecturaDeReportes); subir y confirmar, solo Admin. */}
            <Route
              path="/caja/conciliacion-mercadopago"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <ConciliacionMercadoPago />
                </RutaProtegida>
              }
            />
            {/* stage-11-exportacion-reportes (Slice 9, design: Web Composition, droppable a
                Etapa 13): mismo gate que /tablero (Politicas.LecturaDeReportes) — vista de
                gestión, no el balance del POS (Politicas.OperacionDePos de GET /api/stock). */}
            <Route
              path="/reportes/existencias"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <Existencias />
                </RutaProtegida>
              }
            />
            {/* stage-12-lotes-vencimientos (Slice 15, design: Web Composition): mismo gate que
                /reportes/existencias (Politicas.LecturaDeReportes) — vista de gestión sobre
                lotes con saldo positivo, no el picker del POS (Politicas.OperacionDePos de
                GET /api/stock/lotes). */}
            {/* Reporte de completitud de catálogo (owner: "artículos sin proveedor, sin marca,
                sin categoría, sin grupo"): mismo gate que /reportes/existencias
                (Politicas.LecturaDeReportes) — vista de gestión, tenant-wide (sin idEmpresa/
                idPuntoVenta: los artículos no tienen esa columna). */}
            <Route
              path="/reportes/articulos"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <ReporteDeArticulos />
                </RutaProtegida>
              }
            />
            {/* Ventas por artículo: mismo gate que el resto de los reportes (Politicas.LecturaDeReportes). */}
            <Route
              path="/reportes/ventas-por-articulo"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <ReporteDeVentasPorArticulo />
                </RutaProtegida>
              }
            />
            {/* Ventas por hora: mismo gate que el resto de los reportes (Politicas.LecturaDeReportes). */}
            <Route
              path="/reportes/ventas-por-hora"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <ReporteDeVentasPorHora />
                </RutaProtegida>
              }
            />
            {/* Valoración: mismo gate que el resto de los reportes (Politicas.LecturaDeReportes). */}
            <Route
              path="/reportes/valoracion"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <ReporteDeValoracion />
                </RutaProtegida>
              }
            />
            {/* Libro IVA compras y ventas: mismo gate que el resto de los reportes
                (Politicas.LecturaDeReportes, Supervisor + Admin) — el de compras expone costos, así
                que el Vendedor nunca lo ve. */}
            <Route
              path="/reportes/libro-iva"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <LibroIva />
                </RutaProtegida>
              }
            />
            <Route
              path="/reportes/stock/vencimientos"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <Vencimientos />
                </RutaProtegida>
              }
            />
            {/* stage-13-stock-inteligente (Slice 6, design: "Reposicion.tsx — grouped by
                proveedor"): mismo gate que /reportes/stock/vencimientos
                (Politicas.LecturaDeReportes) — vista de gestión, agrupada por proveedor
                habitual. */}
            <Route
              path="/reportes/stock/reposicion"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <Reposicion />
                </RutaProtegida>
              }
            />
            <Route
              path="/reportes/stock/faltantes"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <Faltantes />
                </RutaProtegida>
              }
            />
            {/* stage-14-auditoria-trazabilidad (Slice 7, design decisión 17): Admin-only —
                Politicas.LecturaDeAuditoria NO se apila sobre LecturaDeReportes, es su propio
                gate, mismo criterio admin-only que /clientes/-proveedores más abajo. */}
            <Route
              path="/auditoria"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Auditoria />
                </RutaProtegida>
              }
            />
            {/* Bandeja del asistente (Politicas.GestionDeAsistente): Supervisor y Admin; el servidor
                filtra además cada tipo de propuesta por la política de su ejecutor. */}
            <Route
              path="/asistente/propuestas"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <PropuestasAsistente />
                </RutaProtegida>
              }
            />
            <Route
              path="/usuarios"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Root, ROL.Admin]}>
                  <Usuarios />
                </RutaProtegida>
              }
            />

            {/* Entidad dedicada (stage-2-clientes-proveedores, design decision 1): árbol
                propio, no la máquina genérica de catálogos. */}
            <Route
              path="/clientes"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Clientes />
                </RutaProtegida>
              }
            />

            {/* stage-7-cuenta-corriente (Slice 5, design: Web Composition): estado de cuenta +
                pago a cuenta — Politicas.OperacionDePos (todo rol opera), a diferencia de
                /clientes que es admin-only. Entrada desde una fila de Clientes.tsx. */}
            <Route
              path="/clientes/:id/cuenta-corriente"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <CuentaCorriente />
                </RutaProtegida>
              }
            />

            {/* Entidad dedicada (stage-2-clientes-proveedores, design decision 1): árbol
                propio, no la máquina genérica de catálogos — mismo criterio que /clientes. */}
            <Route
              path="/proveedores"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Proveedores />
                </RutaProtegida>
              }
            />

            {/* Personal (back office): lectura para Admin y Supervisor (Politicas.LecturaDePersonal);
                las acciones de escritura de la pantalla son solo del Admin. */}
            <Route
              path="/personal"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <Personal />
                </RutaProtegida>
              }
            />

            {/* Carga semanal de horas: mismas políticas que la carga de horas de la cuenta (Admin y Supervisor).
                Va antes que `/personal/:id/cuenta` solo por lectura: React Router rankea por especificidad. */}
            <Route
              path="/personal/horas"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <CargaSemanalDeHoras />
                </RutaProtegida>
              }
            />

            {/* Cuenta del empleado: se llega desde el enlace "Cuenta" del listado, sin entrada de menú propia.
                Lectura y escrituras de Admin y Supervisor (Politicas.LecturaDePersonal y
                GestionDeCuentaDePersonal); pagar de la tesorería es solo del Admin. */}
            <Route
              path="/personal/:id/cuenta"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <CuentaDePersonal />
                </RutaProtegida>
              }
            />

            {/* stage-15-cc-proveedores-ledger (Slice 6, design: Web Composition): estado de
                cuenta del proveedor — Politicas.OperacionDePos (todo rol opera), a diferencia de
                /proveedores que es admin-only. Entrada desde la grilla de Proveedores.tsx (pestaña nueva)
                y desde ResumenSaldoDeProveedor (header filtrado de Compras.tsx). */}
            <Route
              path="/proveedores/:id/cuenta-corriente"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <CuentaCorrienteDeProveedor />
                </RutaProtegida>
              }
            />

            {/* Entidad dedicada (stage-3-articulos-y-precios, design decision 1): árbol
                propio, no la máquina genérica de catálogos — mismo criterio que /clientes.
                articulos-en-modal: "/*" (no "/articulos" a secas) para que /create y /edit/:id
                sigan resolviendo a esta MISMA entrada de ruta — Articulos.tsx deriva el modo del
                modal de `useLocation().pathname` (ver `articulos/rutaModal.ts`), nunca con
                <Routes> anidadas, así que ni la grilla ni su estado se remontan al abrir/cerrar
                el modal o al pasar de /create a /edit/{id} recién creado. */}
            <Route
              path="/articulos/*"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Articulos />
                </RutaProtegida>
              }
            />

            <Route
              path="/articulos-base"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <ArticulosBase />
                </RutaProtegida>
              }
            />
            <Route
              path="/presentaciones"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Presentaciones />
                </RutaProtegida>
              }
            />

            {/* Familias de artículos (doc 10 §3): admin-only end a end, la misma puerta que /articulos
                (Politicas.GestionDeCatalogo del lado del servidor, también para las lecturas: el detalle
                trae los costos de la referencia). `/familias/nueva` (el alta ya es un modal del listado)
                va ANTES de `/familias/:id` y redirige al listado con el modal abierto, para no romper
                marcadores: un literal más específico gana sobre el parámetro en react-router, pero
                declararlo primero es el mismo criterio defensivo que `/remitos/facturacion`. */}
            <Route
              path="/familias"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Familias />
                </RutaProtegida>
              }
            />
            <Route
              path="/familias/nueva"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Navigate to="/familias?nuevo=1" replace />
                </RutaProtegida>
              }
            />
            <Route
              path="/familias/:id"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Familia />
                </RutaProtegida>
              }
            />

            {/* stage-8-compras-transferencias-inventario (Slice 5, design: Web Composition,
                decisión 11): árbol propio, no la máquina genérica de catálogos — mismo criterio
                que /proveedores/-articulos. La lectura (listado + detalle) sigue
                Politicas.OperacionDePos, igual que /clientes/:id/cuenta-corriente — solo la
                escritura (borrador/confirmar/anular/aplicar precio) es Admin-only, cosmético acá
                y real en `GestionDeCatalogo` del lado del servidor (`puedeEscribir` en cada
                pantalla oculta esas acciones para el resto de los roles). */}
            <Route
              path="/compras"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <Compras />
                </RutaProtegida>
              }
            />
            <Route
              path="/compras/:id"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <CompraEditor />
                </RutaProtegida>
              }
            />

            <Route path="/gastos" element={<Navigate to="/pagos" replace />} />

            {/* stage-gastos-admin-retroactivos (PR3, owner's use case 2): árbol propio, admin-only
                end a end — mismo gate que /proveedores (Politicas.GestionDeCatalogo del lado del
                servidor): el pago administrativo mueve la tesorería de la empresa sin pasar por
                un turno, a diferencia de "Pagos del turno" (POS, Politicas.OperacionDePos). */}
            <Route
              path="/pagos"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Pagos />
                </RutaProtegida>
              }
            />

            {/* stage-16-ordenes-de-compra (Slice 6, design: Web composition, decisión 16): mismo
                gate de lectura que /compras (Politicas.OperacionDePos) — la escritura
                (alta/edición/anular) es Admin-only, cosmético acá y real en
                GestionDeCatalogo del lado del servidor (puedeEscribir oculta esas acciones para
                el resto de los roles, mismo criterio que /compras). */}
            <Route
              path="/ordenes-compra"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <OrdenesDeCompra />
                </RutaProtegida>
              }
            />
            {/* Calendario de pedidos y entregas: mismo gate de lectura que /ordenes-compra; cuelga de ella y se entra desde la barra. */}
            <Route
              path="/ordenes-compra/calendario"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <PedidosYEntregas />
                </RutaProtegida>
              }
            />
            <Route
              path="/ordenes-compra/:id"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <OrdenDeCompra />
                </RutaProtegida>
              }
            />

            {/* stage-17-presupuestos-y-remitos (Slice 7, design: Web composition, decisión 17):
                mismo gate que /pos (Politicas.OperacionDePos) para lectura Y escritura — un
                Vendedor puede quotear igual que puede vender, sin la distinción admin-only de
                /ordenes-compra. */}
            <Route
              path="/presupuestos"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <Presupuestos />
                </RutaProtegida>
              }
            />
            <Route
              path="/presupuestos/nuevo"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <Presupuesto />
                </RutaProtegida>
              }
            />
            <Route
              path="/presupuestos/:id"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <Presupuesto />
                </RutaProtegida>
              }
            />

            {/* stage-17-presupuestos-y-remitos (Slice 8, design: Web composition, decisión 17):
                mismo gate que /presupuestos (Politicas.OperacionDePos) — un Vendedor despacha
                remitos igual que quotea. `/remitos/facturacion` va ANTES de `/remitos/:id` — un
                literal más específico gana sobre el parámetro en react-router, pero declararlo
                primero es el mismo criterio defensivo que el resto de las rutas con hijos. */}
            <Route
              path="/remitos"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <Remitos />
                </RutaProtegida>
              }
            />
            <Route
              path="/remitos/facturacion"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <FacturarRemitos />
                </RutaProtegida>
              }
            />
            <Route
              path="/remitos/nuevo"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <Remito />
                </RutaProtegida>
              }
            />
            <Route
              path="/remitos/:id"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Vendedor, ROL.Supervisor, ROL.Admin]}>
                  <Remito />
                </RutaProtegida>
              }
            />

            {/* stage-8-compras-transferencias-inventario (Slice 6, design: Web Composition): a
                diferencia de /compras, estas dos pantallas son puro formulario de escritura, sin
                contraparte de lectura — Admin-only end a end, mismo nav que /proveedores. */}
            <Route
              path="/stock/transferencias"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Transferencias />
                </RutaProtegida>
              }
            />
            <Route
              path="/stock/conteo"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <ConteoDeInventario />
                </RutaProtegida>
              }
            />

            {/* stage-3-articulos-y-precios (Slice 6, design: ABM Composition): ruta propia
                (no /catalogos/:recurso) — reusa la máquina genérica directamente, mismo
                criterio que /catalogos/categorias, para no competir con el switch de
                RutaCatalogo ni con GET /api/listas-precio (selector de solo lectura, stage 2). */}
            <Route
              path="/listas-precio"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <PaginaCatalogo definicion={descriptorListasPrecio} />
                </RutaProtegida>
              }
            />

            {/* Entidad dedicada (stage-4-ofertas, Slice 4, design decision 9): árbol propio,
                no la máquina genérica de catálogos — depende solo del CRUD de la Slice 2. */}
            <Route
              path="/ofertas"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Ofertas />
                </RutaProtegida>
              }
            />

            {/* El servidor lee con Politicas.OperacionDePos; la pantalla es de back office: Supervisor y Admin. */}
            <Route
              path="/etiquetas-gondola"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Supervisor, ROL.Admin]}>
                  <EtiquetasGondola />
                </RutaProtegida>
              }
            />

            <Route
              path="/combos"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Combos />
                </RutaProtegida>
              }
            />

            {/* Escape hatch de ADR-11: árbol propio, no la máquina genérica. react-router
                prioriza segmentos literales sobre ":recurso" sin importar el orden de
                declaración, pero queda declarada antes por legibilidad. */}
            <Route
              path="/catalogos/categorias"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Categorias />
                </RutaProtegida>
              }
            />
            {/* Los 4 catálogos restantes pasan por la máquina genérica (ADR-11). */}
            <Route
              path="/catalogos/:recurso"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <RutaCatalogo />
                </RutaProtegida>
              }
            />
            <Route
              path="/catalogos-fiscales"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <CatalogosFiscales />
                </RutaProtegida>
              }
            />
            <Route
              path="/parametros"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <Parametros />
                </RutaProtegida>
              }
            />
            <Route
              path="/organizacion/tenants"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Root]}>
                  <Tenants />
                </RutaProtegida>
              }
            />
            <Route
              path="/organizacion/nuevo-tenant"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Root]}>
                  <Navigate to="/organizacion/tenants?nuevo=1" replace />
                </RutaProtegida>
              }
            />
            <Route
              path="/organizacion/dominios"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Root]}>
                  <Dominios />
                </RutaProtegida>
              }
            />
            <Route
              path="/organizacion/empresas"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Root, ROL.Admin]}>
                  <Empresas />
                </RutaProtegida>
              }
            />
            <Route
              path="/organizacion/puntos-venta"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Root, ROL.Admin]}>
                  <PuntosVenta />
                </RutaProtegida>
              }
            />
            <Route
              path="/organizacion/sucursales"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Root, ROL.Admin]}>
                  <Sucursales />
                </RutaProtegida>
              }
            />
            <Route
              path="/organizacion/vitrina"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Root, ROL.Admin]}>
                  <Vitrina />
                </RutaProtegida>
              }
            />
            <Route
              path="/organizacion/equipos-pos"
              element={
                <RutaProtegida rolesPermitidos={[ROL.Admin]}>
                  <EquiposPos />
                </RutaProtegida>
              }
            />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
      <Toaster />
    </BrowserRouter>
  )
}
