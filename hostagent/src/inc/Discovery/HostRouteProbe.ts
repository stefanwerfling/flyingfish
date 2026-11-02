import {HostInfo} from 'flyingfish_schemas';

/**
 * The native host-route probe (netfilter binding: a real RTM_GETROUTE FIB lookup + the
 * neighbour table — no shell-out). Optional so a build without it simply reports nothing.
 */
export type HostRouteNativeOps = {
    hostRouteProbe?(): HostInfo | null | undefined;
};

/**
 * HostRouteProbe — discovers this node's default-route facts on the host (hostagent runs
 * `network_mode: host` + NET_ADMIN): the host IP, default gateway + its interface, and the
 * gateway's MAC from the neighbour table. Uses the native binding (a real FIB lookup, the
 * equivalent of `ip route get 1` + `ip neigh show` — no `ip` shell-out). Replaces the former
 * standalone HostInfoStore container.
 */
export class HostRouteProbe {

    /**
     * Probe the host route + gateway MAC via the native binding. Returns null when no default
     * route resolves or the binding is unavailable.
     * @param native - the native binding (rtnetlink FIB lookup)
     */
    public static probe(native?: HostRouteNativeOps | null): HostInfo | null {
        if (!native?.hostRouteProbe) {
            return null;
        }

        try {
            const info = native.hostRouteProbe();

            // A resolved default route needs at least a gateway + interface.
            if (info && info.gateway !== '' && info.interface !== '') {
                return info;
            }
        } catch {
            // best-effort — no default route / transient failure
        }

        return null;
    }

}
