// Página local de configuración: sin framework ni build step.
// Usa el puente global window.__TAURI__ (habilitado vía withGlobalTauri).

(function () {
  const OPCION_IMPRESORA_PREDETERMINADA = "";
  const URL_SERVIDOR_POR_DEFECTO = "https://aipos.site";

  function invoke(comando, argumentos) {
    return window.__TAURI__.core.invoke(comando, argumentos);
  }

  function elementos() {
    return {
      cuerpo: document.body,
      cabecera: document.getElementById("cabecera"),
      logoPrimeraVez: document.getElementById("logo-primera-vez"),
      formulario: document.getElementById("formulario-configuracion"),
      urlServidor: document.getElementById("url-servidor"),
      errorUrl: document.getElementById("error-url"),
      impresora: document.getElementById("impresora"),
      botonGuardar: document.getElementById("boton-guardar"),
      botonImprimirPrueba: document.getElementById("boton-imprimir-prueba"),
      botonVolverPos: document.getElementById("boton-volver-pos"),
      mensaje: document.getElementById("mensaje"),
      pieVersion: document.getElementById("pie-version"),
    };
  }

  // Refleja las reglas de `normalizar_url_servidor` (config.rs); el servidor sigue siendo
  // quien decide: esto solo evita un viaje cuando el error es evidente.
  function validarUrlServidor(entrada) {
    const texto = entrada.trim();
    if (!texto) return "Ingresá la URL del servidor.";

    let url;
    try {
      url = new URL(texto);
    } catch (error) {
      return "La URL no es válida.";
    }

    const host = url.hostname.toLowerCase();
    if (!host || !/^[a-z0-9.-]+$/.test(host)) return "La URL no es válida.";

    const esHttps = url.protocol === "https:";
    const esLocalhostDev =
      url.protocol === "http:" && (host === "localhost" || host === "127.0.0.1");
    if (!esHttps && !esLocalhostDev) {
      return "La URL debe comenzar con https:// (o http://localhost para desarrollo).";
    }

    if (url.username || url.password) return "La URL no puede incluir credenciales.";
    if (url.search || texto.includes("?")) return "La URL no puede incluir parámetros de consulta.";
    if (url.hash || texto.includes("#")) return "La URL no puede incluir un fragmento.";
    if (url.pathname !== "/" && url.pathname !== "") return "La URL no puede incluir una ruta.";
    return "";
  }

  function validarCampoUrl(el) {
    const error = validarUrlServidor(el.urlServidor.value);
    el.errorUrl.textContent = error;
    if (error) {
      el.urlServidor.setAttribute("aria-invalid", "true");
    } else {
      el.urlServidor.removeAttribute("aria-invalid");
    }
    return error;
  }

  function mostrarMensaje(el, texto, tipo) {
    el.mensaje.textContent = texto;
    el.mensaje.className = "mensaje" + (tipo ? " " + tipo : "");
  }

  async function cargarOpcionPredeterminada(el) {
    const opcionPredeterminada = el.impresora.querySelector(
      'option[value="' + OPCION_IMPRESORA_PREDETERMINADA + '"]'
    );
    try {
      const predeterminada = await invoke("impresora_predeterminada_detallada");
      if (!predeterminada.nombre) {
        opcionPredeterminada.textContent = "Predeterminada de Windows (ninguna configurada)";
        return;
      }
      const advertencia = predeterminada.es_virtual ? " (no es una impresora de tickets)" : "";
      opcionPredeterminada.textContent =
        "Predeterminada de Windows (" + predeterminada.nombre + ")" + advertencia;
    } catch (error) {
      // El texto genérico ya sirve como respaldo si esto falla.
    }
  }

  async function cargarImpresoras(el, impresoraGuardada) {
    try {
      const impresoras = await invoke("listar_impresoras_con_detalle");
      for (const impresora of impresoras) {
        const opcion = document.createElement("option");
        opcion.value = impresora.nombre;
        if (impresora.es_virtual) {
          opcion.textContent = impresora.nombre + " (no es una impresora de tickets)";
          opcion.disabled = true;
        } else {
          opcion.textContent = impresora.nombre;
        }
        el.impresora.appendChild(opcion);
      }
      await cargarOpcionPredeterminada(el);

      if (impresoraGuardada) {
        el.impresora.value = impresoraGuardada;
        if (el.impresora.value !== impresoraGuardada) {
          // La impresora guardada ya no está instalada: se agrega igual
          // para no perder el dato, mostrada al final de la lista.
          const opcion = document.createElement("option");
          opcion.value = impresoraGuardada;
          opcion.textContent = impresoraGuardada + " (no detectada)";
          el.impresora.appendChild(opcion);
          el.impresora.value = impresoraGuardada;
        }
      } else {
        el.impresora.value = OPCION_IMPRESORA_PREDETERMINADA;
      }
    } catch (error) {
      mostrarMensaje(el, "No se pudieron listar las impresoras: " + error, "error");
    }
  }

  // Con configuración guardada se muestra la cabecera y "Volver al POS"; en el primer uso,
  // la tarjeta va centrada con el logo adentro y el botón principal entra al POS.
  function aplicarModo(el, hayConfiguracion) {
    el.cabecera.hidden = !hayConfiguracion;
    el.logoPrimeraVez.hidden = hayConfiguracion;
    el.botonVolverPos.hidden = !hayConfiguracion;
    el.cuerpo.classList.toggle("primera-vez", !hayConfiguracion);
    el.botonGuardar.textContent = hayConfiguracion ? "Guardar" : "Guardar y entrar";
  }

  async function cargarConfiguracionActual(el) {
    try {
      const configuracion = await invoke("leer_configuracion");
      // Sin configuración guardada (primer uso), se prellena con el servidor de producción:
      // sigue siendo editable para instalaciones que apunten a otro origen.
      el.urlServidor.value = (configuracion && configuracion.url_servidor) || URL_SERVIDOR_POR_DEFECTO;
      aplicarModo(el, Boolean(configuracion));
      await cargarImpresoras(el, configuracion ? configuracion.impresora : null);
    } catch (error) {
      el.urlServidor.value = URL_SERVIDOR_POR_DEFECTO;
      aplicarModo(el, false);
      await cargarImpresoras(el, null);
    }
  }

  async function cargarInfoApp(el) {
    try {
      const info = await invoke("info_app");
      el.pieVersion.textContent = "Ways POS v" + info.version;
    } catch (error) {
      // La versión es solo informativa; no bloquea el uso de la página.
    }
  }

  async function manejarEnvio(evento, el) {
    evento.preventDefault();
    if (validarCampoUrl(el)) {
      el.urlServidor.focus();
      return;
    }

    el.botonGuardar.disabled = true;
    mostrarMensaje(el, "Guardando…", "");

    const configuracion = {
      url_servidor: el.urlServidor.value.trim(),
      impresora: el.impresora.value || null,
    };

    try {
      await invoke("guardar_configuracion", { configuracion });
      mostrarMensaje(el, "Configuración guardada. Abriendo el punto de venta…", "ok");
    } catch (error) {
      mostrarMensaje(el, String(error), "error");
      el.botonGuardar.disabled = false;
    }
  }

  async function manejarImprimirPrueba(el) {
    el.botonImprimirPrueba.disabled = true;
    mostrarMensaje(el, "Imprimiendo prueba…", "");
    try {
      await invoke("imprimir_prueba", { impresora: el.impresora.value || null });
      mostrarMensaje(el, "Ticket de prueba enviado a la impresora.", "ok");
    } catch (error) {
      mostrarMensaje(el, String(error), "error");
    } finally {
      el.botonImprimirPrueba.disabled = false;
    }
  }

  async function manejarVolverPos(el) {
    el.botonVolverPos.disabled = true;
    mostrarMensaje(el, "Volviendo al punto de venta…", "");
    try {
      await invoke("volver_a_pos");
    } catch (error) {
      mostrarMensaje(el, String(error), "error");
      el.botonVolverPos.disabled = false;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const el = elementos();
    cargarConfiguracionActual(el);
    cargarInfoApp(el);
    el.formulario.addEventListener("submit", (evento) => manejarEnvio(evento, el));
    el.urlServidor.addEventListener("blur", () => validarCampoUrl(el));
    el.urlServidor.addEventListener("input", () => {
      if (el.urlServidor.hasAttribute("aria-invalid")) validarCampoUrl(el);
    });
    el.botonImprimirPrueba.addEventListener("click", () => manejarImprimirPrueba(el));
    el.botonVolverPos.addEventListener("click", () => manejarVolverPos(el));
  });
})();
