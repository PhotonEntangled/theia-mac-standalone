/**
 * Which of Jarvis's abilities are sent with every reply, and which are loaded
 * when he reaches for them.
 *
 * Jarvis has about seventy abilities, and their definitions come to roughly
 * twenty thousand tokens: far more than the conversation they ride along with.
 * Most replies use none of them, and almost all of the rest use the same few.
 * So the abilities he uses every day are sent in full, and the others are
 * grouped into packs. The model sees one line per pack, and the provider loads
 * a pack's definitions into the conversation the moment he needs one of them
 * (its tool search), without another round trip.
 *
 * Which abilities are "every day" comes from what people actually used over two
 * weeks: the ones kept in full account for about four in five uses.
 *
 * An ability that is not listed here (one the user built, a connected app's own
 * skill) is always sent in full, so nothing can go missing by being new.
 */

export interface PackedTool {
  type: 'function';
  name: string;
  description: string;
  parameters: unknown;
  strict: false;
}

interface Pack {
  name: string;
  /** What the model reads to decide whether to open the pack. Names the abilities inside. */
  about: string;
  tools: string[];
}

/**
 * Packs stay under ten abilities each: beyond that the model picks less reliably.
 * Their names carry a prefix because the provider keeps some plain ones for itself ("computer").
 */
const PACKS: Pack[] = [
  {
    name: 'jarvis_widgets',
    about:
      'The home screen: add, build, show, change, move, resize or remove widgets and on-screen readouts, and arrange the layout. ' +
      'Open this whenever the user asks for a widget, a panel, a readout, something shown on the home screen, or a change to what is there.',
    tools: ['manage_widgets', 'build_widget', 'add_home_widget', 'show_widget', 'show_hud_text', 'hud_layout', 'control_hud'],
  },
  {
    name: 'jarvis_appearance',
    about:
      'How Jarvis looks and what fills the screen: theme and colours, fullscreen, desktop mode, ambient mode, locking the interface, ' +
      'presentations and briefings, the boot hologram and x-ray views.',
    tools: ['set_theme', 'set_persona', 'fullscreen', 'desktop_mode', 'ambient_mode', 'lock_interface', 'present', 'briefing', 'show_boot_hologram', 'xray'],
  },
  {
    name: 'jarvis_projects',
    about:
      'Projects and making things: look inside a project, add, move, rename or organise its files, view its pictures, open 3D models and PDFs, ' +
      'design or change a 3D model (CAD), find datasheets and order parts.',
    tools: ['project_command', 'cad_agent', 'open_3d_model', 'open_pdf', 'find_datasheet', 'order_project_parts'],
  },
  {
    name: 'jarvis_memory_files',
    about:
      'The files the user has given Jarvis to keep (dropped on him, or listed on the Memory page), of any type: code, notes, spreadsheets, ' +
      'Word and PDF documents, slides, archives, pictures, 3D models. List them, search inside all of them at once, read any of them, ' +
      'write or edit the text ones, rename, describe or delete them, put one on the dashboard or take it off, look at a picture, or get a path for an agent. ' +
      'Open this whenever the user mentions a file, document, sheet, note, code or picture they gave you, or asks what you have in memory.',
    tools: ['memory_files'],
  },
  {
    name: 'jarvis_machines',
    about:
      '3D printers and the workshop: printer status, starting, pausing or stopping prints, showing a printer camera, slicing and sending models to print, ' +
      'workshop tools and upgrades.',
    tools: ['printer_command', '3d_printing', 'show_workshop_tools', 'shop_workshop_upgrades'],
  },
  {
    name: 'jarvis_computer',
    about:
      'Working on this computer directly: run a shell command, open a terminal, write or change code with the coding agent, ' +
      'operate the screen with the mouse and keyboard, hand work to Claude, and find installed applications. ' +
      'For a whole task done on the computer, jarvis_execute_task is already available and is usually the better choice.',
    tools: ['run_shell_command', 'open_terminal', 'coding_agent', 'computer_use', 'claude_agent', 'find_applications'],
  },
  {
    name: 'jarvis_connected_apps',
    about:
      'The user’s email, calendar, documents and other connected apps: search and read email, draft or send email, write documents and replies, ' +
      'list or create calendar events, and use any other connected app.',
    tools: ['search_email', 'read_email', 'send_email', 'create_email_draft', 'compose_writing', 'list_calendar_events', 'create_calendar_event', 'list_app_skills', 'app_skill'],
  },
  {
    name: 'jarvis_home_and_places',
    about:
      'The smart home, maps and routines: control lights, switches, climate and other Home Assistant devices, show places and routes on the map, ' +
      'drive the calendar page, and run a saved automation.',
    tools: ['home_assistant_command', 'map_command', 'calendar_command', 'run_automation'],
  },
];

const PACK_OF = new Map<string, string>();
for (const pack of PACKS) for (const tool of pack.tools) PACK_OF.set(tool, pack.name);

/** The pack an ability is loaded from, or undefined when it is always sent in full. */
export const packOf = (toolName: string): string | undefined => PACK_OF.get(toolName);

/** Packing is only worth a search step when it removes a real share of the definitions. */
const MIN_PACKED = 8;

/**
 * Arranges a flat list of abilities for the model: everyday ones in full, the
 * rest inside their packs, and the provider's tool search to open them.
 * Returns null when there is too little to pack, and the caller sends the list
 * as it is.
 */
export function packTools(flat: PackedTool[]): { tools: unknown[]; packed: Set<string> } | null {
  const present = new Map(flat.map((tool) => [tool.name, tool]));
  const packed = new Set<string>();
  const namespaces: unknown[] = [];
  for (const pack of PACKS) {
    const members = pack.tools.map((name) => present.get(name)).filter((tool): tool is PackedTool => Boolean(tool));
    if (members.length === 0) continue;
    for (const member of members) packed.add(member.name);
    namespaces.push({
      type: 'namespace',
      name: pack.name,
      description: `${pack.about} Abilities: ${members.map((m) => m.name).join(', ')}.`,
      tools: members.map((member) => ({ ...member, defer_loading: true })),
    });
  }
  if (packed.size < MIN_PACKED) return null;
  const everyday = flat.filter((tool) => !packed.has(tool.name));
  return { tools: [...everyday, ...namespaces, { type: 'tool_search' }], packed };
}

/** One pack's definitions, for a conversation in which it has already been opened. */
export function packDefinition(packName: string, flat: PackedTool[]): unknown | null {
  const pack = PACKS.find((p) => p.name === packName);
  if (!pack) return null;
  const present = new Map(flat.map((tool) => [tool.name, tool]));
  const members = pack.tools.map((name) => present.get(name)).filter((tool): tool is PackedTool => Boolean(tool));
  if (members.length === 0) return null;
  return {
    type: 'namespace',
    name: pack.name,
    description: `${pack.about} Abilities: ${members.map((m) => m.name).join(', ')}.`,
    tools: members.map((member) => ({ ...member, defer_loading: true })),
  };
}
