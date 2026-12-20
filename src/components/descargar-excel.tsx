/** Botón de descarga de un reporte en Excel (docs/26): un enlace común, no navegación del cliente. */
export function DescargarExcel({ href, className = "btn btn-outline btn-sm", texto = "Descargar Excel" }: { href: string; className?: string; texto?: string }) {
  return (
    <a href={href} download className={className}>
      {texto}
    </a>
  );
}
