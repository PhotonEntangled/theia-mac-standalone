/**
 * The shop's machines, owned by the fabrication bay.
 */

export interface Machine {
  id: string;
  name: string;
  type: string;
  img: string;
}

export const MACHINES: Machine[] = [
  { id: 'x1c', name: 'X1 Carbon', type: 'FDM · Bambu Lab', img: '/assets/Printers/X1C.png' },
  { id: 'h2d', name: 'H2D', type: 'FDM · Bambu Lab', img: '/assets/Printers/H2D.png' },
  { id: 'p1s', name: 'P1S', type: 'FDM · Bambu Lab', img: '/assets/Printers/P1S.png' },
  { id: 'p1p', name: 'P1P', type: 'FDM · Bambu Lab', img: '/assets/Printers/P1P.png' },
  { id: 'a1', name: 'A1', type: 'FDM · Bambu Lab', img: '/assets/Printers/A1.png' },
  { id: 'a1mini', name: 'A1 Mini', type: 'FDM · Bambu Lab', img: '/assets/Printers/A1mini.png' },
  { id: 'form4l', name: 'Form 4L', type: 'Resin SLA · Formlabs', img: '/assets/ResinPrinter/Form 4L.png' },
  { id: 'f1ultra', name: 'F1 Ultra', type: 'Laser · xTool', img: '/assets/Laser/F1 Ultra.png' },
  { id: 'carvera', name: 'Carvera Air', type: 'CNC Mill · Makera', img: '/assets/CNC/Carvera Air.png' },
];

export function findMachine(id: string): Machine | null {
  return MACHINES.find((m) => m.id === id) ?? null;
}

/** Mills on the CNC page. The fabrication bay keeps the wider shop list. */
export const CNC_MACHINES: Machine[] = [
  { id: 'carvera', name: 'Carvera Air', type: 'CNC Mill · Makera', img: '/assets/CNC/Carvera Air.png' },
  { id: 'carvera-desktop', name: 'Carvera', type: 'CNC Mill · Makera', img: '/assets/CNC/Desktop.png' },
  { id: 'z1', name: 'Z1', type: 'CNC Mill · Makera', img: '/assets/CNC/Z1.png' },
  { id: 'tooldance', name: 'ToolDance', type: 'CNC Mill', img: '/assets/CNC/ToolDance.png' },
  { id: 'nomad', name: 'Nomad', type: 'CNC Mill · Carbide 3D', img: '/assets/CNC/Nomad.png' },
];
