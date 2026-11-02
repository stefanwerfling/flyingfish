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
    /** Set a link's MTU (rtnetlink — replaces `ip link set mtu`). Optional. */
    linkSetMtu?(dev: string, mtu: number): void;
    /** The link's current MTU, or 0 if not found (replaces `ip link show`). Optional. */
    linkGetMtu?(dev: string): number;
    /** Bring a link up (replaces `ip link set up`). Optional. */
    linkSetUp?(dev: string): void;
    /** Add an address idempotently (replaces `ip addr add`). Optional. */
    addrAdd?(dev: string, address: string, prefixLen: number, replace: boolean): void;
    /** Delete an address idempotently (replaces `ip addr del`). Optional. */
    addrDel?(dev: string, address: string, prefixLen: number): void;
    /** List an interface's addresses with the deprecated flag (replaces `ip addr show`). Optional. */
    addrList?(dev: string): NetfilterNativeAddr[];
    /**
     * Probe the node's default-route facts via a real FIB lookup + neighbour table (replaces
     * `ip route get 1` + `ip neigh show`). Null when no default route resolves. Optional.
     */
    hostRouteProbe?(): NetfilterNativeHostRoute | null;
    /** List an interface's neighbour table (replaces `ip neigh show dev`). Optional. */
    neighList?(dev: string): NetfilterNativeNeigh[];
    /**
     * Start/restart the native IPv6 Router Advertisement sender on an interface (takes RA over
     * from dnsmasq). `routerLifetime` must exceed the prefix lifetimes (enforced in the addon).
     * Optional — older builds lack it.
     */
    raStart?(
        iface: string,
        prefix: string,
        prefixLen: number,
        routerLifetime: number,
        prefixValid: number,
        prefixPreferred: number,
        mtu: number,
        sourceMac: string,
        otherConfig: boolean,
        intervalSec: number
    ): void;
    /** Stop the native RA sender on an interface (no-op if none). Optional. */
    raStop?(iface: string): void;
};

/** One neighbour-table entry, as the native binding reports it. */
export type NetfilterNativeNeigh = {
    address: string;
    /** Link-layer (MAC) address, lowercase `aa:bb:..` (empty if none). */
    lladdr: string;
};

/** The node's default-route facts, as the native binding reports them. */
export type NetfilterNativeHostRoute = {
    network: string;
    gateway: string;
    interface: string;
    hostip: string;
    gatewaymac: string;
};

/** One address on an interface, as the native binding reports it. */
export type NetfilterNativeAddr = {
    address: string;
    prefixLen: number;
    /** `inet` (IPv4) or `inet6` (IPv6). */
    family: string;
    /** The address is deprecated (IFA_F_DEPRECATED / preferred_lft 0) — a black-holed prefix. */
    deprecated: boolean;
};

/** Load the native binding, or `null` if it is unavailable (loaded defensively). */
export function loadNetfilterBinding(): NetfilterNativeBinding | null;
