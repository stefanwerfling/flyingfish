import {Registry as RegistryAPI} from '../Api/Registry.js';

/**
 * Canonical ids a FlyingFish part registers under in the Hub registry (see
 * schemas/src/Hub/*CapabilityManifest.ts). The sidebar maps each section to the part
 * that actually implements it, so a section is only shown when its part is present.
 */
export type PartId = 'backend' | 'nginx' | 'dns' | 'ddns' | 'ssh' | 'pki' | 'cluster' | 'hostagent';

/**
 * The ids of the parts registered on THIS node, loaded once at boot. `null` means the
 * registry could not be read — in that case the sidebar degrades to showing everything
 * rather than hiding working features.
 */
let cached: Set<string> | null = null;

/**
 * One-time load guard (mirrors SystemMode.loadNodeConfig).
 */
let loaded = false;

/**
 * Load this node's registered parts once and cache their ids, so the sidebar can be
 * built synchronously. A part counts as present if it is registered at all (any status):
 * a module the admin never deployed never registers, so its section stays hidden, while a
 * momentarily-offline part keeps its section rather than vanishing mid-session.
 */
export const loadRegisteredParts = async(): Promise<void> => {
    if (loaded) {
        return;
    }

    loaded = true;

    try {
        const response = await RegistryAPI.getParts();
        cached = new Set(response.list.map((part) => part.id));
    } catch {
        // registry unavailable — keep null so hasPart() shows everything
        cached = null;
    }
};

/**
 * Whether a part is registered on this node. Returns true when the registry could not be
 * loaded (cached === null) so the sidebar never hides a feature because of a failed fetch.
 * @param id - the part id to check
 */
export const hasPart = (id: PartId): boolean => {
    if (cached === null) {
        return true;
    }

    return cached.has(id);
};