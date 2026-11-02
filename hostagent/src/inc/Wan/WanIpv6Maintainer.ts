import {Logger} from '@stefanwerfling/figtree';
import {execFile} from 'child_process';

/**
 * One global IPv6 address found on the WAN interface, as parsed from `ip -o -6 addr`.
 */
export type WanGlobalV6Address = {

    /**
     * The address without its prefix length (e.g. `2003:fc:5f24:d035:6ad6:7402:698:fa87`).
     */
    address: string;

    /**
     * The prefix length (normally 64 for a SLAAC GUA).
     */
    prefixLen: number;

    /**
     * The /64 network the address lives in — the first four hextets as written
     * (e.g. `2003:fc:5f24:d035`). Used to detect ISP prefix rotations.
     */
    prefix64: string;

    /**
     * Whether the kernel has DEPRECATED the address (`preferred_lft 0`). A deprecated GUA is
     * a leftover of a previous ISP prefix: the upstream no longer routes it, so it is a
     * black hole for any NAT66 traffic masqueraded to it.
     */
    deprecated: boolean;
};

/**
 * Run `ip <args>` capturing stdout; never rejects (resolves with ok=false on error).
 * @param args - the `ip` command arguments
 */
function runIpOut(args: string[]): Promise<{ok: boolean; stdout: string; stderr: string;}> {
    return new Promise((resolve): void => {
        execFile('ip', args, (error, stdout, stderr): void => {
            resolve({ok: !error, stdout: stdout ?? '', stderr: stderr ?? ''});
        });
    });
}

/**
 * Parse the output of `ip -o -6 addr show dev <wan> scope global` into the WAN's global
 * IPv6 addresses. ULA (`fc00::/7`) and link-local (`fe80::/10`) are skipped — only
 * globally-routable unicast (`2000::/3`) GUAs are returned, since those are the ones the
 * upstream ISP delegates and rotates. Pure (no I/O) so it is unit-testable.
 * @param output - raw stdout of the `ip -o -6 addr` command
 */
export function parseWanGlobalV6(output: string): WanGlobalV6Address[] {
    const result: WanGlobalV6Address[] = [];

    for (const line of output.split('\n')) {
        const match = (/inet6\s+([0-9a-fA-F:]+)\/(\d+)/u).exec(line);

        if (match === null) {
            continue;
        }

        const address = match[1].toLowerCase();
        const prefixLen = parseInt(match[2], 10);

        // Only touch globally-routable unicast (2000::/3). Skip ULA (fc00::/7 → fc/fd) and
        // anything else, so the LAN ULA / link-locals are never affected.
        if (!(/^[23][0-9a-f]{3}:/u).test(address)) {
            continue;
        }

        result.push({
            address: address,
            prefixLen: prefixLen,
            prefix64: address.split(':', 4).join(':'),
            deprecated: (/\bdeprecated\b/u).test(line)
        });
    }

    return result;
}

/**
 * Keeps the router's WAN IPv6 addressing healthy across ISP prefix rotations (Pi-router
 * epic — NAT66 stability).
 *
 * Dynamic-prefix ISPs (e.g. Telekom's daily forced reconnect) hand the WAN a NEW global
 * /64 and stop routing the old one — but the kernel keeps the OLD (now `deprecated`)
 * address on the interface for its full `valid_lft` (up to a week). That leaves the WAN
 * littered with black-hole prefixes, and any still-open NAT66 flow stays pinned in
 * conntrack to the dead old source address → LAN clients lose IPv6 until the entry ages
 * out. That is the intermittent "IPv6 works, then gone, then works" symptom.
 *
 * Each reconcile this part removes every deprecated global GUA from the WAN with
 * `ip -6 addr del`. Removing a masqueraded source address makes the kernel's
 * `nf_nat_masquerade` inet6 notifier purge exactly the conntrack entries that were NAT'd
 * to it — so pinned flows immediately re-NAT to the current, routable prefix instead of
 * hanging. Net effect: a prefix rotation becomes a sub-reconcile blip instead of a
 * minutes-long outage. Idempotent and self-healing: if NetworkManager re-adds a prefix
 * that is genuinely still advertised it simply stays (not deprecated); only dead ones go.
 */
/**
 * The native address ops this maintainer prefers (netfilter binding, rtnetlink — no
 * shell-out); each falls back to `ip` when a method is missing or throws.
 */
export type WanIpv6NativeOps = {
    addrList?(dev: string): Array<{address: string; prefixLen: number; family: string; deprecated: boolean;}>;
    addrDel?(dev: string, address: string, prefixLen: number): void;
};

export class WanIpv6Maintainer {

    /**
     * Native address ops (null = use the `ip` shell-out path).
     */
    private readonly _native: WanIpv6NativeOps | null;

    /**
     * The last-seen preferred (non-deprecated) WAN /64 prefix, to log rotations exactly once.
     */
    private _lastPreferredPrefix = '';

    /**
     * The last set of removed addresses (sorted, joined) — so the recurring GC of the SAME
     * deprecated prefixes (NetworkManager re-adds them from the still-advertised RA each cycle)
     * is logged ONCE, not every reconcile. A genuinely new rotation (different set) logs again.
     */
    private _lastRemovedKey = '';

    /**
     * @param native - native address ops (rtnetlink); null/omitted uses the `ip` shell-out
     */
    public constructor(native: WanIpv6NativeOps | null = null) {
        this._native = native;
    }

    /**
     * List the WAN's global-unicast IPv6 addresses, preferring the native binding
     * (`addrList`) and falling back to `ip -6 addr show`. Only globally-routable unicast
     * (2000::/3) is returned — ULA / link-local are skipped (same filter as
     * {@link parseWanGlobalV6}), since those are what the ISP delegates and rotates.
     * @param wanInterface - the WAN interface name
     */
    private async _listGlobalV6(wanInterface: string): Promise<WanGlobalV6Address[] | null> {
        if (this._native?.addrList) {
            try {
                return this._native.addrList(wanInterface)
                    .filter((addr) => addr.family === 'inet6' && (/^[23][0-9a-f]{3}:/u).test(addr.address.toLowerCase()))
                    .map((addr) => ({
                        address: addr.address.toLowerCase(),
                        prefixLen: addr.prefixLen,
                        prefix64: addr.address.toLowerCase().split(':', 4).join(':'),
                        deprecated: addr.deprecated
                    }));
            } catch {
                // fall through to the `ip` path
            }
        }

        const show = await runIpOut(['-o', '-6', 'addr', 'show', 'dev', wanInterface, 'scope', 'global']);

        return show.ok ? parseWanGlobalV6(show.stdout) : null;
    }

    /**
     * Delete a WAN IPv6 address, preferring the native binding (`addrDel`, idempotent) and
     * falling back to `ip -6 addr del`. Returns whether it was removed (false = already gone
     * or a real error, logged on the `ip` path).
     * @param wanInterface - the WAN interface
     * @param address - the address (without prefix)
     * @param prefixLen - the prefix length
     */
    private async _delGlobalV6(wanInterface: string, address: string, prefixLen: number): Promise<boolean> {
        if (this._native?.addrDel) {
            try {
                this._native.addrDel(wanInterface, address, prefixLen);

                return true;
            } catch {
                // fall through to the `ip` path
            }
        }

        const del = await runIpOut(['-6', 'addr', 'del', `${address}/${prefixLen}`, 'dev', wanInterface]);

        if (!del.ok && !(/Cannot assign|not exist/iu).test(del.stderr)) {
            Logger.getLogger().warn(`Hostagent WAN: could not remove stale IPv6 ${address}/${prefixLen} on ${wanInterface}: ${del.stderr.trim()}`);

            return false;
        }

        return del.ok;
    }

    /**
     * Reconcile the WAN interface's global IPv6 addressing: drop deprecated (black-hole)
     * prefixes and log an ISP prefix rotation when the preferred prefix changes.
     * @param wanInterface - the WAN (uplink) interface name; empty = nothing to do
     */
    public async reconcile(wanInterface: string): Promise<void> {
        if (wanInterface === '') {
            return;
        }

        const addresses = await this._listGlobalV6(wanInterface);

        if (addresses === null) {
            return;
        }

        const removed: string[] = [];

        for (const addr of addresses) {
            if (!addr.deprecated) {
                continue;
            }

            // eslint-disable-next-line no-await-in-loop -- few addresses, sequential del is fine
            if (await this._delGlobalV6(wanInterface, addr.address, addr.prefixLen)) {
                removed.push(`${addr.address}/${addr.prefixLen}`);
            }
        }

        // Log a GC only when the removed set CHANGES — the upstream keeps advertising the old
        // prefixes, so NetworkManager re-adds them every RA and we remove them every reconcile;
        // logging that each tick would flood the Log-Center with identical lines.
        const removedKey = [...removed].sort().join(',');

        // Only remember (and gate on) NON-empty removals. The upstream keeps re-advertising
        // the old prefixes, so they flap: a cycle that removes them alternates with one that
        // finds none left. If an empty cycle reset the key to '', the next non-empty cycle
        // would re-log the IDENTICAL set — exactly the per-tick flood we want to avoid. So an
        // empty cycle leaves the key untouched; the same set is logged once until it changes.
        if (removed.length > 0) {
            if (removedKey !== this._lastRemovedKey) {
                Logger.getLogger().info(
                    `Hostagent WAN: removed ${removed.length} stale (deprecated) IPv6 prefix(es) on ` +
                    `${wanInterface} [${removed.join(', ')}] — kernel purges their masqueraded conntrack entries`
                );
            }

            this._lastRemovedKey = removedKey;
        }

        // Detect an ISP prefix rotation: the current preferred (non-deprecated) /64 changed.
        const preferred = addresses.filter((addr) => !addr.deprecated);
        const currentPrefix = preferred.length > 0 ? preferred[0].prefix64 : '';

        if (currentPrefix !== '') {
            if (this._lastPreferredPrefix !== '' && this._lastPreferredPrefix !== currentPrefix) {
                Logger.getLogger().info(
                    `Hostagent WAN: IPv6 prefix rotated ${this._lastPreferredPrefix}::/64 → ` +
                    `${currentPrefix}::/64 on ${wanInterface} (ISP reconnect) — NAT66 now masquerades to the new prefix`
                );
            }

            this._lastPreferredPrefix = currentPrefix;
        }
    }

}
