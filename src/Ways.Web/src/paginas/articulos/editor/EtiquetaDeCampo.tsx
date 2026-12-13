import type { ReactNode } from 'react'

export const TITULO_DE_FAMILIA = 'De la familia'

/** Eslabón azul junto a la etiqueta de un campo que el artículo toma de su familia. */
export function IconoDeFamilia({ titulo = TITULO_DE_FAMILIA }: { titulo?: string }) {
  return (
    <span className="ws-ed-vinculo" title={titulo}>
      <svg
        aria-hidden="true"
        focusable="false"
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
        <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
      </svg>
    </span>
  )
}

/** Etiqueta de un campo; con `deFamilia` suma el eslabón. */
export function EtiquetaDeCampo({
  htmlFor,
  deFamilia = false,
  className = 'form-label',
  children,
}: {
  htmlFor: string
  deFamilia?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <label className={className} htmlFor={htmlFor}>
      {children}
      {deFamilia && <IconoDeFamilia />}
    </label>
  )
}
