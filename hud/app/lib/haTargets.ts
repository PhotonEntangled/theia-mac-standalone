// Home Assistant name → entity id, shared by the voice tool in the app and the
// speaker sessions run by the server.
// The voice model often sends the words the user said ("Light 1", "the lights")
// in entity_id. Home Assistant only accepts ids like switch.light_1, so resolve
// against the live entity list before calling a service.

export interface HaStateEntity {
  entity_id: string;
  state: string;
  attributes: {
    friendly_name?: string;
    unit_of_measurement?: string;
    source_list?: string[];
  };
}

export const HA_ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

export const CONTROLLABLE_DOMAINS = new Set([
  'light', 'switch', 'fan', 'climate', 'cover', 'media_player', 'lock',
  'vacuum', 'scene', 'script', 'input_boolean', 'button', 'number', 'humidifier',
]);

function normalizeDeviceQuery(raw: string): string {
  let n = raw
    .toLowerCase()
    .replace(/[_./-]+/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  let prev = '';
  while (n !== prev) {
    prev = n;
    n = n.replace(/^(?:the|a|an|my|all)\s+/, '');
  }
  return n;
}

function stemDeviceToken(token: string): string {
  if (token === 'lights') return 'light';
  if (token === 'fans') return 'fan';
  return token;
}

function isAllLightsQuery(raw: string): boolean {
  const n = normalizeDeviceQuery(raw);
  return n === 'light' || n === 'lights';
}

function entityLabels(entity: HaStateEntity): { name: string; objectId: string } {
  return {
    name: normalizeDeviceQuery(entity.attributes.friendly_name ?? ''),
    objectId: normalizeDeviceQuery(entity.entity_id.split('.').slice(1).join(' ')),
  };
}

/** Real light entities, plus smart plugs whose name contains "light". */
function isLightLike(entity: HaStateEntity): boolean {
  if (entity.entity_id.startsWith('light.')) return true;
  if (!entity.entity_id.startsWith('switch.')) return false;
  const { name, objectId } = entityLabels(entity);
  return name.includes('light') || objectId.includes('light');
}

function scoreEntity(entity: HaStateEntity, queryRaw: string): number {
  const q = normalizeDeviceQuery(queryRaw);
  if (q.length < 2) return 0;
  if (entity.entity_id.toLowerCase() === queryRaw.trim().toLowerCase()) return 100;
  const { name, objectId } = entityLabels(entity);
  const labels = [name, objectId].filter(Boolean);
  if (labels.some((label) => label === q)) return 90;
  if (labels.some((label) => q.endsWith(` ${label}`) || label.endsWith(` ${q}`))) return 80;
  const qt = q.split(' ').filter(Boolean).map(stemDeviceToken);
  const bag = new Set(
    `${name} ${objectId}`.split(' ').filter(Boolean).map(stemDeviceToken),
  );
  if (qt.length > 0 && qt.every((token) => bag.has(token))) return 75;
  if (labels.some((label) => label.includes(q))) return 60;
  return 0;
}

function bestNameMatches(pool: HaStateEntity[], queries: string[]): HaStateEntity[] {
  const ranked = pool
    .map((entity) => ({
      entity,
      score: Math.max(...queries.map((query) => scoreEntity(entity, query))),
    }))
    .filter((row) => row.score >= 60);
  if (!ranked.length) return [];
  const top = Math.max(...ranked.map((row) => row.score));
  const winners = ranked.filter((row) => row.score === top).map((row) => row.entity);
  if (top < 75 && winners.length > 8) return [];
  return winners.filter((entity) => CONTROLLABLE_DOMAINS.has(entity.entity_id.split('.')[0]));
}

export function resolveHaTargets(
  states: HaStateEntity[],
  entityId?: string,
  friendlyName?: string,
  domain?: string,
): HaStateEntity[] {
  const exactRaw = entityId?.trim() ?? '';
  if (exactRaw && HA_ENTITY_ID.test(exactRaw.toLowerCase())) {
    const hit = states.find((entity) => entity.entity_id.toLowerCase() === exactRaw.toLowerCase());
    if (hit) return [hit];
  }

  const seen = new Set<string>();
  const queries = [friendlyName, exactRaw]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim())
    .filter((value) => {
      const key = value.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  const specific = queries.filter((query) => !isAllLightsQuery(query));
  const domainLower = domain?.trim().toLowerCase() ?? '';

  if (specific.length === 0 && (queries.some(isAllLightsQuery) || domainLower === 'light')) {
    return states.filter(isLightLike);
  }
  if (specific.length === 0 && domainLower) {
    return states.filter((entity) => entity.entity_id.startsWith(`${domainLower}.`));
  }
  if (specific.length === 0) return [];

  const pool = domainLower === 'light'
    ? states.filter(isLightLike)
    : domainLower
      ? states.filter((entity) => entity.entity_id.startsWith(`${domainLower}.`))
      : states;

  const matches = bestNameMatches(pool, specific);
  if (matches.length > 0 || !domainLower) return matches;
  return bestNameMatches(states, specific);
}
