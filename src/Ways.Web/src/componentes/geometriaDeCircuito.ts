const UNIDAD = 32
export const ANCHO = 1280
export const ALTO = 800
const TRAZAS = 54

type Geometria = {
  frio: string
  caliente: string
  nodosFrios: string
  nodosCalientes: string
}

function crearAzar(semilla: number) {
  let a = semilla
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function circulo(x: number, y: number, r: number) {
  return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`
}

export function generarCircuito(): Geometria {
  const azar = crearAzar(11)
  let frio = ''
  let caliente = ''
  let nodosFrios = ''
  let nodosCalientes = ''
  let creadas = 0
  let intentos = 0

  while (creadas < TRAZAS && intentos < 400) {
    intentos++
    let x = Math.round(azar() * (ANCHO / UNIDAD)) * UNIDAD
    let y = Math.round(azar() * (ALTO / UNIDAD)) * UNIDAD
    if (x > 400 && x < 880 && y > 160 && y < 640) continue

    const sx = x < ANCHO / 2 ? -1 : 1
    const sy = azar() < 0.5 ? -1 : 1
    const x0 = x
    const y0 = y
    let d = `M${x} ${y}`
    let previo = ''
    const tramos = 3 + Math.floor(azar() * 4)

    for (let s = 0; s < tramos; s++) {
      const tipos = ['h', 'v', 'd'].filter((t) => t !== previo)
      const tipo = tipos[Math.floor(azar() * tipos.length)]
      const largo = (2 + Math.floor(azar() * 5)) * UNIDAD
      if (tipo === 'h') x += sx * largo
      else if (tipo === 'v') y += sy * largo
      else {
        const k = 1 + Math.floor(azar() * 2)
        x += sx * k * UNIDAD
        y += sy * k * UNIDAD
      }
      d += `L${x} ${y}`
      previo = tipo
    }

    const nodos = circulo(x, y, 3) + circulo(x0, y0, 2.5)
    if (creadas % 6 === 0) {
      caliente += d
      nodosCalientes += nodos
    } else {
      frio += d
      nodosFrios += nodos
    }
    creadas++
  }

  return { frio, caliente, nodosFrios, nodosCalientes }
}
