import {Logger} from '@stefanwerfling/figtree';
import {execFile} from 'child_process';

/**
 * The hard MTU bounds the applier clamps to: 1280 is the IPv6 minimum link MTU (RFC 8200),
 * 1500 is standard Ethernet. A detected/configured MTU outside this range is clamped in.
 */
export const MTU_MIN = 1280;
export const MTU_MAX = 1500;

/**
 * Detect the WAN path MTU, or return 0 when it cannot be determined (then the link is left
 * untouched). Injected so the applier is testable and does not hard-depend on the native
 * addon; in production it is backed by the netfilter addon's native ICMP probe
 * (`probePathMtu`), which replaces the old `ping -M do` shell-out.
 */
export type MtuDetector = () => number;

/**
 * Run `ip <args>` capturing stdout; never rejects (resolves ok=false on error).
 * @param args - the `ip` command arguments
 */
function runIp(args: string[]): Promise<{ok: boolean; stdout: string;}> {
    return new Promise((resolve): void => {
        execFile('ip', args, (error, stdout): void => {
            resolve({ok: !error, stdout: stdout ?? ''});
        });
    });
}

/**
 * Parse the current link MTU out of `ip -o link show dev <iface>` output (the `mtu <n>`
 * token). Returns 0 when not found. Pure.
 * @param output - raw stdout of `ip -o link show dev <iface>`
 */
export function parseLinkMtu(output: string): number {
    const match = (/\bmtu\s+(\d+)/u).exec(output);

    return match === null ? 0 : parseInt(match[1], 10);
}

/**
 * Keeps the WAN interface's link MTU correct so the native `rt mtu` MSS clamp matches the
 * real upstream path MTU (Pi-router epic — WAN PMTU fix).
 *
 * The problem: the MSS clamp (`tcp option maxseg size set rt mtu`) derives the MSS from the
 * egress route's MTU — the WAN NIC's MTU. When the uplink has a smaller PMTU than the local
 * link (classic case: a Telekom PPPoE line = 1492, reached over a 1500-MTU Ethernet to the
 * modem/router), the NIC still reports 1500, the clamp sets MSS 1460, and full-size 1500-byte
 * segments are silently black-holed beyond the router — TCP streams stall mid-transfer while
 * small requests work. Setting the WAN NIC's MTU to the real PMTU makes `rt mtu` clamp MSS
 * correctly (1452 for a 1492 path) so clients never emit oversized segments.
 *
 * `reconcile` applies the configured MTU (manual override) or, in auto mode (0), probes the
 * path MTU once per WAN interface and applies the result. Idempotent: it only runs `ip link
 * set` when the NIC's current MTU differs from the target, and only re-probes when the WAN
 * interface changes.
 */
export class WanMtuApplier {

    /**
     * Detect the path MTU in auto mode (native ICMP probe in production; 0 = inconclusive).
     */
    private readonly _detect: MtuDetector;

    /**
     * The WAN interface the cached auto-detection belongs to (re-probe when it changes).
     */
    private _detectedIface = '';

    /**
     * The last auto-detected path MTU for `_detectedIface` (0 = not yet / probe failed).
     */
    private _detectedMtu = 0;

    /**
     * @param detect - path-MTU detector (defaults to "unknown", i.e. no auto-detection)
     */
    public constructor(detect: MtuDetector = (): number => 0) {
        this._detect = detect;
    }

    /**
     * Apply the WAN interface's MTU. `configuredMtu > 0` is a manual override (clamped to
     * [1280, 1500]); `0` means auto — detect the path MTU once per interface and apply it.
     * No-op when the interface is empty, when auto-detection is inconclusive, or when the
     * NIC already has the target MTU.
     * @param wanInterface - the WAN (uplink) interface name
     * @param configuredMtu - the configured MTU (0 = auto)
     */
    public async reconcile(wanInterface: string, configuredMtu: number): Promise<void> {
        if (wanInterface === '') {
            return;
        }

        const target = configuredMtu > 0
            ? Math.min(Math.max(Math.trunc(configuredMtu), MTU_MIN), MTU_MAX)
            : this._autoDetect(wanInterface);

        // 0 = nothing to apply (auto-detect inconclusive): never shrink the link on a guess.
        if (target === 0) {
            return;
        }

        const show = await runIp(['-o', 'link', 'show', 'dev', wanInterface]);

        if (!show.ok) {
            return;
        }

        const current = parseLinkMtu(show.stdout);

        if (current === target) {
            return;
        }

        const set = await runIp(['link', 'set', 'dev', wanInterface, 'mtu', String(target)]);

        if (set.ok) {
            Logger.getLogger().info(
                `Hostagent WAN: set ${wanInterface} MTU ${current} → ${target} ` +
                `(${configuredMtu > 0 ? 'manual override' : 'auto-detected path MTU'}) — MSS clamp now matches the uplink`
            );
        } else {
            Logger.getLogger().warn(`Hostagent WAN: could not set ${wanInterface} MTU to ${target}`);
        }
    }

    /**
     * Auto-detect the path MTU for the WAN interface, caching per interface so the probe runs
     * only on first sight / an interface change. Returns 0 when inconclusive (so the caller
     * leaves the link untouched).
     * @param wanInterface - the WAN interface name
     */
    private _autoDetect(wanInterface: string): number {
        if (this._detectedIface === wanInterface && this._detectedMtu > 0) {
            return this._detectedMtu;
        }

        const detected = this._detect();

        if (detected > 0) {
            this._detectedIface = wanInterface;
            this._detectedMtu = detected;
            Logger.getLogger().info(`Hostagent WAN: auto-detected path MTU ${detected} on ${wanInterface}`);
        }

        return detected;
    }

}
