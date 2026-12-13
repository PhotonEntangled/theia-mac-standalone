/** The product picture for a printer, where the app ships one. */
export function printerImage(printer: { name: string; model?: string; brand?: string }): string | null {
  if (printer.brand && printer.brand !== 'bambu') return null;
  const n = `${printer.model ?? ''} ${printer.name}`.toUpperCase();
  if (n.includes('H2D')) return '/assets/Printers/H2D.png';
  if (n.includes('X1C') || n.includes('CARBON') || n.includes('X1')) return '/assets/Printers/X1C.png';
  if (n.includes('P1S')) return '/assets/Printers/P1S.png';
  if (n.includes('P1P')) return '/assets/Printers/P1P.png';
  if (n.includes('A1 MINI') || n.includes('A1MINI')) return '/assets/Printers/A1mini.png';
  if (n.includes('A1')) return '/assets/Printers/A1.png';
  return null;
}
