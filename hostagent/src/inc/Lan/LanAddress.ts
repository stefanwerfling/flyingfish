import {Logger} from '@stefanwerfling/figtree';

/**
 * The native link/address ops the LAN helpers use (netfilter binding, rtnetlink — no `ip`
 * shell-out). Set once at startup; when unavailable the helpers are best-effort no-ops (the
 * binding is a hard dependency of the router — nftables needs it too).
 */
type LanNativeOps = {
    linkSetUp?(dev: string): void;
    addrAdd?(dev: string, address: string, prefixLen: number, replace: boolean): void;
};

let nativeOps: LanNativeOps | null = null;

/**
 * Install the native binding the LAN helpers use (rtnetlink link/addr). Call once at startup.
 * @param ops - the native binding, or null
 */
export function setLanNativeOps(ops: LanNativeOps | null): void {
    nativeOps = ops;
}

/**
 * Bring a link up via the native binding; returns false when unavailable / it threw.
 * @param iface - the interface name
 */
function nativeLinkUp(iface: string): boolean {
    if (!nativeOps?.linkSetUp) {
        return false;
    }

    try {
        nativeOps.linkSetUp(iface);

        return true;
    } catch {
        return false;
    }
}

/**
 * Add an address via the native binding (idempotent in the addon); returns false when
 * unavailable / it threw.
 * @param iface - the interface
 * @param cidr - the address in CIDR form
 */
function nativeAddrAdd(iface: string, cidr: string): boolean {
    if (!nativeOps?.addrAdd) {
        return false;
    }

    const slash = cidr.lastIndexOf('/');
    if (slash < 0) {
        return false;
    }

    const address = cidr.slice(0, slash);
    const prefix = parseInt(cidr.slice(slash + 1), 10);
    if (!Number.isInteger(prefix)) {
        return false;
    }

    try {
        nativeOps.addrAdd(iface, address, prefix, false);

        return true;
    } catch {
        return false;
    }
}

/**
 * Bring a LAN interface administratively up (so its carrier state is meaningful before the
 * reconcile decides whether to configure/serve it). Native rtnetlink; best-effort.
 * @param iface - the interface name
 */
export function ensureLanLinkUp(iface: string): void {
    if (iface === '') {
        return;
    }

    nativeLinkUp(iface);
}

/**
 * Ensure a LAN interface is up and carries its configured static IPv4 address (the LAN
 * gateway / subnet the DHCP clients are routed through). dnsmasq only serves on an interface
 * that already owns an address in the served subnet, and — unlike the WAN interface (udhcpc)
 * — nothing else assigns the LAN address, so the hostagent part sets it here (native, no
 * shell-out). Idempotent (the addon treats EEXIST as success).
 * @param iface - the LAN interface name
 * @param address - the static IPv4 address
 * @param prefix - the IPv4 prefix length
 */
export function ensureLanAddress(iface: string, address: string, prefix: number): void {
    if (iface === '' || address === '' || prefix <= 0) {
        return;
    }

    ensureLanLinkUp(iface);

    if (!nativeAddrAdd(iface, `${address}/${prefix}`)) {
        Logger.getLogger().warn(`Hostagent LAN: could not set ${address}/${prefix} on ${iface} (native binding unavailable)`);
    }
}

/**
 * Add an IPv6 address to a LAN interface, idempotently (native; EEXIST = success).
 * @param iface - the interface
 * @param cidr - the address in CIDR form (e.g. `fd00:50::1/64`, `fe80::1/64`)
 */
function addIpv6(iface: string, cidr: string): void {
    if (!nativeAddrAdd(iface, cidr)) {
        Logger.getLogger().warn(`Hostagent LAN: could not set ${cidr} on ${iface} (native binding unavailable)`);
    }
}

/**
 * Ensure a LAN interface has the IPv6 addressing its mode needs. For `nat66` the LAN uses a
 * private ULA /64 masqueraded to the WAN GUA — nothing else assigns it, so the part sets it
 * here. CRUCIALLY it also ensures a LINK-LOCAL (fe80::) address: Router Advertisements MUST
 * be sourced from a link-local, and the interface's addr_gen_mode may be "none" (no auto
 * link-local was generated), in which case dnsmasq logs RAs it can never put on the wire — so
 * no client ever gets IPv6. fe80::1 is the conventional router link-local (the kernel derives
 * the link scope from the fe80::/10 address, so no explicit scope is needed). `pd` mode routes
 * the delegated prefix via dnsmasq's `constructor:<lan>` and needs no static ULA; `off` does
 * nothing.
 * @param iface - the LAN interface name
 * @param ipv6Mode - off | nat66 | pd
 * @param ula - the ULA gateway address in CIDR form (nat66 only; empty otherwise)
 */
export function ensureLanIpv6(iface: string, ipv6Mode: string, ula: string): void {
    // nat66 and pd-server both give the LAN a static ULA + need a link-local for RA;
    // pd (upstream-delegated) and off do not.
    if (iface === '' || (ipv6Mode !== 'nat66' && ipv6Mode !== 'pd-server') || ula === '') {
        return;
    }

    ensureLanLinkUp(iface);
    addIpv6(iface, 'fe80::1/64');
    addIpv6(iface, ula);
}
