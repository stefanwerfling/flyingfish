import {Logger} from '@stefanwerfling/figtree';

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
 * Read/set a link's MTU over the native netfilter binding (`linkGetMtu`/`linkSetMtu`,
 * rtnetlink — no `ip` shell-out). Injected so the applier is testable and degrades to a
 * no-op when the binding is unavailable. `getMtu` returns 0 when unknown; `setMtu` returns
 * false on failure.
 */
export type LinkMtuOps = {
    getMtu(dev: string): number;
    setMtu(dev: string, mtu: number): boolean;
};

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
 * path MTU once per WAN interface and applies the result. Idempotent: it only sets the MTU
 * when the NIC's current value differs, and only re-probes when the WAN interface changes.
 * All link I/O goes through the injected native binding (no shell-out); with no binding the
 * whole applier is a safe no-op.
 */
export class WanMtuApplier {

    /**
     * Detect the path MTU in auto mode (native ICMP probe in production; 0 = inconclusive).
     */
    private readonly _detect: MtuDetector;

    /**
     * Native link MTU get/set (no-op defaults when the binding is unavailable).
     */
    private readonly _link: LinkMtuOps;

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
     * @param link - native link MTU ops (defaults to a no-op when no binding is available)
     */
    public constructor(
        detect: MtuDetector = (): number => 0,
        link: LinkMtuOps = {getMtu: (): number => 0, setMtu: (): boolean => false}
    ) {
        this._detect = detect;
        this._link = link;
    }

    /**
     * Apply the WAN interface's MTU. `configuredMtu > 0` is a manual override (clamped to
     * [1280, 1500]); `0` means auto — detect the path MTU once per interface and apply it.
     * No-op when the interface is empty, when auto-detection is inconclusive, or when the
     * NIC already has the target MTU.
     * @param wanInterface - the WAN (uplink) interface name
     * @param configuredMtu - the configured MTU (0 = auto)
     */
    public reconcile(wanInterface: string, configuredMtu: number): void {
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

        const current = this._link.getMtu(wanInterface);

        // getMtu 0 = couldn't read (no binding / iface gone) → do nothing rather than guess.
        if (current === 0 || current === target) {
            return;
        }

        if (this._link.setMtu(wanInterface, target)) {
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
