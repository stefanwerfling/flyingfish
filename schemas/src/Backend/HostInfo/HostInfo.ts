import {ExtractSchemaResultType, Vts} from 'vts';

/**
 * Host resource metrics (CPU/RAM/disk/load/temp/uptime), collected by the hostagent
 * part from the host's /proc + /sys (+ a read-only host-fs mount for disk). Optional
 * fields are absent when the source is unavailable (e.g. no thermal zone, no hostfs).
 */
export const SchemaHostInfoMetrics = Vts.object({
    cpuPercent: Vts.number(),
    memUsed: Vts.number(),
    memTotal: Vts.number(),
    diskUsed: Vts.optional(Vts.number()),
    diskTotal: Vts.optional(Vts.number()),
    load1: Vts.number(),
    tempC: Vts.optional(Vts.number()),
    uptimeSec: Vts.number()
});

/**
 * HostInfoMetrics
 */
export type HostInfoMetrics = ExtractSchemaResultType<typeof SchemaHostInfoMetrics>;

/**
 * HostInfo — the host/gateway facts the hostagent part reports (default-route host IP
 * + gateway + MAC + interface/network), plus optional live resource metrics.
 */
export const SchemaHostInfo = Vts.object({
    gatewaymac: Vts.string(),
    network: Vts.string(),
    gateway: Vts.string(),
    interface: Vts.string(),
    hostip: Vts.string(),
    metrics: Vts.optional(SchemaHostInfoMetrics)
});

/**
 * HostInfo
 */
export type HostInfo = ExtractSchemaResultType<typeof SchemaHostInfo>;
