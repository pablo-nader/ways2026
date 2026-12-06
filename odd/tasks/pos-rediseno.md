# POS rediseño (cabecera, sync, ventas en espera, configuración)

Fuente de verdad: prototipo https://claude.ai/artifact/A41z6LALswGzoEQdiQZcCS (PosActual, ConfigPos).
Regla del dueño: sin leyendas ni textos de ayuda; tooltips cortos.

## Decisiones
- Configuración se queda como HTML estático reestilizado: corre en una ventana Tauri local aparte (`main`), sin sesión, sin token y sin servidor en la primera ejecución; el React del POS no está disponible ahí.
- Los modales Mi perfil / Cambiar contraseña son los de #663 (`ModalMiPerfil`, `ModalCambiarContrasena`); S1 se apila sobre `pnader/nav-s2-menu` y se reapunta a main al mergear #663.
- Precios se recalculan al retomar una venta en espera (decisión del dueño).
- Cerrar turno con ventas en espera: BLOQUEA el cierre (decisión del dueño, 2026-12-06); el cajero retoma o descarta cada una. Cada chip lleva una acción corta "Descartar" y el cierre muestra por qué está bloqueado. Test propio en S3.

## Slices (stacked-to-main)
- [x] S1 Cabecera: logo, "PV n — nombre" sin usuario, engranaje Configuración (enEscritorio), Caja intacta, menú de usuario (perfil, contraseña, tema, cerrar sesión); sin Sistema/BotonDeTema. (commit de8899d0)
- [x] S2 Indicador de sync: botón único (ok/atrasado/pendientes/offline), mapeo puro + tests; reemplaza chips "Sin sincronizar"/"Precios de". (commit bd40c5b9)
- [x] S3 Ventas en espera: lógica pura + persistencia local por dispositivo, F3 con las mismas reglas que las otras teclas, chips info, canje, tope 2, limpieza al cerrar turno; tests. (commits 9eb696fa, 7c8baa8b)
- [x] S4 Configuración: restyle Tauri `ui` (ambos temas, cabecera, primera vez, acentos en JS/HTML/Rust). (commits 99eaf894, 6c399c95)
- [x] S5 Release: bump Ways.Desktop a 0.25.0 (package.json, lock, tauri.conf.json, Cargo.toml, Cargo.lock); tag `pos-v0.25.0` NO publicado: requiere OK del dueño.

Cada slice: judgment-day → PR → auto-merge + Auto-fix.
