"use client";

/** Imprimir la pantalla (o guardarla como PDF desde el diálogo del navegador). */
export function BotonImprimir({ texto = "Imprimir", className = "btn btn-outline btn-sm" }: { texto?: string; className?: string }) {
  return (
    <button type="button" onClick={() => window.print()} className={className}>
      {texto}
    </button>
  );
}
