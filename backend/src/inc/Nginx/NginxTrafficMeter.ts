/**
 * NginxTrafficMeter
 *
 * A lightweight, in-memory per-domain request-rate counter fed from the nginx access-log
 * UDP stream (see {@link NginxAccessLog}). Unlike {@link NginxAccessLogSink} — which is
 * rate-capped + lossy because it writes every line to the DB — this only COUNTS, so it can
 * see every delivered line cheaply (O(1) per request) and give a real req/s per vhost.
 *
 * Safety:
 * - Bounded memory: at most {@link MAX_DOMAINS} vhosts, each a fixed `WINDOW`-second ring
 *   buffer of counts. A new vhost beyond the cap is ignored (counted as overflow).
 * - Non-blocking: `record()` is O(1); a single 1s timer (unref'd) advances the ring.
 * - Approximate under extreme load only in that the kernel may drop UDP packets — the same
 *   bound nginx's fire-and-forget logging already has; it never back-pressures nginx.
 */
export class NginxTrafficMeter {

    private static _instance: NginxTrafficMeter | null = null;

    /**
     * Seconds of history kept per vhost (ring-buffer length).
     */
    public static readonly WINDOW = 60;

    /**
     * Max distinct vhosts tracked (memory bound). Excess vhosts are ignored.
     */
    public static readonly MAX_DOMAINS = 512;

    /**
     * Matches the `"vhost":"…"` field in the JSON access-log line, cheaply (no JSON.parse).
     */
    private static readonly VHOST_RE = /"vhost":"([^"]*)"/u;

    private readonly _buckets: Map<string, Int32Array> = new Map();

    private _cursor = 0;

    private _timer: NodeJS.Timeout | null = null;

    /**
     * Get the singleton (and start its 1s ring-advance timer on first use).
     */
    public static getInstance(): NginxTrafficMeter {
        if (NginxTrafficMeter._instance === null) {
            NginxTrafficMeter._instance = new NginxTrafficMeter();
        }

        return NginxTrafficMeter._instance;
    }

    /**
     * Constructor — starts the per-second ring-advance timer (unref'd: never keeps the
     * process alive).
     */
    public constructor() {
        this._timer = setInterval((): void => {
            this._cursor = (this._cursor + 1) % NginxTrafficMeter.WINDOW;

            // Zero the newly-current bucket for every vhost so it counts the fresh second.
            for (const ring of this._buckets.values()) {
                ring[this._cursor] = 0;
            }
        }, 1000);
        this._timer.unref();
    }

    /**
     * Count one request for a vhost. Hot path — O(1).
     * @param vhost - the requested domain ($host)
     */
    public record(vhost: string): void {
        if (vhost === '' || vhost === '-') {
            return;
        }

        let ring = this._buckets.get(vhost);

        if (ring === undefined) {
            if (this._buckets.size >= NginxTrafficMeter.MAX_DOMAINS) {
                return;
            }

            ring = new Int32Array(NginxTrafficMeter.WINDOW);
            this._buckets.set(vhost, ring);
        }

        ring[this._cursor]++;
    }

    /**
     * Extract the vhost from a raw JSON access-log line and count it. Tolerant: a line
     * without a `vhost` field is ignored.
     * @param line - the raw access-log line
     */
    public offerLine(line: string): void {
        const match = NginxTrafficMeter.VHOST_RE.exec(line);

        if (match !== null) {
            this.record(match[1]);
        }
    }

    /**
     * A per-vhost snapshot: the last `spark` seconds of counts (oldest→newest) and the
     * recent req/s (average over the last `avgSeconds` completed seconds).
     * @param spark - how many trailing seconds to return for the sparkline
     * @param avgSeconds - how many trailing seconds to average for req/s
     */
    public snapshot(spark: number = 30, avgSeconds: number = 10): {domain: string; reqPerSec: number; spark: number[];}[] {
        const out: {domain: string; reqPerSec: number; spark: number[];}[] = [];
        const window = NginxTrafficMeter.WINDOW;
        const sparkLen = Math.min(spark, window);
        const avgLen = Math.min(avgSeconds, window);

        for (const [domain, ring] of this._buckets) {
            // Read oldest→newest ending at the previous (completed) second, skipping the
            // current in-progress bucket so the rate isn't understated.
            const series: number[] = [];
            let total = 0;

            for (let i = sparkLen; i >= 1; i--) {
                const idx = (this._cursor - i + window) % window;
                series.push(ring[idx]);
            }

            for (let i = 1; i <= avgLen; i++) {
                const idx = (this._cursor - i + window) % window;
                total += ring[idx];
            }

            const reqPerSec = Math.round((total / avgLen) * 10) / 10;

            // Skip vhosts that have gone fully idle across the whole window (keeps the list tidy).
            if (reqPerSec === 0 && series.every((value) => value === 0)) {
                continue;
            }

            out.push({domain: domain, reqPerSec: reqPerSec, spark: series});
        }

        return out;
    }

}
