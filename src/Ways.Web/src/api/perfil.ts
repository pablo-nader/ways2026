/**
 * Autoservicio del usuario en sesión sobre su propia cuenta (`/api/auth/perfil` y
 * `/api/auth/cambiar-password`). Ninguna llamada lleva id: el servidor opera siempre sobre la cuenta de la sesión.
 */
import { api } from './cliente'

/** Espejo de `Ways.Application.Usuarios.PerfilDeUsuario`. */
export type PerfilDeUsuario = {
  usuario: string
  mail: string
  rol: string
  ultimaConexion: string | null
  passwordActualizadaEl: string
}

export type ActualizarPerfil = {
  usuario: string
  mail: string
}

/** Una contraseña actual incorrecta responde 422 `credenciales_invalidas` (cuenta como intento fallido); una nueva de
 * menos de 8 caracteres, 400 `password_debil`. */
export type CambiarPasswordPropia = {
  passwordActual: string
  passwordNueva: string
}

export const clienteDePerfil = {
  obtener: () => api.get<PerfilDeUsuario>('/auth/perfil'),
  actualizar: (datos: ActualizarPerfil) => api.put<PerfilDeUsuario>('/auth/perfil', datos),
  cambiarPassword: (datos: CambiarPasswordPropia) => api.post<void>('/auth/cambiar-password', datos),
}
