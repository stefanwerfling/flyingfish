import * as fs from 'fs';
import os from 'os';
import {HostInfoMetrics} from 'flyingfish_schemas';

/**
 * HostMetricsCollector — reads live host resource metrics (CPU %, RAM, disk, load,
 * temperature, uptime) from the host-shared `/proc` + `/sys` and a read-only host-fs
 * mount. The hostagent runs with `network_mode: host`, so `/proc/stat`, `/proc/meminfo`
 * and `/proc/loadavg` already reflect the HOST; disk needs the host root mounted (see
 * `diskPath`, default `/hostfs`). CPU % is a delta between two polls, so the first
 * call after construction returns 0 % until a baseline exists. Every read is defensive
 * — a missing source yields an absent field rather than a throw.
 */
export class HostMetricsCollector {

    /**
     * Previous cumulative CPU jiffies (idle + total) for the %-busy delta.
     * @protected
     */
    protected _prevCpu: {idle: number; total: number;} | null = null;

    /**
     * Read-only host filesystem mount point to measure disk usage against.
     * @protected
     */
    protected readonly _diskPath: string;

    /**
     * @param diskPath - the host-fs mount point (compose: `- /:/hostfs:ro`)
     */
    public constructor(diskPath: string = '/hostfs') {
        this._diskPath = diskPath;
    }

    /**
     * Collect a metrics snapshot. Returns undefined only if even the basic /proc reads
     * fail (then the Host card simply shows no metrics).
     */
    public async collect(): Promise<HostInfoMetrics | undefined> {
        try {
            const mem = this._mem();
            const disk = await this._disk();

            const metrics: HostInfoMetrics = {
                cpuPercent: this._cpuPercent(),
                memUsed: mem.used,
                memTotal: mem.total,
                load1: this._load1(),
                uptimeSec: Math.round(os.uptime())
            };

            const temp = this._temp();

            if (temp !== undefined) {
                metrics.tempC = temp;
            }

            if (disk !== undefined) {
                metrics.diskUsed = disk.used;
                metrics.diskTotal = disk.total;
            }

            return metrics;
        } catch {
            return undefined;
        }
    }

    /**
     * CPU %-busy over the interval since the previous call (0 on the first call).
     * @protected
     */
    protected _cpuPercent(): number {
        const line = fs.readFileSync('/proc/stat', 'utf-8').split('\n')[0];
        const parts = line.trim().split(/\s+/u).slice(1).map((n) => parseInt(n, 10));
        const idle = (parts[3] ?? 0) + (parts[4] ?? 0);
        const total = parts.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
        const prev = this._prevCpu;

        this._prevCpu = {idle: idle, total: total};

        if (prev === null) {
            return 0;
        }

        const totalDelta = total - prev.total;
        const idleDelta = idle - prev.idle;

        if (totalDelta <= 0) {
            return 0;
        }

        return Math.max(0, Math.min(100, Math.round(((totalDelta - idleDelta) / totalDelta) * 100)));
    }

    /**
     * Total + used RAM in bytes (used = total − available).
     * @protected
     */
    protected _mem(): {total: number; used: number;} {
        const info = fs.readFileSync('/proc/meminfo', 'utf-8');
        const read = (key: string): number => {
            const match = new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, 'mu').exec(info);

            return match ? parseInt(match[1], 10) * 1024 : 0;
        };
        const total = read('MemTotal');
        const available = read('MemAvailable');

        return {total: total, used: Math.max(0, total - available)};
    }

    /**
     * The 1-minute load average.
     * @protected
     */
    protected _load1(): number {
        const first = fs.readFileSync('/proc/loadavg', 'utf-8').trim().split(/\s+/u)[0];

        return parseFloat(first) || 0;
    }

    /**
     * CPU package temperature in °C from the first thermal zone, or undefined.
     * @protected
     */
    protected _temp(): number | undefined {
        try {
            const milli = parseInt(fs.readFileSync('/sys/class/thermal/thermal_zone0/temp', 'utf-8').trim(), 10);

            return Number.isFinite(milli) ? Math.round(milli / 1000) : undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * Total + used disk bytes for the host-fs mount, or undefined if it is not mounted.
     * @protected
     */
    protected async _disk(): Promise<{total: number; used: number;} | undefined> {
        try {
            const stat = await fs.promises.statfs(this._diskPath);
            const total = stat.blocks * stat.bsize;
            const free = stat.bavail * stat.bsize;

            return {total: total, used: Math.max(0, total - free)};
        } catch {
            return undefined;
        }
    }

}
