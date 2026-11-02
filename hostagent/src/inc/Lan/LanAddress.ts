import {Logger} from '@stefanwerfling/figtree';
import {execFile} from 'child_process';

/**
 * The native link/address ops the LAN helpers prefer (netfilter binding, rtnetlink — no
 * shell-out). Set once at startup; each helper falls back to `ip` when a method is missing
 * or throws, so an older binding still works.
 */
type LanNativeOps = {
    linkSetUp?(dev: string): void;
    addrAdd?(dev: string, address: string, prefixLen: number, replace: boolean): void;
};

let nativeOps: LanNativeOps | null = null;

/**
 * Install the native binding the LAN helpers use (rtnetlink link/addr). Call once at startup;
 * pass null (or omit) to keep the `ip` shell-out path.
 * @param ops - the native binding, or null
 */
export function setLanNativeOps(ops: LanNativeOps | null): void {
    nativeOps = ops;
}

/**
 * Run `ip <args>` and resolve with its exit status + stderr (never rejects).
 * @param args - the `ip` command arguments
 */
function runIp(args: string[]): Promise<{ok: boolean; stderr: string;}> {
    return new Promise((resolve): void => {
        execFile('ip', args, (error, _stdout, stderr): void => {
            resolve({ok: !error, stderr: stderr ?? ''});
        });
    });
}

/**
 * Bring a link up via the native binding; returns false when unavailable / it threw (→ the
 * caller falls back to `ip`).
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
 * unavailable / it threw (→ the caller falls back to `ip`).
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
 * Ensure a LAN interface is up and carries its configured static IPv4 address (the LAN
 * gateway / subnet the DHCP clients are routed through). dnsmasq only serves on an
 * interface that already owns an address in the served subnet, and — unlike the WAN
 * interface (udhcpc) — nothing else assigns the LAN address, so the hostagent part sets
 * it here. Idempotent: an "already assigned" error (EEXIST) is treated as success.
 * @param iface - the LAN interface name
 * @param address - the static IPv4 address
 * @param prefix - the IPv4 prefix length
 */
/**
 * Bring a LAN interface administratively up (so its carrier state is meaningful before the
 * reconcile decides whether to configure/serve it). Best-effort.
 * @param iface - the interface name
 */
export async function ensureLanLinkUp(iface: string): Promise<void> {
    if (iface === '') {
        return;
    }

    if (!nativeLinkUp(iface)) {
        await runIp(['link', 'set', 'dev', iface, 'up']);
    }
}

export async function ensureLanAddress(iface: string, address: string, prefix: number): Promise<void> {
    if (iface === '' || address === '' || prefix <= 0) {
        return;
    }

    await ensureLanLinkUp(iface);

    if (nativeAddrAdd(iface, `${address}/${prefix}`)) {
        return;
    }

    const result = await runIp(['addr', 'add', `${address}/${prefix}`, 'dev', iface]);

    // Idempotent: both iproute2 ("File exists") and the netlink-style ("Address already
    // assigned") messages mean the address is already present — treat as success.
    if (!result.ok && !(/File exists|already assigned/iu).test(result.stderr)) {
        Logger.getLogger().warn(`Hostagent LAN: could not set ${address}/${prefix} on ${iface}: ${result.stderr.trim()}`);
    }
}

/**
 * Add an IPv6 address to a LAN interface, idempotently (EEXIST / "already assigned" =
 * success).
 * @param iface - the interface
 * @param cidr - the address in CIDR form (e.g. `fd00:50::1/64`, `fe80::1/64`)
 * @param extraArgs - extra `ip -6 addr add` args (e.g. `['scope','link']`)
 */
async function addIpv6(iface: string, cidr: string, extraArgs: string[] = []): Promise<void> {
    // The kernel derives the scope from the address (fe80::/10 → link), so the native add
    // needs no explicit `scope link` — the `extraArgs` only matter for the `ip` fallback.
    if (nativeAddrAdd(iface, cidr)) {
        return;
    }

    const result = await runIp(['-6', 'addr', 'add', cidr, 'dev', iface, ...extraArgs]);

    if (!result.ok && !(/File exists|already assigned/iu).test(result.stderr)) {
        Logger.getLogger().warn(`Hostagent LAN: could not set ${cidr} on ${iface}: ${result.stderr.trim()}`);
    }
}

/**
 * Ensure a LAN interface has the IPv6 addressing its mode needs. For `nat66` the LAN uses
 * a private ULA /64 masqueraded to the WAN GUA — nothing else assigns it, so the part sets
 * it here. CRUCIALLY it also ensures a LINK-LOCAL (fe80::) address: Router Advertisements
 * MUST be sourced from a link-local, and the interface's addr_gen_mode may be "none" (no
 * auto link-local was generated), in which case dnsmasq logs RAs it can never put on the
 * wire — so no client ever gets IPv6. fe80::1 is the conventional router link-local (the
 * same one upstream ISP routers hand out). `pd` mode routes the delegated prefix via
 * dnsmasq's `constructor:<lan>` and needs no static ULA; `off` does nothing.
 * @param iface - the LAN interface name
 * @param ipv6Mode - off | nat66 | pd
 * @param ula - the ULA gateway address in CIDR form (nat66 only; empty otherwise)
 */
export async function ensureLanIpv6(iface: string, ipv6Mode: string, ula: string): Promise<void> {
    // nat66 and pd-server both give the LAN a static ULA + need a link-local for RA;
    // pd (upstream-delegated) and off do not.
    if (iface === '' || (ipv6Mode !== 'nat66' && ipv6Mode !== 'pd-server') || ula === '') {
        return;
    }

    await ensureLanLinkUp(iface);
    await addIpv6(iface, 'fe80::1/64', ['scope', 'link']);
    await addIpv6(iface, ula);
}
