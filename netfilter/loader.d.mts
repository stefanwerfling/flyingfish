/**
 * Typed surface of the native netfilter binding (own-nftables-lib). Programs the host
 * nftables ruleset over netlink + sets the forwarding sysctls. Requires CAP_NET_ADMIN +
 * the host network namespace.
 */

/** One LAN interface + its own NAT settings, as the native binding expects. */
export type NetfilterNativeLan = {name: string; nat44: boolean; ipv6Mode: string;};

/** One inbound rule (port forward / firewall pinhole), as the native binding expects. */
export type NetfilterNativeForward = {
    proto: string;
    family: string;
    wanPort: number;
    wanPortEnd: number;
    targetType: string;
    host: string;
    hostPort: number;
    /** Ingress interface the rule is scoped to; empty = the global WAN / all interfaces. */
    inInterface: string;
};

export type NetfilterNativeBinding = {
    applyRouter(wanInterface: string, lans: NetfilterNativeLan[], forward: boolean, forwards: NetfilterNativeForward[]): void;
    /** IPv6 route management over rtnetlink (optional — older builds may lack it). */
    routeReplaceV6?(dest: string, prefixLen: number, via: string, dev: string): void;
    routeDelV6?(dest: string, prefixLen: number, dev: string): void;
    /**
     * Probe the WAN path MTU with DF ICMP echoes (optional — older builds lack it). Returns
     * the detected MTU, or 0 when inconclusive. Replaces the `ping -M do` shell-out.
     */
    probePathMtu?(targets: string[], lo: number, hi: number, timeoutMs: number): number;
};

/** Load the native binding, or `null` if it is unavailable (loaded defensively). */
export function loadNetfilterBinding(): NetfilterNativeBinding | null;
