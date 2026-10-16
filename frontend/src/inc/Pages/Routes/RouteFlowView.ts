import {ButtonMenu, ButtonType, IconFa} from 'bambooo';
import {ListenData, Location, RouteData, RouteHttp, RouteStream, UpStream} from 'flyingfish_schemas';
import {
    NginxLocationDestinationTypes,
    NginxStreamDestinationType,
    NginxStreamSshR
} from '../../Api/Route.js';

/**
 * Callbacks the flow view invokes for the per-domain / per-route actions, so all dialog
 * and delete logic stays in the Routes page.
 */
export type RouteFlowActions = {
    onAddHttp: (domain: RouteData) => void;
    onAddStream: (domain: RouteData) => void;
    onEditHttp: (domain: RouteData, http: RouteHttp) => void;
    onEditStream: (domain: RouteData, stream: RouteStream) => void;
    onDeleteHttp: (domain: RouteData, http: RouteHttp) => void;
    onDeleteStream: (domain: RouteData, stream: RouteStream) => void;
    onCopyDomain: (domain: string) => void;
};

/**
 * Live per-domain request rate (from the nginx access-log traffic meter).
 */
export type RouteTraffic = {reqPerSec: number; spark: number[];};

/**
 * Extra data the view decorates the routes with: live traffic by domain, and TLS
 * certificate days-left by HTTP-route id.
 */
export type RouteFlowExtras = {
    traffic: Map<string, RouteTraffic>;
    certDays: Map<number, number>;
};

/**
 * One resolved node (Entry / Match / Target) in a flow row: an uppercase label + a mono
 * value, optionally styled as a path or rendered as an upstream pool.
 */
type FlowNode = {label: string; value: string; kind?: 'path' | 'entry'; pool?: string[];};

/**
 * A capability chip shown on the right of a flow row.
 */
type FlowChip = {text: string; cls?: string;};

/**
 * RouteFlowView — the flow-oriented Reverse-Proxy routes view (redesign). Each domain is a
 * group; each HTTP location and each L4 stream is a row that reads left→right as the real
 * request path: Entry (public listener + TLS) ▸ Match (host/SNI + path) ▸ Target (upstream,
 * redirect or SSH), with capability chips (auth / JWT / WebSocket / forwarded headers /
 * PROXY protocol). HTTP routes are teal (L7, TLS-terminating, path-matched); streams are
 * indigo (L4, forwarded by SNI/port). Presentation only — actions go through
 * {@link RouteFlowActions}.
 */
export class RouteFlowView {

    /**
     * Collected per-group / per-row records for live search + type filtering.
     * @protected
     */
    protected readonly _groups: {
        el: JQuery;
        name: string;
        empty: boolean;
        rows: {el: JQuery; hay: string; type: 'http' | 'stream'; noTls: boolean;}[];
    }[] = [];

    protected _search: string = '';

    protected _typeFilter: 'all' | 'http' | 'stream' | 'tls' = 'all';

    protected _noResults: JQuery | null = null;

    protected _traffic: Map<string, RouteTraffic> = new Map();

    protected _certDays: Map<number, number> = new Map();

    /**
     * Per-domain sparkline mounts + the Req/s summary tile, kept so a traffic poll can
     * refresh them in place without re-rendering the whole view.
     */
    protected readonly _sparkboxes: Map<string, JQuery> = new Map();

    protected _rpsTile: JQuery | null = null;

    /**
     * A right-pointing connector between two flow nodes.
     * @protected
     */
    protected static _arrow(): string {
        return '<span class="rpf-arrow"><svg width="26" height="10">' +
            '<line x1="0" y1="5" x2="20" y2="5" stroke="currentColor" stroke-width="1.4"/>' +
            '<path d="M18,1 L24,5 L18,9" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></span>';
    }

    /**
     * @param parent - element to render into
     * @param routes - the routes (per domain)
     * @param listenMap - listen id → ListenData, to resolve ports/names
     * @param dnsserverport - the internal DNS server port (labels an upstream as DNS)
     * @param actions - add/edit/delete callbacks
     */
    public constructor(
        parent: JQuery,
        routes: RouteData[],
        listenMap: Map<number, ListenData>,
        dnsserverport: number,
        actions: RouteFlowActions,
        extras?: RouteFlowExtras
    ) {
        this._traffic = extras?.traffic ?? new Map();
        this._certDays = extras?.certDays ?? new Map();

        const root = jQuery('<div class="rpf"></div>').appendTo(parent);

        jQuery('<div class="rpf-sub">How inbound traffic reaches each service — public entry ▸ match ▸ target.</div>').appendTo(root);
        this._renderToolbar(root);
        this._renderStats(root, routes);

        if (routes.length === 0) {
            jQuery('<div class="rpf-empty">No routes yet — add a domain to get started.</div>').appendTo(root);

            return;
        }

        for (const domain of routes) {
            this._renderGroup(root, domain, listenMap, dnsserverport, actions);
        }

        this._noResults = jQuery('<div class="rpf-noresults" style="display:none">No routes match your filter.</div>').appendTo(root);
        this._renderLegend(root);
        this._renderNote(root);
    }

    /**
     * The "how to read a row" explainer under the list.
     * @protected
     */
    protected _renderNote(root: JQuery): void {
        const note = jQuery('<div class="rpf-note"></div>').appendTo(root);
        note.html(
            '<b>Reading a row:</b> left → right is the real request path — <b>Entry</b> (public listener + TLS) ▸ ' +
            '<b>Match</b> (host/SNI + path) ▸ <b>Target</b> (upstream, redirect or SSH). The chips on the right show ' +
            'what a location adds: auth (Basic / JWT), WebSocket upgrade, forwarded headers, PROXY protocol. ' +
            'HTTP routes (teal) terminate TLS and match by path; stream routes (indigo) are raw L4 forwarded by SNI/port.'
        );
    }

    /**
     * The search box + route-type filter. Both filter the rendered groups/rows live.
     * @protected
     */
    protected _renderToolbar(root: JQuery): void {
        const bar = jQuery('<div class="rpf-toolbar"></div>').appendTo(root);

        const search = jQuery('<label class="rpf-search">🔎 <input type="text" spellcheck="false" placeholder="filter domain, path, upstream, :port …"></label>').appendTo(bar);
        const input = search.find('input');
        input.on('input', () => {
            this._search = `${input.val() ?? ''}`.trim().toLowerCase();
            this._applyFilter();
        });

        const seg = jQuery('<div class="rpf-seg"></div>').appendTo(bar);
        const options: {key: 'all' | 'http' | 'stream' | 'tls'; label: string;}[] = [
            {key: 'all', label: 'All'},
            {key: 'http', label: 'HTTP'},
            {key: 'stream', label: 'Stream'},
            {key: 'tls', label: 'TLS issues'}
        ];

        for (const option of options) {
            const button = jQuery(`<button type="button" class="${option.key === 'all' ? 'on' : ''}"></button>`).text(option.label).appendTo(seg);
            button.on('click', () => {
                this._typeFilter = option.key;
                seg.find('button').removeClass('on');
                button.addClass('on');
                this._applyFilter();
            });
        }
    }

    /**
     * Apply the current search text + type filter to the collected groups/rows: hide
     * non-matching rows, hide groups left with nothing, and toggle the no-results note.
     * @protected
     */
    protected _applyFilter(): void {
        let anyVisible = false;

        for (const group of this._groups) {
            const nameMatch = this._search === '' || group.name.toLowerCase().includes(this._search);
            let visibleRows = 0;

            for (const row of group.rows) {
                const typeOk = this._typeFilter === 'all' ||
                    (this._typeFilter === 'http' && row.type === 'http') ||
                    (this._typeFilter === 'stream' && row.type === 'stream') ||
                    (this._typeFilter === 'tls' && row.noTls);
                const textOk = nameMatch || row.hay.includes(this._search);
                const visible = typeOk && textOk;
                row.el.css('display', visible ? '' : 'none');

                if (visible) {
                    visibleRows++;
                }
            }

            // An empty domain (no rows) shows only under the unfiltered default view.
            const groupVisible = group.empty
                ? (this._typeFilter === 'all' && nameMatch)
                : visibleRows > 0;
            group.el.css('display', groupVisible ? '' : 'none');

            if (groupVisible) {
                anyVisible = true;
            }
        }

        this._noResults?.css('display', anyVisible ? 'none' : '');
    }

    /**
     * Summary tiles: domains, HTTP locations, streams, routes without TLS.
     * @protected
     */
    protected _renderStats(root: JQuery, routes: RouteData[]): void {
        let locations = 0;
        let streams = 0;
        let noTls = 0;

        for (const domain of routes) {
            for (const http of domain.https) {
                locations += http.locations.length;

                if (!http.ssl.enable && !domain.domainfix) {
                    noTls++;
                }
            }

            streams += domain.streams.length;
        }

        const strip = jQuery('<div class="rpf-stats"></div>').appendTo(root);
        const tile = (value: string, label: string, tone = ''): JQuery => {
            const el = jQuery(`<div class="rpf-stat ${tone}"></div>`).appendTo(strip);
            jQuery('<div class="v"></div>').text(value).appendTo(el);
            jQuery('<div class="l"></div>').text(label).appendTo(el);

            return el;
        };

        // Certs expiring within 30 days (across all SSL HTTP routes).
        let expiring = 0;

        for (const days of this._certDays.values()) {
            if (days <= 30) {
                expiring++;
            }
        }

        // Live total request rate across all domains.
        let reqPerSec = 0;

        for (const traffic of this._traffic.values()) {
            reqPerSec += traffic.reqPerSec;
        }

        tile(`${routes.length}`, 'Domains');
        tile(`${locations}`, 'HTTP locations', 'accent');
        tile(`${streams}`, 'Streams', 'stream');
        tile(`${noTls}`, 'Without TLS', noTls > 0 ? 'warn' : '');

        if (this._certDays.size > 0) {
            tile(`${expiring}`, 'Cert expiring', expiring > 0 ? 'warn' : '');
        }

        this._rpsTile = tile(RouteFlowView._shortRate(reqPerSec), 'Req / s', reqPerSec > 0 ? 'good' : '');
    }

    /**
     * Fill a sparkbox with the sparkline SVG + req/s label for a domain's traffic (empty
     * when the domain is idle / has no data yet).
     * @protected
     */
    protected static _fillSparkbox(box: JQuery, traffic: RouteTraffic | undefined): void {
        box.empty();

        if (!traffic) {
            return;
        }

        const svg = RouteFlowView._sparkline(traffic.spark);

        if (svg !== '') {
            box.append(svg);
        }

        jQuery('<div class="rpf-rps"></div>').html(`<b>${RouteFlowView._shortRate(traffic.reqPerSec)}</b> req/s`).appendTo(box);
    }

    /**
     * Refresh the per-domain sparklines + the Req/s tile from a fresh traffic snapshot,
     * in place (no full re-render). Called by the Routes page on its traffic poll.
     * @param traffic - domain → traffic
     */
    public updateTraffic(traffic: Map<string, RouteTraffic>): void {
        this._traffic = traffic;
        let total = 0;

        for (const [domain, box] of this._sparkboxes) {
            RouteFlowView._fillSparkbox(box, traffic.get(domain));
        }

        for (const entry of traffic.values()) {
            total += entry.reqPerSec;
        }

        if (this._rpsTile !== null) {
            this._rpsTile.find('.v').text(RouteFlowView._shortRate(total));
            this._rpsTile.toggleClass('good', total > 0);
        }
    }

    /**
     * Compact a request-rate value (e.g. 1240 → "1.2k").
     * @protected
     */
    protected static _shortRate(value: number): string {
        if (value >= 1000) {
            return `${(value / 1000).toFixed(1)}k`;
        }

        return value % 1 === 0 ? `${value}` : value.toFixed(1);
    }

    /**
     * A tiny inline sparkline SVG for a per-second series (teal, emphasized endpoint).
     * @protected
     */
    protected static _sparkline(series: number[]): string {
        const width = 104;
        const height = 24;

        if (series.length < 2 || series.every((value) => value === 0)) {
            return '';
        }

        const max = Math.max(...series, 1);
        const step = width / (series.length - 1);
        const points = series.map((value, index) => {
            const x = Math.round(index * step);
            const y = Math.round(height - 2 - (value / max) * (height - 4));

            return `${x},${y}`;
        });
        const last = points[points.length - 1].split(',');

        return `<svg class="rpf-spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
            `<polyline points="${points.join(' ')}" fill="none" stroke="var(--accent)" stroke-width="1.6"/>` +
            `<circle cx="${last[0]}" cy="${last[1]}" r="2.3" fill="var(--accent)"/></svg>`;
    }

    /**
     * Render one domain group: header (name + TLS/HTTP2/listener chips + add buttons) and
     * the flow rows for its HTTP locations and streams.
     * @protected
     */
    protected _renderGroup(
        root: JQuery,
        domain: RouteData,
        listenMap: Map<number, ListenData>,
        dnsserverport: number,
        actions: RouteFlowActions
    ): void {
        const streamOnly = domain.https.length === 0 && domain.streams.length > 0;
        const group = jQuery(`<div class="rpf-group ${domain.domainfix ? 'fix' : ''}"></div>`).appendTo(root);

        // ---- header ----
        const head = jQuery('<div class="rpf-ghead"></div>').appendTo(group);
        jQuery(`<div class="rpf-reach ${streamOnly ? 'stream' : ''}" title="${streamOnly ? 'L4 stream' : 'Public'}">${streamOnly ? '🔀' : '🌐'}</div>`).appendTo(head);

        const dn = jQuery('<div class="rpf-dn"></div>').appendTo(head);
        const name = jQuery('<div class="rpf-name"></div>').appendTo(dn);
        jQuery('<span></span>').text(domain.domainfix ? 'default route' : domain.domainname).appendTo(name);

        const meta = jQuery('<div class="rpf-meta"></div>').appendTo(dn);
        this._domainMeta(meta, domain);

        const right = jQuery('<div class="rpf-right"></div>').appendTo(head);

        // Live traffic: sparkline + req/s (from the access-log meter). The box is always
        // present (even when idle) so a traffic poll can fill it in place.
        if (!domain.domainfix) {
            const spark = jQuery('<div class="rpf-sparkbox"></div>').appendTo(right);
            this._sparkboxes.set(domain.domainname, spark);
            RouteFlowView._fillSparkbox(spark, this._traffic.get(domain.domainname));
        }

        if (!domain.domainfix) {
            jQuery(`<button class="rpf-add" type="button"><i class="${IconFa.add}"></i>HTTP</button>`)
                .appendTo(right).on('click', () => actions.onAddHttp(domain));
            jQuery(`<button class="rpf-add" type="button"><i class="${IconFa.add}"></i>Stream</button>`)
                .appendTo(right).on('click', () => actions.onAddStream(domain));
        }

        const anyNoTls = domain.https.some((http) => !http.ssl.enable);
        const expiringSoon = domain.https.some((http) => {
            const days = this._certDays.get(http.id);

            return days !== undefined && days <= 14;
        });
        jQuery(`<span class="rpf-led ${domain.domainfix ? 'ok' : anyNoTls ? 'bad' : expiringSoon ? 'warn' : 'ok'}"></span>`).appendTo(right);

        if (!domain.domainfix) {
            RouteFlowView._domainMenu(right, domain.domainname, actions);
        }

        // ---- flows ----
        const flows = jQuery('<div class="rpf-flows"></div>').appendTo(group);
        const rows: {el: JQuery; hay: string; type: 'http' | 'stream'; noTls: boolean;}[] = [];

        for (const http of domain.https) {
            for (const location of http.locations) {
                rows.push(this._httpFlow(flows, domain, http, location, actions));
            }

            // An HTTP route with no locations is still worth showing (misconfig hint).
            if (http.locations.length === 0) {
                rows.push(this._httpFlow(flows, domain, http, null, actions));
            }
        }

        for (const stream of domain.streams) {
            rows.push(this._streamFlow(flows, domain, stream, listenMap, dnsserverport, actions));
        }

        if (rows.length === 0) {
            jQuery('<div class="rpf-emptyrow">No routes on this domain yet.</div>').appendTo(flows);
        }

        this._groups.push({
            el: group,
            name: domain.domainfix ? `default route ${domain.domainname}` : domain.domainname,
            empty: rows.length === 0,
            rows: rows
        });
    }

    /**
     * Domain-level meta chips: TLS state, HTTP/2, listener ports, counts.
     * @protected
     */
    protected _domainMeta(meta: JQuery, domain: RouteData): void {
        if (domain.domainfix) {
            jQuery('<span class="rpf-chip dim mono">built-in · catch-all</span>').appendTo(meta);

            return;
        }

        const sslHttp = domain.https.find((http) => http.ssl.enable);

        if (sslHttp) {
            const provider = sslHttp.ssl.provider || 'TLS';
            const wild = sslHttp.ssl.wildcard ? ' · wildcard' : '';
            const days = this._certDays.get(sslHttp.id);
            const tone = days === undefined ? '' : days <= 14 ? ' warn' : '';
            const glyph = days !== undefined && days <= 14 ? '⚠' : '🔒';
            const expiry = days === undefined ? '' : days < 0 ? ' · expired' : ` · ${days} d`;
            jQuery(`<span class="rpf-chip tls${tone}"></span>`).text(`${glyph} ${provider}${wild}${expiry}`).appendTo(meta);
        } else if (domain.https.length > 0) {
            jQuery('<span class="rpf-chip tls bad">✕ No TLS · HTTP only</span>').appendTo(meta);
        }

        if (domain.https.some((http) => http.http2_enable)) {
            jQuery('<span class="rpf-chip accent mono">HTTP/2</span>').appendTo(meta);
        }

        // Show the public http→https redirect mapping when the domain serves TLS.
        if (sslHttp) {
            jQuery('<span class="rpf-chip mono dim">:80 → :443</span>').appendTo(meta);
        }

        const locations = domain.https.reduce((sum, http) => sum + http.locations.length, 0);

        if (locations > 0) {
            jQuery('<span class="rpf-chip mono dim"></span>').text(`${locations} location${locations === 1 ? '' : 's'}`).appendTo(meta);
        }

        if (domain.streams.length > 0) {
            jQuery('<span class="rpf-chip stream mono"></span>').text(`${domain.streams.length} stream${domain.streams.length === 1 ? '' : 's'}`).appendTo(meta);
        }
    }

    /**
     * The per-domain action menu (⋯): open the domain over http/https, copy it.
     * @protected
     */
    protected static _domainMenu(right: JQuery, domainname: string, actions: RouteFlowActions): void {
        const mount = jQuery('<span class="rpf-dmenu"></span>').appendTo(right);
        const menu = new ButtonMenu(mount[0] as unknown as HTMLElement, IconFa.bars, true, ButtonType.borderless);
        menu.addMenuItem(`Open http://${domainname}`, () => window.open(`http://${domainname}`, '_blank'), IconFa.external_link);
        menu.addMenuItem(`Open https://${domainname}`, () => window.open(`https://${domainname}`, '_blank'), IconFa.external_link);
        menu.addDivider();
        menu.addMenuItem('Copy domain', () => {
            void navigator.clipboard.writeText(domainname);
            actions.onCopyDomain(domainname);
        }, IconFa.copy);
    }

    /**
     * Render one HTTP location as a flow row.
     * @protected
     */
    protected _httpFlow(
        flows: JQuery,
        domain: RouteData,
        http: RouteHttp,
        location: Location | null,
        actions: RouteFlowActions
    ): {el: JQuery; hay: string; type: 'http'; noTls: boolean;} {
        const tls = http.ssl.enable;
        const sev = location === null ? 's-idle' : tls ? '' : 's-bad';
        const entry: FlowNode = {label: 'Entry', value: tls ? ':443 · TLS' : ':80 · plain', kind: 'entry'};
        const match: FlowNode = {label: 'Match', value: location ? (location.match || '/') : '—', kind: 'path'};
        const target = RouteFlowView._locationTarget(location);
        const chips = RouteFlowView._locationChips(location);

        const row = this._flowRow(flows, 'ANY', sev, entry, match, target, chips);

        // A no-TLS row offers a one-click shortcut to enable SSL (opens the HTTP route edit).
        if (!tls && location !== null && !domain.domainfix) {
            jQuery('<span class="rpf-chip tls bad rpf-action">add TLS →</span>')
                .appendTo(row.find('.rpf-fchips'))
                .on('click', () => actions.onEditHttp(domain, http));
        }

        if (!domain.domainfix) {
            RouteFlowView._rowMenu(row,
                () => actions.onEditHttp(domain, http),
                () => actions.onDeleteHttp(domain, http));
        }

        return {el: row, hay: RouteFlowView._haystack(domain, match, target, chips), type: 'http', noTls: !tls};
    }

    /**
     * Resolve an HTTP location's target node.
     * @protected
     */
    protected static _locationTarget(location: Location | null): FlowNode {
        if (location === null) {
            return {label: 'Target', value: 'no location — add one'};
        }

        switch (location.destination_type) {
            case NginxLocationDestinationTypes.proxypass:
                return {label: 'Proxy to', value: location.proxy_pass || '—'};

            case NginxLocationDestinationTypes.redirect:
                return {
                    label: 'Redirect',
                    value: location.redirect ? `${location.redirect.code} → ${location.redirect.redirect}` : 'redirect'
                };

            case NginxLocationDestinationTypes.ssh:
                return {label: 'SSH tunnel', value: location.ssh ? `out → :${location.ssh.port_out ?? ''}` : 'ssh'};

            case NginxLocationDestinationTypes.dyndns:
                return {label: 'DynDNS', value: 'FlyingFish DynDNS service'};

            default:
                return {label: 'Target', value: 'no valid target'};
        }
    }

    /**
     * Capability chips for an HTTP location (auth / JWT / WebSocket / forwarded headers).
     * @protected
     */
    protected static _locationChips(location: Location | null): FlowChip[] {
        const chips: FlowChip[] = [];

        if (location === null) {
            return chips;
        }

        if (location.jwt_auth_enable) {
            chips.push({text: `🔑 JWT${location.jwt_alg ? ` · ${location.jwt_alg}` : ''}`, cls: 'sec'});

            if (location.jwt_iss) {
                chips.push({text: `iss ${location.jwt_iss}`, cls: 'dim mono'});
            }
        }

        if (location.auth_enable) {
            const n = location.credentials.length;
            chips.push({text: `🔒 Basic auth${n > 0 ? ` · ${n}` : ''}`, cls: 'sec'});
        }

        if (location.websocket_enable) {
            chips.push({text: 'WebSocket', cls: 'accent'});
        }

        const headers: string[] = [];

        if (location.xrealip_enable) {
            headers.push('X-Real-IP');
        }

        if (location.xforwarded_for_enable) {
            headers.push('X-Forwarded-For');
        }

        if (location.xforwarded_proto_enable || location.xforwarded_scheme_enable) {
            headers.push('X-Forwarded-Proto');
        }

        for (const header of headers) {
            chips.push({text: header});
        }

        return chips;
    }

    /**
     * Render one L4 stream as a flow row.
     * @protected
     */
    protected _streamFlow(
        flows: JQuery,
        domain: RouteData,
        stream: RouteStream,
        listenMap: Map<number, ListenData>,
        dnsserverport: number,
        actions: RouteFlowActions
    ): {el: JQuery; hay: string; type: 'stream'; noTls: boolean;} {
        const listen = listenMap.get(stream.listen_id);
        const entry: FlowNode = {label: 'Entry', value: listen ? `:${listen.port}` : `listen #${stream.listen_id}`, kind: 'entry'};
        const sni = stream.alias_name || domain.domainname;
        const match: FlowNode = {
            label: 'Route',
            value: stream.isdefault || stream.use_as_default ? 'default' : (sni ? `SNI · ${sni}` : 'default'),
            kind: 'path'
        };
        const target = RouteFlowView._streamTarget(stream, listenMap, dnsserverport);
        const chips = RouteFlowView._streamChips(stream, listen);

        const row = this._flowRow(flows, 'TCP', 's-stream', entry, match, target, chips);

        if (!domain.domainfix && !stream.isdefault) {
            RouteFlowView._rowMenu(row,
                () => actions.onEditStream(domain, stream),
                () => actions.onDeleteStream(domain, stream));
        }

        return {el: row, hay: RouteFlowView._haystack(domain, match, target, chips, entry), type: 'stream', noTls: false};
    }

    /**
     * Build the lowercased searchable text for a flow row (domain, match, target, chips).
     * @protected
     */
    protected static _haystack(domain: RouteData, match: FlowNode, target: FlowNode, chips: FlowChip[], entry?: FlowNode): string {
        return [
            domain.domainname,
            entry?.value ?? '',
            match.value,
            target.value,
            ...(target.pool ?? []),
            ...chips.map((chip) => chip.text)
        ].join(' ').toLowerCase();
    }

    /**
     * Resolve a stream's target node (upstream pool / destination listen / SSH).
     * @protected
     */
    protected static _streamTarget(
        stream: RouteStream,
        listenMap: Map<number, ListenData>,
        dnsserverport: number
    ): FlowNode {
        switch (stream.destination_type) {
            case NginxStreamDestinationType.upstream: {
                const servers = stream.upstreams.map((up: UpStream) =>
                    up.port === dnsserverport ? `DNS intern :${up.port}` : `${up.address}:${up.port}`);

                if (servers.length === 0) {
                    return {label: 'Upstream', value: 'none'};
                }

                if (servers.length === 1) {
                    return {label: 'Upstream', value: servers[0]};
                }

                return {label: `Upstream pool · ${servers.length}`, value: servers[0], pool: servers};
            }

            case NginxStreamDestinationType.listen: {
                const dest = listenMap.get(stream.destination_listen_id);

                return {label: 'Forward to', value: dest ? `${dest.name} :${dest.port}` : 'destination listen not found'};
            }

            case NginxStreamDestinationType.ssh_l:
                return {
                    label: 'SSH (extern)',
                    value: stream.ssh ? `${stream.ssh.destinationAddress}:${stream.ssh.port}` : 'ssh'
                };

            case NginxStreamDestinationType.ssh_r:
                return {
                    label: 'SSH (intern)',
                    value: stream.ssh_r_type === NginxStreamSshR.in
                        ? `in → :${stream.ssh?.port ?? ''}`
                        : `out → :${stream.ssh?.port ?? ''}`
                };

            default:
                return {label: 'Target', value: 'none'};
        }
    }

    /**
     * Capability chips for a stream (PROXY protocol, load-balancing, default marker).
     * @protected
     */
    protected static _streamChips(stream: RouteStream, listen: ListenData | undefined): FlowChip[] {
        const chips: FlowChip[] = [];

        if (listen?.proxy_protocol) {
            chips.push({text: 'PROXY v2', cls: 'stream'});
        }

        if (stream.destination_type === NginxStreamDestinationType.ssh_l) {
            chips.push({text: 'SSH-L', cls: 'stream'});
        } else if (stream.destination_type === NginxStreamDestinationType.ssh_r) {
            chips.push({text: 'SSH-R', cls: 'stream'});
        }

        if (stream.upstreams.length > 1) {
            chips.push({text: `${stream.upstreams.length} servers`});

            const algo = stream.load_balancing_algorithm && stream.load_balancing_algorithm !== 'none'
                ? stream.load_balancing_algorithm.replace('_', '-')
                : 'round-robin';
            chips.push({text: algo, cls: 'dim'});
        }

        if (stream.use_as_default) {
            chips.push({text: 'default', cls: 'dim'});
        }

        return chips;
    }

    /**
     * Build a flow row: method pill, Entry ▸ Match ▸ Target nodes, capability chips.
     * Returns the row so callers can attach an action menu.
     * @protected
     */
    protected _flowRow(
        flows: JQuery,
        method: string,
        severity: string,
        entry: FlowNode,
        match: FlowNode,
        target: FlowNode,
        chips: FlowChip[]
    ): JQuery {
        const row = jQuery(`<div class="rpf-flow ${severity}"></div>`).appendTo(flows);
        jQuery('<div class="rpf-method mono"></div>').text(method).appendTo(row);

        RouteFlowView._node(row, 'entry', entry);
        row.append(RouteFlowView._arrow());
        RouteFlowView._node(row, 'match', match);
        row.append(RouteFlowView._arrow());
        RouteFlowView._node(row, 'target', target);

        const fchips = jQuery('<div class="rpf-fchips"></div>').appendTo(row);

        for (const chip of chips) {
            jQuery(`<span class="rpf-chip ${chip.cls ?? ''}"></span>`).text(chip.text).appendTo(fchips);
        }

        return row;
    }

    /**
     * Render one Entry/Match/Target node (label + mono value, or an upstream pool list).
     * @protected
     */
    protected static _node(row: JQuery, slot: 'entry' | 'match' | 'target', node: FlowNode): void {
        const el = jQuery(`<div class="rpf-node ${node.kind === 'entry' ? 'entry' : ''} rpf-${slot}"></div>`).appendTo(row);
        jQuery('<span class="lbl"></span>').text(node.label).appendTo(el);

        if (node.pool) {
            const pool = jQuery('<span class="rpf-pool"></span>').appendTo(el);

            for (const server of node.pool) {
                const srv = jQuery('<span class="rpf-srv"></span>').appendTo(pool);
                jQuery('<span class="dot"></span>').appendTo(srv);
                jQuery('<span></span>').text(server).appendTo(srv);
            }

            return;
        }

        jQuery(`<span class="val ${node.kind === 'path' ? 'path' : ''}"></span>`).text(node.value).appendTo(el);
    }

    /**
     * Attach an edit/delete menu to a flow row (the kebab on the right).
     * @protected
     */
    protected static _rowMenu(row: JQuery, onEdit: () => void, onDelete: () => void): void {
        const mount = jQuery('<span class="rpf-rowmenu"></span>').appendTo(row);
        const menu = new ButtonMenu(mount[0] as unknown as HTMLElement, IconFa.bars, true, ButtonType.borderless);
        menu.addMenuItem('Edit', onEdit, IconFa.edit);
        menu.addDivider();
        menu.addMenuItem('Delete', onDelete, IconFa.trash);
    }

    /**
     * The colour legend under the list.
     * @protected
     */
    protected _renderLegend(root: JQuery): void {
        const legend = jQuery('<div class="rpf-legend"></div>').appendTo(root);
        const key = (color: string, label: string): void => {
            const k = jQuery('<span class="k"></span>').appendTo(legend);
            jQuery(`<span class="rpf-swatch" style="background:${color}"></span>`).appendTo(k);
            jQuery('<span></span>').text(label).appendTo(k);
        };

        key('var(--good)', 'TLS valid');
        key('var(--warn)', 'Cert expiring');
        key('var(--danger)', 'No TLS / attention');
        key('var(--accent)', 'HTTP · L7');
        key('var(--stream)', 'Stream · L4');
    }

}
