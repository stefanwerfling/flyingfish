import {UserInfo} from 'flyingfish_schemas';

/**
 * The superadmin wildcard permission key — it satisfies any right check
 * (mirrors RBAC_PERMISSION_WILDCARD on the backend).
 */
const WILDCARD = '*';

/**
 * The logged-in user's effective global permission keys, or null when unknown (an older
 * backend did not send them). Null means fail-open: the sidebar shows everything rather
 * than hiding features because the rights could not be read.
 */
let rights: string[] | null = null;

/**
 * Whether the user is a superadmin (holds the `*` wildcard / the `root` role).
 */
let isRoot = false;

/**
 * Record the current user's rights from the user-info response, for the sidebar to gate on.
 * @param info - the user-info payload (or null if unavailable)
 */
export const setUserRights = (info: UserInfo | null): void => {
    if (info && Array.isArray(info.rights)) {
        rights = info.rights;
        isRoot = info.role === 'root' || info.rights.includes(WILDCARD);
    } else {
        rights = null;
        isRoot = false;
    }
};

/**
 * Whether the user holds a right. Mirrors the backend hierarchy: the `*` wildcard (or the
 * root role) satisfies anything, and holding a parent key (e.g. `domain`) grants its
 * children (e.g. `domain.read`). An undefined key means "no right required" (always true),
 * and unknown rights (older backend) fail open to visible.
 * @param key - the permission key required, or undefined for no gate
 */
export const hasRight = (key?: string): boolean => {
    if (key === undefined) {
        return true;
    }

    if (rights === null) {
        return true;
    }

    if (isRoot || rights.includes(WILDCARD)) {
        return true;
    }

    if (rights.includes(key)) {
        return true;
    }

    return rights.includes(key.split('.')[0]);
};