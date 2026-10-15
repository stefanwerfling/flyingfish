import {createRequire} from 'module';
import {Logger} from '@stefanwerfling/figtree';

const require = createRequire(import.meta.url);

/**
 * The native netfilter binding (`flyingfish_netfilter`, Rust/rustables): programs the
 * host nftables ruleset over netlink + sets the forwarding sysctls from the resolved
 * router config (Pi-router epic, Phase 2). Requires CAP_NET_ADMIN + the host network
 * namespace.
 */
/**
 * One LAN interface + its own NAT settings, as the native binding expects (per-LAN NAT).
 */
export type NetfilterNativeLan = {name: string; nat44: boolean; ipv6Mode: string;};

/**
 * One inbound rule (port forward / firewall pinhole), as the native binding expects.
 */
export type NetfilterNativeForward = {
    proto: string;
    family: string;
    wanPort: number;
    wanPortEnd: number;
    targetType: string;
    host: string;
    hostPort: number;
    // The ingress interface the rule is scoped to; empty = the global WAN / all interfaces.
    inInterface: string;
};

export type NetfilterNativeBinding = {
    applyRouter(wanInterface: string, lans: NetfilterNativeLan[], forward: boolean, forwards: NetfilterNativeForward[]): void;
    // IPv6 route management over rtnetlink (delegated-PD routes) — optional so an older
    // addon build without these still loads (the caller falls back).
    routeReplaceV6?(dest: string, prefixLen: number, via: string, dev: string): void;
    routeDelV6?(dest: string, prefixLen: number, dev: string): void;
};

/**
 * Loads the optional native netfilter binding. The addon is a native module built for
 * the running platform, so it is an OPTIONAL dependency and loaded defensively: if it
 * is absent or not built, this returns null and the part runs (registers/pulls config)
 * without applying any ruleset, rather than crashing.
 */
export class NftBindingLoader {

    /**
     * Load the native netfilter binding, or null if it is unavailable.
     */
    public static load(): NetfilterNativeBinding | null {
        try {
            const addon = require('flyingfish_netfilter') as Partial<NetfilterNativeBinding>;

            if (typeof addon.applyRouter !== 'function') {
                Logger.getLogger().error('netfilter: flyingfish_netfilter exposes no applyRouter');

                return null;
            }

            return addon as NetfilterNativeBinding;
        } catch (error) {
            Logger.getLogger().error('netfilter: the native binding (flyingfish_netfilter) could not be loaded', error);

            return null;
        }
    }

}