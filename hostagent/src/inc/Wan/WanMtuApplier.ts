import {Logger} from '@stefanwerfling/figtree';
import {execFile} from 'child_process';

/**
 * The hard MTU bounds the applier clamps to: 1280 is the IPv6 minimum link MTU (RFC 8200),
 * 1500 is standard Ethernet. A detected/configured MTU outside this range is clamped in.
 */
export const MTU_MIN = 1280;
export const MTU_MAX = 1500;

/**
 * The ICMP/IPv4 overhead subtracted from an MTU to get a `ping` payload size: 20-byte IPv4
 * header + 8-byte ICMP header. A DF ping of payload `mtu - 28` probes exactly whether a
 * packet of `mtu` bytes fits the path.
 */
const PING_OVERHEAD = 28;

/**
 * Default anchors probed for the path MTU — a packet to a public host traverses the whole
 * uplink (incl. a PPPoE constriction beyond the router), so this measures the REAL PMTU, not
 * just the local link. Several in case one filters ICMP / is unreachable.
 */
const DEFAULT_ANCHORS = ['1.1.1.1', '8.8.8.8', '9.9.9.9'];

/**
 * A single DF-probe predicate: does a packet of `mtu` bytes reach the anchor without
 * fragmentation? Injectable so the binary search is unit-testable without real I/O.
 */
export type MtuProbe = (mtu: number) => Promise<boolean>;

/**
 * Binary-search the largest MTU in `[lo, hi]` that still passes the DF `probe` (the path
 * MTU). Pure control flow (the probe does the I/O). Returns 0 when even `lo` fails — i.e.
 * the probe is unreliable (ICMP filtered / anchor down), so the caller must NOT shrink the
 * link blindly. Assumes `probe` is monotonic (if `m` fails, every larger size fails too).
 * @param probe - the DF-probe predicate
 * @param lo - the smallest MTU to consider (known-safe floor)
 * @param hi - the largest MTU to consider
 */
export const findMaxMtu = async(probe: MtuProbe, lo: number = MTU_MIN, hi: number = MTU_MAX): Promise<number> => {
    // The floor must pass; if it does not, the path/ICMP is unreliable — signal "unknown".
    if (!await probe(lo)) {
        return 0;
    }

    let low = lo;
    let high = hi;

    while (low < high) {
        // Bias the midpoint up so the loop makes progress and converges on the largest pass.
        const mid = Math.ceil((low + high) / 2);

        // eslint-disable-next-line no-await-in-loop -- a binary search is inherently sequential
        if (await probe(mid)) {
            low = mid;
        } else {
            high = mid - 1;
        }
    }

    return low;
};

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
     * The anchors to DF-probe in auto mode.
     */
    private readonly _anchors: string[];

    /**
     * Runs one DF ping; injectable for tests. Resolves true when a `mtu`-byte packet reaches
     * the anchor without fragmentation.
     */
    private readonly _probe: MtuProbe;

    /**
     * The WAN interface the cached auto-detection belongs to (re-probe when it changes).
     */
    private _detectedIface = '';

    /**
     * The last auto-detected path MTU for `_detectedIface` (0 = not yet / probe failed).
     */
    private _detectedMtu = 0;

    /**
     * @param probe - optional DF-probe implementation (defaults to a real `ping -M do`)
     * @param anchors - optional anchor host list (defaults to public resolvers)
     */
    public constructor(probe?: MtuProbe, anchors: string[] = DEFAULT_ANCHORS) {
        this._anchors = anchors;
        this._probe = probe ?? ((mtu): Promise<boolean> => this._pingDf(mtu));
    }

    /**
     * Apply the WAN interface's MTU. `configuredMtu > 0` is a manual override (clamped to
     * [1280, 1500]); `0` means auto — probe the path MTU once per interface and apply it.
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
            : await this._autoDetect(wanInterface);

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
     * Auto-detect the path MTU for the WAN interface, caching per interface so the (several
     * pings) probe runs only on first sight / an interface change. Returns 0 when the probe
     * is inconclusive (so the caller leaves the link untouched).
     * @param wanInterface - the WAN interface name
     */
    private async _autoDetect(wanInterface: string): Promise<number> {
        if (this._detectedIface === wanInterface && this._detectedMtu > 0) {
            return this._detectedMtu;
        }

        const detected = await findMaxMtu(this._probe);

        if (detected > 0) {
            this._detectedIface = wanInterface;
            this._detectedMtu = detected;
            Logger.getLogger().info(`Hostagent WAN: auto-detected path MTU ${detected} on ${wanInterface}`);
        }

        return detected;
    }

    /**
     * Real DF-probe: send one `ping -M do -s <mtu-28>` to the first reachable anchor. True
     * when it replies (the `mtu`-byte packet fits the path). Tries anchors in order so a
     * single ICMP-filtering host does not poison the result.
     * @param mtu - the MTU candidate to probe
     */
    private _pingDf(mtu: number): Promise<boolean> {
        const payload = String(mtu - PING_OVERHEAD);

        const tryAnchor = (index: number): Promise<boolean> => new Promise((resolve): void => {
            if (index >= this._anchors.length) {
                resolve(false);

                return;
            }

            execFile('ping', ['-c', '1', '-W', '1', '-M', 'do', '-s', payload, this._anchors[index]], (error): void => {
                if (!error) {
                    resolve(true);

                    return;
                }

                // This anchor did not answer at this size — try the next one.
                tryAnchor(index + 1).then(resolve).catch((): void => resolve(false));
            });
        });

        return tryAnchor(0);
    }

}
