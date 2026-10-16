import {ContentCol, ContentColSize, LeftNavbarLink, SwitchTimer} from 'bambooo';
import {Vts} from 'vts';
import {Dashboard as DashboardApi} from '../Api/Dashboard.js';
import {Domain as DomainAPI} from '../Api/Domain.js';
import {UnauthorizedError} from '../Api/Error/UnauthorizedError.js';
import {Log as LogAPI} from '../Api/Log.js';
import {Registry as RegistryAPI} from '../Api/Registry.js';
import {Route as RouteAPI} from '../Api/Route.js';
import {Router as RouterAPI} from '../Api/Router.js';
import {DashRate, DashService, DashWidgets} from '../Components/DashWidgets.js';
import {UtilRedirect} from '../Utils/UtilRedirect.js';
import {BasePage} from './BasePage.js';
import {DashboardIpBlacklistModal} from './Dashboard/DashboardIpBlacklistModal.js';

/**
 * Dashboard — the node/cluster overview, rebuilt in the Router-page design language
 * from composable {@link DashWidgets}: a KPI strip, a service-health row, a live WAN
 * throughput chart, a mesh mini-map, and tunnel / activity / threat / reverse-proxy
 * panels. Every figure is wired to a real endpoint; where a metric has no source yet
 * (host CPU/RAM/disk) the widget states that honestly rather than inventing numbers.
 */
export class Dashboard extends BasePage {

    /**
     * name
     * @protected
     */
    protected override _name: string = 'dashboard';

    /**
     * Auto-refresh switch (navbar).
     * @protected
     */
    protected _updateSwitch: SwitchTimer;

    /**
     * IP blacklist detail dialog (opened from the threats panel).
     * @protected
     */
    protected _ipBlacklistDialog: DashboardIpBlacklistModal;

    /**
     * The grid the widgets are (re)drawn into each refresh.
     * @protected
     */
    protected _grid: JQuery | null = null;

    /**
     * Rolling WAN throughput rate buffer (B/s), oldest → newest, for the chart. Built
     * in-session by differencing the cumulative interface counters between refreshes.
     * @protected
     */
    protected _rateBuffer: DashRate[] = [];

    /**
     * Previous cumulative WAN byte counters + timestamp, for the rate delta.
     * @protected
     */
    protected _prevBytes: {rx: number; tx: number; t: number;} | null = null;

    /**
     * Max rate samples kept in the chart buffer.
     * @protected
     */
    protected static readonly RATE_BUFFER_MAX = 40;

    /**
     * constructor
     */
    public constructor() {
        super();

        this.setTitle('Dashboard');

        this._ipBlacklistDialog = new DashboardIpBlacklistModal(
            this._wrapper.getContentWrapper().getContent()
        );

        const switchNav = new LeftNavbarLink(this._wrapper.getNavbar().getLeftNavbar(), '', null);
        this._updateSwitch = new SwitchTimer(switchNav.getAElement(), 'autoUpdate', 10, 'Update');
        this._updateSwitch.setEnable(true);
    }

    /**
     * loadContent
     */
    public override async loadContent(): Promise<void> {
        const content = this._wrapper.getContentWrapper().getContent();
        const col = new ContentCol(content, ContentColSize.col12);
        const page = jQuery('<div class="ffd"></div>').appendTo(jQuery(col.getElement()));
        this._grid = jQuery('<div class="ffd-grid"></div>').appendTo(page);

        this._onLoadTable = async(): Promise<void> => {
            await this._refresh();
        };

        this._onLoadTable();

        this._updateSwitch.setTimeoutFn(async() => {
            try {
                if (!Vts.isNull(this._onLoadTable)) {
                    this._onLoadTable();
                }
            } catch (e) {
                if (e instanceof UnauthorizedError) {
                    UtilRedirect.toLogin();
                }
            }
        });
    }

    /**
     * Fetch every widget's data (each best-effort, independent) and redraw the grid.
     * @protected
     */
    protected async _refresh(): Promise<void> {
        if (this._grid === null) {
            return;
        }

        const [info, nodes, routes, parts, routeList, domainList, logs, overview] = await Promise.all([
            DashboardApi.getInfo().catch(() => null),
            RegistryAPI.getClusterNodes().catch(() => null),
            RegistryAPI.getClusterRoutes().catch(() => null),
            RegistryAPI.getParts().catch(() => null),
            RouteAPI.getRoutes().catch(() => null),
            DomainAPI.getDomains().catch(() => null),
            LogAPI.query({limit: 6}).catch(() => null),
            RouterAPI.getOverview().catch(() => null)
        ]);

        this._pushRate(overview);

        const grid = this._grid;
        grid.empty();

        this._drawKpis(grid, info, nodes, routes, routeList);
        this._drawServiceHealth(grid, parts);
        this._drawThroughput(grid);
        this._drawResources(grid, info);
        this._drawMesh(grid, nodes);
        this._drawTunnels(grid, routes, nodes);
        this._drawActivity(grid, logs);
        this._drawThreats(grid, info);
        this._drawReverseProxy(grid, routeList, domainList);
    }

    /**
     * KPI strip: public IP, nodes online, active tunnels, live throughput, blocks, routes.
     * @protected
     */
    protected _drawKpis(grid: JQuery, info: any, nodes: any, routes: any, routeList: any): void {
        const strip = jQuery('<div class="ffd-kpis"></div>').appendTo(grid);

        const publicIp = info?.public_ip ?? '—';
        DashWidgets.kpi(strip, {label: 'Public IP', value: publicIp, mono: true, icon: '🌐', sub: info?.public_ip_blacklisted ? 'blacklisted' : 'IPv4 · WAN', subKind: info?.public_ip_blacklisted ? 'down' : 'flat'});

        const online = nodes ? nodes.list.filter((n: any) => n.online).length : 0;
        const total = nodes ? nodes.list.length : 0;
        DashWidgets.kpi(strip, {label: 'Nodes online', value: total === 0 ? '—' : `${online} / ${total}`, icon: '🖥️', sub: total === 0 ? 'standalone' : 'clustered', subKind: online === total && total > 0 ? 'up' : 'flat'});

        const tunnels = routes ? routes.list.length : 0;
        DashWidgets.kpi(strip, {label: 'Active tunnels', value: `${tunnels}`, icon: '🚇', sub: tunnels === 0 ? 'none' : 'L4 · Mesh'});

        const rate = this._rateBuffer.length > 0 ? this._rateBuffer[this._rateBuffer.length - 1].rx : 0;
        DashWidgets.kpi(strip, {label: 'Throughput ↓', value: DashWidgets.bytesShort(rate), unit: 'B/s', icon: '📉', spark: this._rateBuffer.map((r) => r.rx)});

        const blocks = info?.ipblock_count ?? 0;
        DashWidgets.kpi(strip, {label: 'Blocks', value: `${blocks}`, icon: '🛡️', sub: blocks > 0 ? 'blocked IPs' : 'none', subKind: blocks > 0 ? 'down' : 'flat'});

        const routeCount = routeList ? routeList.list.reduce((a: number, d: any) => a + (d.streams?.length ?? 0) + (d.https?.length ?? 0), 0) : 0;
        DashWidgets.kpi(strip, {label: 'Routen', value: `${routeCount}`, icon: '🧩', sub: 'Reverse Proxy'});
    }

    /**
     * Service-health strip from the Hub parts registry (online/degraded/offline).
     * @protected
     */
    protected _drawServiceHealth(grid: JQuery, parts: any): void {
        const bd = DashWidgets.card(grid, 12, 'Services · Health');

        if (!parts || parts.list.length === 0) {
            DashWidgets.empty(bd, 'No services registered (parts registry empty).');

            return;
        }

        const stateMap: Record<string, DashService['state']> = {online: 'ok', degraded: 'warn', offline: 'down'};
        const services: DashService[] = parts.list.map((p: any) => ({
            name: p.name ?? p.id,
            state: stateMap[p.status] ?? 'idle',
            meta: Array.isArray(p.capabilities) && p.capabilities.length > 0 ? p.capabilities[0] : p.status
        }));

        DashWidgets.serviceStrip(bd, services);
    }

    /**
     * Live WAN throughput chart (rx/tx) from the in-session rate buffer.
     * @protected
     */
    protected _drawThroughput(grid: JQuery): void {
        const bd = DashWidgets.card(grid, 8, 'WAN throughput · live', 'Network →');

        if (this._rateBuffer.length < 2) {
            DashWidgets.empty(bd, 'Collecting metrics … the chart fills in with each refresh.');

            return;
        }

        jQuery(DashWidgets.throughputChart(this._rateBuffer)).appendTo(bd);
        const legend = jQuery('<div class="ffd-legend"></div>').appendTo(bd);
        legend.append('<span class="k"><span class="ln" style="background:var(--accent)"></span> Received (rx)</span>');
        legend.append('<span class="k"><span class="ln" style="background:var(--v6)"></span> Sent (tx)</span>');
        legend.append('<span class="k ffd-note" style="margin-left:auto">B/s · shared axis · session history</span>');
    }

    /**
     * Host / resources panel. CPU/RAM/disk have no endpoint yet — stated honestly;
     * the real host facts (interface, network, gateway) from HostInfoStore are shown instead.
     * @protected
     */
    protected _drawResources(grid: JQuery, info: any): void {
        const bd = DashWidgets.card(grid, 4, 'Host');
        const host = info?.host ?? null;
        const m = host?.metrics ?? null;

        if (m) {
            const tone = (pct: number, warn: number, danger: number): '' | 'warn' | 'danger' => pct >= danger ? 'danger' : pct >= warn ? 'warn' : '';
            DashWidgets.meter(bd, 'CPU', `${m.cpuPercent} %`, m.cpuPercent, tone(m.cpuPercent, 65, 85));

            const memPct = m.memTotal > 0 ? Math.round((m.memUsed / m.memTotal) * 100) : 0;
            DashWidgets.meter(bd, 'RAM', `${DashWidgets.bytesShort(m.memUsed)}/${DashWidgets.bytesShort(m.memTotal)}`, memPct, tone(memPct, 70, 88));

            if (m.diskTotal !== undefined && m.diskTotal > 0) {
                const diskPct = Math.round(((m.diskUsed ?? 0) / m.diskTotal) * 100);
                DashWidgets.meter(bd, 'Disk', `${diskPct} %`, diskPct, tone(diskPct, 78, 92));
            }

            DashWidgets.meter(bd, 'Load', m.load1.toFixed(2), Math.min(100, m.load1 * 25), '');

            if (m.tempC !== undefined) {
                DashWidgets.meter(bd, 'Temp', `${m.tempC} °C`, Math.min(100, m.tempC), tone(m.tempC, 65, 80));
            }

            const days = Math.floor(m.uptimeSec / 86400);
            const hours = Math.floor((m.uptimeSec % 86400) / 3600);
            jQuery('<div class="ffd-note" style="margin-top:8px"></div>').text(`Uptime: ${days} d ${hours} h`).appendTo(bd);
        }

        if (host) {
            const dl = jQuery(`<dl style="display:grid;grid-template-columns:auto 1fr;gap:6px 12px;font-size:12.5px;margin:${m ? '10px 0 0' : '0'};${m ? 'padding-top:10px;border-top:1px dashed var(--line)' : ''}"></dl>`).appendTo(bd);
            const kv = (k: string, v: string): void => {
                jQuery('<dt style="color:var(--faint)"></dt>').text(k).appendTo(dl);
                jQuery('<dd style="margin:0;text-align:right;font-family:var(--mono)"></dd>').text(v).appendTo(dl);
            };
            kv('Interface', host.interface);
            kv('Gateway', host.gateway);
        } else if (m === null) {
            DashWidgets.empty(bd, 'Host info unavailable (hostagent not reporting yet).');
        }
    }

    /**
     * Mesh mini-map from the cluster roster (self at centre, peers around).
     * @protected
     */
    protected _drawMesh(grid: JQuery, nodes: any): void {
        const bd = DashWidgets.card(grid, 5, 'Mesh', 'Topology →');

        if (!nodes || nodes.list.length === 0) {
            DashWidgets.empty(bd, 'No cluster — this node runs standalone.');

            return;
        }

        const label = (n: any): string => n.host || n.commonName || n.nodeUid.slice(0, 8);
        const self = nodes.list.find((n: any) => n.nodeUid === nodes.selfNodeUid);
        const peers = nodes.list.filter((n: any) => n.nodeUid !== nodes.selfNodeUid)
            .map((n: any) => ({label: label(n), online: n.online}));

        jQuery(DashWidgets.meshMini(self ? label(self) : 'this node', peers)).appendTo(bd);
    }

    /**
     * Tunnel rule rows from the cluster-wide L4 route set.
     * @protected
     */
    protected _drawTunnels(grid: JQuery, routes: any, nodes: any): void {
        const bd = DashWidgets.card(grid, 7, 'Tunnels', 'All →');

        if (!routes || routes.list.length === 0) {
            DashWidgets.empty(bd, 'No tunnels. Set FLYINGFISH_CLUSTER_TUNNELS on a datapath node.');

            return;
        }

        const nameOf = (uid: string): string => {
            if (uid === '*') {
                return 'all';
            }

            const n = nodes?.list.find((x: any) => x.nodeUid === uid);

            return n ? (n.host || n.commonName || uid.slice(0, 8)) : uid.slice(0, 8);
        };

        const list = DashWidgets.rowList(bd);

        for (const r of routes.list) {
            const row = jQuery('<div class="ffd-row"></div>').appendTo(list);
            jQuery('<span class="ffd-led ok"></span>').appendTo(row);
            const map = jQuery('<span class="mono"></span>').appendTo(row);
            jQuery('<b></b>').text(nameOf(r.ingressNodeUid)).appendTo(map);
            jQuery('<span></span>').text(` :${r.listenPort} `).appendTo(map);
            jQuery('<span class="ffd-arrow">→</span>').appendTo(map);
            jQuery('<span></span>').text(` ${nameOf(r.egressNodeUid)} `).appendTo(map);
            jQuery('<span class="ffd-arrow">→</span>').appendTo(map);
            jQuery('<span class="ffd-dst"></span>').text(` ${r.targetHost}:${r.targetPort}`).appendTo(map);

            if (r.proxyProtocol === true) {
                jQuery('<span class="ffd-pill teal" style="margin-left:8px">PROXY v2</span>').appendTo(row);
            }

            jQuery(`<span class="ffd-pill flat" style="margin-left:6px">${(r.proto ?? 'tcp').toUpperCase()}</span>`).appendTo(row);
        }
    }

    /**
     * Recent activity from the Log-Center.
     * @protected
     */
    protected _drawActivity(grid: JQuery, logs: any): void {
        const bd = DashWidgets.card(grid, 7, 'Activity · Log Center', 'All logs →');

        if (!logs || !logs.items || logs.items.length === 0) {
            DashWidgets.empty(bd, 'No log entries.');

            return;
        }

        const levelLed: Record<string, string> = {error: 'down', warn: 'warn', warning: 'warn', info: 'ok', debug: 'idle', silly: 'idle'};
        const list = DashWidgets.rowList(bd);

        for (const it of logs.items) {
            const row = jQuery('<div class="ffd-row"></div>').appendTo(list);
            jQuery(`<span class="ffd-led ${levelLed[String(it.level).toLowerCase()] ?? 'idle'}"></span>`).appendTo(row);
            jQuery('<span></span>').text(it.message).appendTo(row);
            jQuery('<span class="grow"></span>').appendTo(row);
            jQuery('<span class="ffd-muted mono"></span>').text(new Date(it.ts).toLocaleTimeString()).appendTo(row);
        }
    }

    /**
     * Threats / IP-blacklist: block count + recent blocked IPs.
     * @protected
     */
    protected _drawThreats(grid: JQuery, info: any): void {
        const bd = DashWidgets.card(grid, 5, 'Threats · IP-Blacklist', 'Details →');

        const counts = jQuery('<div class="ffd-counts"></div>').appendTo(bd);
        const c1 = jQuery('<div></div>').appendTo(counts);
        jQuery('<div class="n" style="color:var(--danger)"></div>').text(`${info?.ipblock_count ?? 0}`).appendTo(c1);
        jQuery('<div class="l">blocked</div>').appendTo(c1);

        if (info?.public_ip_blacklisted) {
            jQuery('<span class="ffd-pill danger" style="margin-left:auto;align-self:center">own IP listed</span>').appendTo(counts);
        } else {
            jQuery('<span class="ffd-pill ok" style="margin-left:auto;align-self:center">IP clean</span>').appendTo(counts);
        }

        const blocks = info?.ipblocks ?? [];

        if (blocks.length === 0) {
            DashWidgets.empty(bd, 'No recent blocks.');

            return;
        }

        const list = DashWidgets.rowList(bd);

        for (const b of blocks.slice(0, 4)) {
            const row = jQuery('<div class="ffd-row"></div>').appendTo(list);
            jQuery('<span class="ffd-led down"></span>').appendTo(row);
            jQuery('<span class="mono"></span>').text(b.ip).appendTo(row);
            jQuery('<span class="grow"></span>').appendTo(row);
            jQuery('<span class="ffd-muted mono"></span>').text(new Date(b.last_block * 1000).toLocaleDateString()).appendTo(row);
        }
    }

    /**
     * Reverse-proxy summary: route / domain / JWT counts + the domain list.
     * @protected
     */
    protected _drawReverseProxy(grid: JQuery, routeList: any, domainList: any): void {
        const bd = DashWidgets.card(grid, 12, 'Reverse Proxy', 'Routes →');

        const routeCount = routeList ? routeList.list.reduce((a: number, d: any) => a + (d.streams?.length ?? 0) + (d.https?.length ?? 0), 0) : 0;
        const domainCount = domainList ? domainList.list.length : 0;
        let jwtCount = 0;

        if (routeList) {
            for (const d of routeList.list) {
                for (const h of d.https ?? []) {
                    for (const loc of h.locations ?? []) {
                        if (loc.jwt_auth_enable === true) {
                            jwtCount += 1;
                        }
                    }
                }
            }
        }

        const counts = jQuery('<div class="ffd-counts"></div>').appendTo(bd);
        const mk = (n: number, l: string): void => {
            const c = jQuery('<div></div>').appendTo(counts);
            jQuery('<div class="n"></div>').text(`${n}`).appendTo(c);
            jQuery('<div class="l"></div>').text(l).appendTo(c);
        };
        mk(routeCount, 'Routen');
        mk(domainCount, 'Domains');
        mk(jwtCount, 'mit JWT');

        if (domainList && domainList.list.length > 0) {
            jQuery('<div class="ffd-eyebrow" style="margin-bottom:6px">Domains</div>').appendTo(bd);
            const wrap = jQuery('<div style="display:flex;flex-wrap:wrap;gap:6px"></div>').appendTo(bd);

            for (const d of domainList.list.slice(0, 12)) {
                jQuery('<span class="ffd-pill flat"></span>').text(d.name).appendTo(wrap);
            }
        }
    }

    /**
     * Push a WAN throughput rate sample derived from the router overview's cumulative
     * byte counters (summed across interfaces), differenced against the previous poll.
     * @param overview - the router overview response (or null when unavailable)
     * @protected
     */
    protected _pushRate(overview: any): void {
        if (!overview || !Array.isArray(overview.availableInterfaces)) {
            return;
        }

        let rx = 0;
        let tx = 0;

        for (const iface of overview.availableInterfaces) {
            rx += iface.rxBytes ?? 0;
            tx += iface.txBytes ?? 0;
        }

        const now = Date.now();

        if (this._prevBytes !== null) {
            const dt = (now - this._prevBytes.t) / 1000;

            if (dt > 0) {
                this._rateBuffer.push({
                    rx: Math.max(0, (rx - this._prevBytes.rx) / dt),
                    tx: Math.max(0, (tx - this._prevBytes.tx) / dt)
                });

                while (this._rateBuffer.length > Dashboard.RATE_BUFFER_MAX) {
                    this._rateBuffer.shift();
                }
            }
        }

        this._prevBytes = {rx: rx, tx: tx, t: now};
    }

    /**
     * unloadContent
     */
    public override async unloadContent(): Promise<void> {
        super.unloadContent();
        this._updateSwitch.setEnable(false);
    }

}
