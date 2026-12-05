# nav-rediseno — Rediseño de la barra de navegación (back-office web)

Prototipo aprobado 2026-12-05: https://claude.ai/artifact/CFo79tvWoZxqvW46EeYdeD (tablero "Barra superior", `project/Nav.dc.html`).
Alcance: solo web back-office. El shell del POS (`pos/ShellPos.tsx`, `CabeceraPos`, build Tauri) NO se toca.

## Decisiones
- Modelo del menú en `componentes/menu.ts` (`MODELO`): cada ajuste futuro es editar esa tabla.
- Contraseña mínima: 8 caracteres (aprobado). Mismo hasheador y misma política de bloqueo que el login.
- Presupuestos, Remitos de venta y Consulta de precios: fuera del menú, código/rutas/endpoints/tests intactos; se documenta en docs/01.
- "Etiquetas de góndola" no figura en el prototipo: se conserva en Mercadería › Artículos (no se pierde acceso). Consultar al dueño.
- Colores de PV (naranja local 1, violeta local 2) sin cambios.

## Slices (stacked-to-main)
- [x] S1 Backend autoservicio: GET/PUT /api/auth/perfil (usuario, mail), POST /api/auth/cambiar-password; unicidad (usuario por tenant, mail global), bloqueo por intentos fallidos al fallar la contraseña actual; unit + integración.
- [x] S2 Menú reestructurado + home (Tablero para Supervisor/Admin, Vendedor → Vender) + docs/01 en pausa + barra full-width.
- [x] S3 Selector de PV (píldora + dropdown + toast), sin pantalla intermedia; default al entrar (último usado válido, si no el primero); retirar `/punto-de-venta` del flujo.
- [x] S4 Menú de usuario + modales Mi perfil y Cambiar contraseña + Tema segmentado.

## Evidencia
### S1 (commit df86749a)
- Tests: Ways.Application.Tests 1754 OK; integración Perfil/Superficie/UsuariosYLogin 46 OK; guards 307 OK; web perfil.test + tsc OK.
- Desvío: contraseña actual incorrecta responde 422 credenciales_invalidas (un 401 desloguea la UI por api/cliente.ts); cuenta bloqueada a los 5 intentos.
- judgment-day: JUDGMENT: APPROVED (0 CRITICAL confirmados por ambos). Info/seguimientos (WARNING): carrera de lectura-modificación-escritura del contador de intentos (patrón heredado del login); oráculo de existencia de mail abierto a todos los roles; cambio de contraseña no revoca otras sesiones; claim Name viejo tras renombrar; los tests de carrera no prueban el 23505 de forma determinista; PUT sin re-autenticación.

### S2 (rama pnader/nav-s2-menu)
- Tests: tsc limpio; vitest completo 350 archivos / 10988 tests OK. Sin verificación visual en navegador (falta backend local).
- Medios de pago vive en Administración › Configuración (excluido de Mercadería); docs/01 no tenía secciones de esas funciones: se agregó la nota 'Funciones en pausa'.
- judgment-day: JUDGMENT: APPROVED (0 CRITICAL). Corregido el desborde del dropdown de 3 columnas anclando el último menú a la derecha (>=992px). Info: tests de columnasDe sin límites 8/9 ni >4 secciones; ramas 'enlace' de primer nivel ahora muertas pero genéricas; orden Áreas/Marcas/Grupos sigue al registro de descriptores.

### S3 (rama pnader/nav-s3-pv, apilada sobre S2)
- Tests: tsc limpio; suite web completa 10983/10984 (falló GrillaDeItemsDeCompra, pasa sola 134/134: flakiness conocida de la suite). Sin verificación visual en navegador.
- Se eliminaron /punto-de-venta, CambiarPuntoDeVenta y ElegirPuntoDeVenta (nadie más los usaba). El POS usa ProveedorDePuntoVentaFijo: sin cambios.
- judgment-day: JUDGMENT: APPROVED (0 CRITICAL). Corregido: el listbox se cierra al sacar el foco fuera. Info/seguimientos: el toast no confirma que elegir haya aplicado (elegir devuelve void); recargar con el PV activo dado de baja cae al primero sin aviso; foco roving/ArrowDown en la pastilla; el 'primero' es el orden de la API y el color sigue el orden por id; páginas que solo reaccionan a puntoVenta?.id conservan estado viejo (VentasDelTurno, CierresDeCaja, probablemente solo POS).

### S4 (rama pnader/nav-s4-usuario, apilada sobre S3)
- Tests: tsc limpio; suite web completa 353 archivos / 11023 tests OK. Sin verificación visual en navegador.
- Desvíos: Contraseña cambiada y Última conexión muestran fecha y hora; Última conexión nula = 'Sin registro'. AuthContext gana actualizarDatosDePerfil; useTema devuelve [tema, alternar, elegir].
- judgment-day: JUDGMENT: APPROVED (0 CRITICAL). Corregido: los errores de campo de Mi perfil se limpian al editar. Info: botones del Tema dentro de role=menu sin menuitemradio; foco tras error en inputs deshabilitados; Cambiar contraseña desde Mi perfil descarta ediciones sin guardar; useTema sin store compartido entre pestañas; sin test de cierre por Tab ni del pase entre modales; autocomplete username.
