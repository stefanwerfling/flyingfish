import './dashboard.css';

/**
 * DashWidgets — the composable widget toolkit for the FlyingFish dashboard (.ffd
 * design system). Small, reusable builders (KPI stat tile, card shell, service
 * health strip, resource meter, row lists, throughput chart, mesh mini-map, LED /
 * pill primitives) that the {@link Dashboard} page composes into the 12-col grid.
 * All jQuery-built to match the existing frontend; theme-var styled (light/dark).
 */

/**
 * Delta tone for a KPI tile's sub-line.
 */
export type DashDelta = 'up' | 'down' | 'flat';

/**
 * A KPI stat tile's inputs.
 */
export type DashKpiOptions = {
    label: string;
    value: string;
    unit?: string;
    icon?: string;
    mono?: boolean;
    sub?: string;
    subKind?: DashDelta;
    spark?: number[];
};

/**
 * A service-health entry.
 */
export type DashService = {
    name: string;
    state: 'ok' | 'warn' | 'down' | 'idle';
    meta?: string;
};

/**
 * One throughput sample pair (bytes/sec) for the WAN chart.
 */
export type DashRate = {rx: number; tx: number;};

/**
 * DashWidgets
 */
export class DashWidgets {

    /**
     * Minimal HTML escape for untrusted text going into a template string.
     * @param value - raw text
     */
    public static esc(value: string): string {
        return String(value).replace(/[&<>"']/gu, (c) => (
            {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;'}[c] ?? c
        ));
    }

    /**
     * A card shell with an eyebrow title and an optional top-right "more" link.
     * Returns the body mount to append widget content into.
     * @param parent - grid mount
     * @param span - grid column span class suffix (3/4/5/6/7/8/12)
     * @param title - the eyebrow title
     * @param more - optional top-right link text
     */
    public static card(parent: JQuery, span: number, title: string, more?: string): JQuery {
        const card = jQuery(`<div class="ffd-card ffd-c${span}"></div>`).appendTo(parent);
        const hd = jQuery('<div class="hd"></div>').appendTo(card);
        jQuery(`<span class="ffd-eyebrow">${DashWidgets.esc(title)}</span>`).appendTo(hd);

        if (more !== undefined) {
            jQuery(`<span class="more">${DashWidgets.esc(more)}</span>`).appendTo(hd);
        }

        return jQuery('<div class="bd"></div>').appendTo(card);
    }

    /**
     * A KPI stat tile: label, big value (+ unit), optional sub-line (delta) and a
     * tiny sparkline. Appends into the KPI strip.
     * @param parent - the `.ffd-kpis` strip
     * @param options - the tile content
     */
    public static kpi(parent: JQuery, options: DashKpiOptions): void {
        const tile = jQuery('<div class="ffd-kpi"></div>').appendTo(parent);

        if (options.icon !== undefined) {
            jQuery(`<span class="ic">${options.icon}</span>`).appendTo(tile);
        }

        jQuery('<span class="lbl"></span>').text(options.label).appendTo(tile);

        const val = jQuery(`<span class="val${options.mono === true ? ' mono' : ''}"></span>`).appendTo(tile);
        val.text(options.value);

        if (options.unit !== undefined) {
            jQuery('<span class="u"></span>').text(` ${options.unit}`).appendTo(val);
        }

        if (options.spark !== undefined && options.spark.length > 1) {
            jQuery(DashWidgets.sparkline(options.spark)).appendTo(tile);
        }

        if (options.sub !== undefined) {
            jQuery(`<span class="delta ${options.subKind ?? 'flat'}"></span>`).text(options.sub).appendTo(tile);
        }
    }

    /**
     * The service-health strip: one pill per service with a state LED + meta.
     * @param parent - body mount
     * @param services - the services to show
     */
    public static serviceStrip(parent: JQuery, services: DashService[]): void {
        const strip = jQuery('<div class="ffd-svc"></div>').appendTo(parent);

        for (const svc of services) {
            const s = jQuery('<div class="s"></div>').appendTo(strip);
            jQuery(`<span class="ffd-led ${svc.state}"></span>`).appendTo(s);
            jQuery('<span></span>').text(svc.name).appendTo(s);

            if (svc.meta !== undefined) {
                jQuery('<span class="m"></span>').text(svc.meta).appendTo(s);
            }
        }
    }

    /**
     * A resource meter row (magnitude bar with a status tone).
     * @param parent - body mount
     * @param label - the metric name
     * @param text - the formatted value (right-aligned, mono)
     * @param pct - fill percent 0..100
     * @param tone - bar tone ('' = accent, or good/warn/danger)
     */
    public static meter(parent: JQuery, label: string, text: string, pct: number, tone: '' | 'good' | 'warn' | 'danger' = ''): void {
        const m = jQuery('<div class="ffd-meter"></div>').appendTo(parent);
        jQuery('<span class="t"></span>').text(label).appendTo(m);
        const track = jQuery('<span class="ffd-track"></span>').appendTo(m);
        jQuery(`<i class="${tone}"></i>`).css('width', `${Math.max(0, Math.min(100, pct))}%`).appendTo(track);
        jQuery('<span class="n"></span>').text(text).appendTo(m);
    }

    /**
     * An empty-row container to append rows into.
     * @param parent - body mount
     */
    public static rowList(parent: JQuery): JQuery {
        return jQuery('<div class="ffd-rows"></div>').appendTo(parent);
    }

    /**
     * An honest empty-state line.
     * @param parent - body mount
     * @param note - the message
     */
    public static empty(parent: JQuery, note: string): void {
        jQuery('<div class="ffd-empty"></div>').text(note).appendTo(parent);
    }

    /**
     * A tiny sparkline SVG (single series, accent, endpoint dot) for a KPI tile.
     * @param points - the series values (any scale; auto-normalised)
     */
    public static sparkline(points: number[]): string {
        const w = 120;
        const h = 24;
        const max = Math.max(...points, 1);
        const min = Math.min(...points, 0);
        const span = (max - min) || 1;
        const step = w / (points.length - 1);
        const xy = points.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (((v - min) / span) * (h - 4))).toFixed(1)}`);
        const last = xy[xy.length - 1].split(',');

        return `<svg class="ffd-spark" viewBox="0 0 ${w} ${h}" width="100%" height="22" preserveAspectRatio="none" aria-hidden="true">` +
            `<polyline points="${xy.join(' ')}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
            `<circle cx="${last[0]}" cy="${last[1]}" r="2.4" fill="var(--accent)"/></svg>`;
    }

    /**
     * The WAN throughput chart: two series (rx area+line, tx line) on one shared
     * B/s axis — never a dual axis. Legend + direct labels carry identity, so colour
     * is never the only cue. Fed from the in-session rolling rate buffer.
     * @param samples - recent {rx,tx} rate samples (oldest → newest), B/s
     */
    public static throughputChart(samples: DashRate[]): string {
        const w = 640;
        const h = 170;
        const x0 = 40;
        const yTop = 16;
        const yBot = 140;
        const max = Math.max(...samples.map((s) => Math.max(s.rx, s.tx)), 1);
        const step = (w - x0 - 10) / Math.max(1, samples.length - 1);
        const px = (i: number): number => x0 + (i * step);
        const py = (v: number): number => yBot - ((v / max) * (yBot - yTop));

        const pts = (pick: (s: DashRate) => number): string => samples.map((s, i) => `${px(i).toFixed(1)},${py(pick(s)).toFixed(1)}`).join(' ');
        const rxLine = pts((s) => s.rx);
        const txLine = pts((s) => s.tx);
        const area = `M${px(0).toFixed(1)},${yBot} L${rxLine} L${px(samples.length - 1).toFixed(1)},${yBot} Z`;
        const lastRx = samples.length > 0 ? samples[samples.length - 1].rx : 0;
        const lastTx = samples.length > 0 ? samples[samples.length - 1].tx : 0;

        const grid = [yTop, (yTop + yBot) / 2, yBot].map((gy) => `<line x1="${x0}" y1="${gy}" x2="${w - 10}" y2="${gy}" stroke="var(--line)" stroke-width="1"/>`).join('');
        const yLabels =
            `<text x="4" y="${yTop + 4}" font-size="10" fill="var(--faint)" font-family="var(--mono)">${DashWidgets.bytesShort(max)}</text>` +
            `<text x="4" y="${yBot + 4}" font-size="10" fill="var(--faint)" font-family="var(--mono)">0</text>`;

        return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="180" role="img" aria-label="WAN throughput, receive and transmit">` +
            `<defs><linearGradient id="ffdRx" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".26"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>` +
            grid + yLabels +
            `<path d="${area}" fill="url(#ffdRx)"/>` +
            `<polyline points="${rxLine}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>` +
            `<polyline points="${txLine}" fill="none" stroke="var(--v6)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
            `<circle cx="${px(samples.length - 1).toFixed(1)}" cy="${py(lastRx).toFixed(1)}" r="3.4" fill="var(--accent)" stroke="var(--surface)" stroke-width="1.5"/>` +
            `<circle cx="${px(samples.length - 1).toFixed(1)}" cy="${py(lastTx).toFixed(1)}" r="3.2" fill="var(--v6)" stroke="var(--surface)" stroke-width="1.5"/>` +
            '</svg>';
    }

    /**
     * A compact hub-and-spoke mesh SVG: self at centre, peers around it, link colour
     * by online state. Labels are node names.
     * @param selfLabel - this node's label
     * @param peers - peer labels + online flags
     */
    public static meshMini(selfLabel: string, peers: {label: string; online: boolean;}[]): string {
        const w = 420;
        const h = 180;
        const cx = w / 2;
        const cy = 86;
        const r = peers.length <= 1 ? 90 : 110;
        let spokes = '';
        let dots = '';

        peers.forEach((peer, i) => {
            const angle = ((2 * Math.PI * i) / Math.max(1, peers.length)) - (Math.PI / 2);
            const x = cx + (r * Math.cos(angle));
            const y = cy + (r * Math.sin(angle) * 0.62);
            const colour = peer.online ? 'var(--good)' : 'var(--idle)';
            const dash = peer.online ? '' : ' stroke-dasharray="5 4"';
            spokes += `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${colour}" stroke-width="2"${dash}/>`;
            dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7" fill="${colour}"/>` +
                `<text x="${x.toFixed(1)}" y="${(y + 20).toFixed(1)}" text-anchor="middle" font-size="10.5" fill="var(--ink)">${DashWidgets.esc(peer.label)}</text>`;
        });

        const centre = `<circle cx="${cx}" cy="${cy}" r="15" fill="none" stroke="var(--accent)" stroke-width="1.5" opacity=".5"/>` +
            `<circle cx="${cx}" cy="${cy}" r="11" fill="var(--accent)"/>` +
            `<text x="${cx}" y="${cy + 30}" text-anchor="middle" font-size="11" fill="var(--ink)">${DashWidgets.esc(selfLabel)}</text>`;

        return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="160" role="img" aria-label="Cluster mesh topology">${spokes}${dots}${centre}</svg>`;
    }

    /**
     * Format bytes/sec as a short human string (e.g. 1.7M).
     * @param bytes - bytes per second
     */
    public static bytesShort(bytes: number): string {
        if (bytes >= 1e9) {
            return `${(bytes / 1e9).toFixed(1)}G`;
        }

        if (bytes >= 1e6) {
            return `${(bytes / 1e6).toFixed(1)}M`;
        }

        if (bytes >= 1e3) {
            return `${(bytes / 1e3).toFixed(0)}k`;
        }

        return `${Math.round(bytes)}`;
    }

}
