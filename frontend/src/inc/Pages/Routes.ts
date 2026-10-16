import {
    ContentCol,
    ContentColSize,
    ContentRow,
    DialogConfirm,
    IconFa, InfoBox, InfoBoxBg, InfoBoxMb,
    LeftNavbarLink,
    ModalDialogType,
    Tooltip
} from 'bambooo';
import './Routes/routes-flow.css';
import {ListenData, RouteData, RouteHttp, RouteHttpSave, RouteStream, RouteStreamSave} from 'flyingfish_schemas';
import {UnauthorizedError} from '../Api/Error/UnauthorizedError.js';
import {Listen as ListenAPI} from '../Api/Listen.js';
import {Nginx as NginxAPI} from '../Api/Nginx.js';
import {
    NginxStreamDestinationType,
    NginxStreamSshR,
    Route as RouteAPI
} from '../Api/Route.js';
import {Ssh as SshAPI} from '../Api/Ssh.js';
import {Ssl as SslAPI} from '../Api/Ssl.js';
import {UtilRedirect} from '../Utils/UtilRedirect.js';
import {BasePage} from './BasePage.js';
import {RouteFlowActions, RouteFlowView, RouteTraffic} from './Routes/RouteFlowView.js';
import {RouteHttpEditModal} from './Routes/RouteHttpEditModal.js';
import {RouteStreamEditModal} from './Routes/RouteStreamEditModal.js';

/**
 * Routes Page
 */
export class Routes extends BasePage {

    /**
     * name
     * @protected
     */
    protected override _name: string = 'routes';

    /**
     * toast
     * @protected
     */
    protected override _toast: any;

    /**
     * route stream dialog
     * @protected
     */
    protected _routeStreamDialog: RouteStreamEditModal;

    /**
     * route http dialog
     * @protected
     */
    protected _routeHttpDialog: RouteHttpEditModal;

    /**
     * The current flow view (recreated on each list load), kept so the traffic poll can
     * refresh its sparklines in place.
     * @protected
     */
    protected _flowView: RouteFlowView | null = null;

    /**
     * The per-domain traffic refresh timer.
     * @protected
     */
    protected _trafficTimer: ReturnType<typeof setInterval> | null = null;

    /**
     * constructor
     */
    public constructor() {
        super();

        this.setTitle('Routes');

        // route modal -------------------------------------------------------------------------------------------------

        this._routeStreamDialog = new RouteStreamEditModal();

        this._routeHttpDialog = new RouteHttpEditModal();

        // Navbar Left -------------------------------------------------------------------------------------------------

        const toast = this._toast;
        const leftNavbar = this._wrapper.getNavbar().getLeftNavbar();

        // eslint-disable-next-line no-new
        new LeftNavbarLink(leftNavbar, 'Reload Config', async() => {
            if (await NginxAPI.reload()) {
                toast.fire({
                    icon: 'success',
                    title: 'Nginx server reload config success.'
                });
            } else {
                toast.fire({
                    icon: 'error',
                    title: 'Nginx server reload config faild.'
                });
            }

            return false;
        }, 'btn btn-block btn-default btn-sm', IconFa.redo);

        leftNavbar.getElement().append('&nbsp;');

        // eslint-disable-next-line no-new
        new LeftNavbarLink(leftNavbar, 'Run SSL-Cert Service', async() => {
            try {
                await SslAPI.runService();

                if (this._onLoadTable) {
                    this._onLoadTable();
                }
            } catch (e) {
                if (e instanceof UnauthorizedError) {
                    UtilRedirect.toLogin();
                }
            }

            return false;
        }, 'btn btn-block btn-default btn-sm', 'fas fa-play');

        leftNavbar.getElement().append('&nbsp;');

        // -------------------------------------------------------------------------------------------------------------

        this._routeStreamDialog.setOnSave(async(): Promise<void> => {
            let tid = this._routeStreamDialog.getId();

            if (tid === null) {
                tid = 0;
            }

            try {
                const stream: RouteStreamSave = {
                    domainid: this._routeStreamDialog.getDomainId(),
                    stream: {
                        id: tid,
                        isdefault: false,
                        alias_name: this._routeStreamDialog.getAliasName(),
                        index: this._routeStreamDialog.getIndex(),
                        listen_id: this._routeStreamDialog.getListen(),
                        destination_listen_id: 0,
                        destination_type: this._routeStreamDialog.getDestinatonType(),
                        use_as_default: this._routeStreamDialog.getUseAsDefault(),
                        ssh_r_type: NginxStreamSshR.none,
                        load_balancing_algorithm: this._routeStreamDialog.getLoadBalancingAlgorithm(),
                        upstreams: []
                    }
                };

                switch (this._routeStreamDialog.getDestinatonType()) {
                    case NginxStreamDestinationType.listen:
                        stream.stream.destination_listen_id = this._routeStreamDialog.getDestinationListen();
                        break;

                    case NginxStreamDestinationType.upstream:
                        stream.stream.upstreams = this._routeStreamDialog.getUpstreamList();
                        break;

                    case NginxStreamDestinationType.ssh_r:
                        stream.stream.ssh_r_type = this._routeStreamDialog.getSshRType();

                        switch (this._routeStreamDialog.getSshRType()) {
                            case NginxStreamSshR.in:
                                stream.stream.ssh = {
                                    id: this._routeStreamDialog.getSshPortId(),
                                    port: this._routeStreamDialog.getSshPort(),
                                    username: this._routeStreamDialog.getSshUsername(),
                                    password: this._routeStreamDialog.getSshPassword(),
                                    user_id: this._routeStreamDialog.getSshUserId(),
                                    destinationAddress: ''
                                };
                                break;

                            case NginxStreamSshR.out:
                                stream.stream.ssh = {
                                    id: parseInt(this._routeStreamDialog.getSshListen(), 10),
                                    port: 0,
                                    username: '',
                                    password: '',
                                    user_id: 0,
                                    destinationAddress: ''
                                };
                                break;
                        }
                        break;

                    case NginxStreamDestinationType.ssh_l:
                        stream.stream.ssh = {
                            id: this._routeStreamDialog.getSshPortId(),
                            port: this._routeStreamDialog.getSshPort(),
                            username: this._routeStreamDialog.getSshUsername(),
                            password: this._routeStreamDialog.getSshPassword(),
                            user_id: this._routeStreamDialog.getSshUserId(),
                            destinationAddress: this._routeStreamDialog.getSshDestinationAddress()
                        };
                        break;
                }

                if (await RouteAPI.saveRouteStream(stream)) {
                    this._routeStreamDialog.hide();

                    if (this._onLoadTable) {
                        this._onLoadTable();
                    }

                    this._toast.fire({
                        icon: 'success',
                        title: 'Stream save success.'
                    });

                    if (await NginxAPI.reload()) {
                        this._toast.fire({
                            icon: 'success',
                            title: 'Nginx server reload config success.'
                        });
                    } else {
                        this._toast.fire({
                            icon: 'error',
                            title: 'Nginx server reload config faild, please check your last settings!'
                        });
                    }
                }
            } catch (message) {
                this._toast.fire({
                    icon: 'error',
                    title: message
                });
            }
        });

        // -------------------------------------------------------------------------------------------------------------

        this._routeHttpDialog.setOnSave(async(): Promise<void> => {
            let tid = this._routeHttpDialog.getId();

            if (tid === null) {
                tid = 0;
            }

            try {
                const http: RouteHttpSave = {
                    domainid: this._routeHttpDialog.getDomainId(),
                    http: {
                        id: tid,
                        index: this._routeHttpDialog.getIndex(),
                        listen_id: this._routeHttpDialog.getListen(),
                        ssl: {
                            enable: this._routeHttpDialog.getSslEnable(),
                            provider: this._routeHttpDialog.getSslProvider(),
                            email: this._routeHttpDialog.getSslEmail(),
                            wildcard: this._routeHttpDialog.getSslWildcard()
                        },
                        locations: this._routeHttpDialog.getLocations(),
                        http2_enable: this._routeHttpDialog.getHttp2Enable(),
                        x_frame_options: this._routeHttpDialog.getXFrameOptions(),
                        wellknown_disabled: this._routeHttpDialog.getWellKnwonDisabled(),
                        variables: this._routeHttpDialog.getVariables()
                    }
                };

                if (await RouteAPI.saveRouteHttp(http)) {
                    this._routeHttpDialog.hide();

                    if (this._onLoadTable) {
                        this._onLoadTable();
                    }

                    this._toast.fire({
                        icon: 'success',
                        title: 'Http save success.'
                    });

                    if (await NginxAPI.reload()) {
                        this._toast.fire({
                            icon: 'success',
                            title: 'Nginx server reload config success.'
                        });
                    } else {
                        this._toast.fire({
                            icon: 'error',
                            title: 'Nginx server reload config faild, please check your last settings!'
                        });
                    }
                }
            } catch (message) {
                this._toast.fire({
                    icon: 'error',
                    title: message
                });
            }
        });
    }

    /**
     * loadContent
     */
    public override async loadContent(): Promise<void> {
        const content = this._wrapper.getContentWrapper().getContent();

        /**
         * onLoadList
         */
        this._onLoadTable = async(): Promise<void> => {
            content.empty();

            // listens -------------------------------------------------------------------------------------------------

            const listenMap: Map<number, ListenData> = new Map<number, ListenData>();
            const listens = await ListenAPI.getListens();

            if (listens) {
                this._routeStreamDialog.setListens(listens.list);
                this._routeHttpDialog.setListens(listens.list);

                for (const alisten of listens.list) {
                    listenMap.set(alisten.id, alisten);
                }
            }

            // routes --------------------------------------------------------------------------------------------------

            const routes = await RouteAPI.getRoutes();

            if (routes) {
                const dnsserverport = routes.defaults?.dnsserverport || 5333;

                const actions: RouteFlowActions = {
                    onAddHttp: (domain): void => void this._actAddHttp(domain),
                    onAddStream: (domain): void => void this._actAddStream(domain),
                    onEditHttp: (domain, http): void => void this._actEditHttp(domain, http),
                    onEditStream: (domain, stream): void => void this._actEditStream(domain, stream),
                    onDeleteHttp: (domain, http): void => this._actDeleteHttp(domain, http),
                    onDeleteStream: (domain, stream): void => this._actDeleteStream(domain, stream),
                    onCopyDomain: (domain): void => {
                        this._toast.fire({icon: 'success', title: `Domain "${domain}" copied to clipboard`});
                    }
                };

                // Live traffic (access-log meter) + TLS cert days-left per SSL route.
                const traffic = await this._loadTraffic();
                const certDays = await this._loadCertDays(routes.list);

                const host = new ContentCol(new ContentRow(content), ContentColSize.col12);
                this._flowView = new RouteFlowView(
                    jQuery(host.getElement()), routes.list, listenMap, dnsserverport, actions, {traffic, certDays}
                );

                if (routes.list.length <= 1) {
                    const ib = new InfoBox(new ContentCol(new ContentRow(content), ContentColSize.col12), InfoBoxBg.none, InfoBoxMb.none);
                    ib.setIcon(IconFa.info, InfoBoxBg.info);
                    ib.getTextElement().append('None Domain exist for Routes, please add a new Domain!');
                }

                Tooltip.init();
                this._startTrafficPoll();
            }
        };

        // load table
        this._onLoadTable();
    }

    /**
     * unloadContent — stop the traffic poll when leaving the page.
     */
    public override unloadContent(): void {
        if (this._trafficTimer !== null) {
            clearInterval(this._trafficTimer);
            this._trafficTimer = null;
        }
    }

    /**
     * Fetch the live per-domain request rate and index it by domain.
     * @protected
     */
    protected async _loadTraffic(): Promise<Map<string, RouteTraffic>> {
        const map = new Map<string, RouteTraffic>();
        const traffic = await RouteAPI.getTraffic().catch((): null => null);

        if (traffic) {
            for (const entry of traffic.list) {
                map.set(entry.domain, {reqPerSec: entry.reqPerSec, spark: entry.spark});
            }
        }

        return map;
    }

    /**
     * Fetch the TLS certificate days-left for every SSL-enabled HTTP route (keyed by route id).
     * @param routes - the route list
     * @protected
     */
    protected async _loadCertDays(routes: RouteData[]): Promise<Map<number, number>> {
        const map = new Map<number, number>();
        const sslRoutes: RouteHttp[] = [];

        for (const domain of routes) {
            if (domain.domainfix) {
                continue;
            }

            for (const http of domain.https) {
                if (http.ssl.enable) {
                    sslRoutes.push(http);
                }
            }
        }

        await Promise.all(sslRoutes.map(async(http): Promise<void> => {
            const details = await SslAPI.getCertDetails(http.id).catch((): null => null);

            if (details && details.dateNotAfter) {
                const notAfter = new Date(details.dateNotAfter).getTime();

                if (!isNaN(notAfter)) {
                    map.set(http.id, Math.floor((notAfter - Date.now()) / 86400000));
                }
            }
        }));

        return map;
    }

    /**
     * Start (or restart) the 5s traffic poll that refreshes the view's sparklines in place.
     * @protected
     */
    protected _startTrafficPoll(): void {
        if (this._trafficTimer !== null) {
            clearInterval(this._trafficTimer);
        }

        this._trafficTimer = setInterval(async(): Promise<void> => {
            if (this._flowView === null) {
                return;
            }

            this._flowView.updateTraffic(await this._loadTraffic());
        }, 5000);
    }

    /**
     * Open the stream-route dialog to add a new stream on a domain.
     * @param domain - the domain
     * @protected
     */
    protected async _actAddStream(domain: RouteData): Promise<void> {
        this._routeStreamDialog.resetValues();
        this._routeStreamDialog.setTitle('Add Stream Route');
        this._routeStreamDialog.show();
        this._routeStreamDialog.setDomainName(domain.domainname);
        this._routeStreamDialog.setDomainId(domain.id);

        const sshListens = await SshAPI.getList();

        if (sshListens) {
            this._routeStreamDialog.setSshListens(sshListens.list);
        }
    }

    /**
     * Open the http-route dialog to add a new HTTP/HTTPS route on a domain.
     * @param domain - the domain
     * @protected
     */
    protected async _actAddHttp(domain: RouteData): Promise<void> {
        this._routeHttpDialog.resetValues();
        this._routeHttpDialog.setTitle('Add Http/Https Route');
        this._routeHttpDialog.show();
        this._routeHttpDialog.setDomainName(domain.domainname);
        this._routeHttpDialog.setDomainId(domain.id);

        const sshListens = await SshAPI.getList();

        if (sshListens) {
            this._routeHttpDialog.setSshListens(sshListens.list);
        }

        const sslProviders = await SslAPI.getProviders();

        if (sslProviders) {
            this._routeHttpDialog.setSslProviders(sslProviders.list);
        }

        const sslWildcards = await SslAPI.getAllCertforWildcard(domain.id);

        if (sslWildcards) {
            this._routeHttpDialog.setWildcardCertificateList(sslWildcards);
        }
    }

    /**
     * Open the stream-route dialog prefilled to edit an existing stream.
     * @param domain - the domain
     * @param stream - the stream route
     * @protected
     */
    protected async _actEditStream(domain: RouteData, stream: RouteStream): Promise<void> {
        this._routeStreamDialog.resetValues();
        this._routeStreamDialog.setTitle('Edit Stream Route');
        this._routeStreamDialog.show();
        this._routeStreamDialog.setId(stream.id);
        this._routeStreamDialog.setDomainName(domain.domainname);
        this._routeStreamDialog.setDomainId(domain.id);
        this._routeStreamDialog.setListen(`${stream.listen_id}`);
        this._routeStreamDialog.setAliasName(stream.alias_name);
        this._routeStreamDialog.setDestinationType(stream.destination_type);
        this._routeStreamDialog.setUseAsDefault(stream.use_as_default);
        this._routeStreamDialog.setLoadBalancingAlgorithm(stream.load_balancing_algorithm);

        if (stream.index > 0) {
            this._routeStreamDialog.setIndex(stream.index);
        }

        const sshListens = await SshAPI.getList();

        if (sshListens) {
            this._routeStreamDialog.setSshListens(sshListens.list);
        }

        if (stream.ssh) {
            this._routeStreamDialog.setSshRType(stream.ssh_r_type);
            this._routeStreamDialog.setSshDestinationAddress(stream.ssh.destinationAddress);

            switch (stream.ssh_r_type) {
                case NginxStreamSshR.out:
                    this._routeStreamDialog.setSshListen(stream.ssh.id);
                    break;

                default:
                    this._routeStreamDialog.setSshPortId(stream.ssh.id);

                    if (stream.ssh.port > 0) {
                        this._routeStreamDialog.setSshPort(stream.ssh.port);
                    }

                    this._routeStreamDialog.setSshUserId(stream.ssh.user_id);
                    this._routeStreamDialog.setSshUsername(stream.ssh.username);
            }
        } else if (stream.destination_listen_id > 0) {
            this._routeStreamDialog.setDestinationListen(stream.destination_listen_id);
        } else {
            this._routeStreamDialog.setUpstreamList(stream.upstreams);
        }
    }

    /**
     * Open the http-route dialog prefilled to edit an existing HTTP route.
     * @param domain - the domain
     * @param http - the http route
     * @protected
     */
    protected async _actEditHttp(domain: RouteData, http: RouteHttp): Promise<void> {
        this._routeHttpDialog.resetValues();
        this._routeHttpDialog.setTitle('Edit Http/Https Route');
        this._routeHttpDialog.show();
        this._routeHttpDialog.setId(http.id);
        this._routeHttpDialog.setDomainName(domain.domainname);
        this._routeHttpDialog.setDomainId(domain.id);
        this._routeHttpDialog.setIndex(http.index);
        this._routeHttpDialog.setListen(`${http.listen_id}`);
        this._routeHttpDialog.setSslEnable(http.ssl.enable);

        const sshListens = await SshAPI.getList();

        if (sshListens) {
            this._routeHttpDialog.setSshListens(sshListens.list);
        }

        const sslProviders = await SslAPI.getProviders();

        if (sslProviders) {
            this._routeHttpDialog.setSslProviders(sslProviders.list);
        }

        this._routeHttpDialog.setSslProvider(http.ssl.provider);
        this._routeHttpDialog.setSslEmail(http.ssl.email);
        this._routeHttpDialog.setSslWildcard(http.ssl.wildcard);
        this._routeHttpDialog.setLocations(http.locations);
        this._routeHttpDialog.setHttp2Enable(http.http2_enable);
        this._routeHttpDialog.setXFrameOptions(http.x_frame_options);
        this._routeHttpDialog.setWellKnownDisabled(http.wellknown_disabled);
        this._routeHttpDialog.setVariables(http.variables);
    }

    /**
     * Confirm + delete a stream route, then reload nginx + the list.
     * @param domain - the domain
     * @param stream - the stream route
     * @protected
     */
    protected _actDeleteStream(domain: RouteData, stream: RouteStream): void {
        DialogConfirm.confirm(
            'streamDelete',
            ModalDialogType.large,
            'Delete Stream Route',
            `Delete this Stream Route "${domain.domainname}" Alias: ${stream.alias_name}?`,
            async(_, dialog): Promise<void> => {
                try {
                    if (await RouteAPI.deleteRouteStream({id: stream.id})) {
                        this._toast.fire({icon: 'success', title: 'Stream Route delete success.'});

                        if (await NginxAPI.reload()) {
                            this._toast.fire({icon: 'success', title: 'Nginx server reload config success.'});
                        } else {
                            this._toast.fire({icon: 'error', title: 'Nginx server reload config faild, please check your last settings!'});
                        }
                    }
                } catch (message) {
                    this._toast.fire({icon: 'error', title: message});
                }

                dialog.hide();

                if (this._onLoadTable) {
                    this._onLoadTable();
                }
            },
            undefined,
            'Delete'
        );
    }

    /**
     * Confirm + delete an HTTP route, then reload nginx + the list.
     * @param domain - the domain
     * @param http - the http route
     * @protected
     */
    protected _actDeleteHttp(domain: RouteData, http: RouteHttp): void {
        DialogConfirm.confirm(
            'httpDelete',
            ModalDialogType.large,
            'Delete Http Route',
            `Delete this Http Route "${domain.domainname}"?`,
            async(_, dialog): Promise<void> => {
                try {
                    if (await RouteAPI.deleteRouteHttp({id: http.id})) {
                        this._toast.fire({icon: 'success', title: 'Stream Http delete success.'});

                        if (await NginxAPI.reload()) {
                            this._toast.fire({icon: 'success', title: 'Nginx server reload config success.'});
                        } else {
                            this._toast.fire({icon: 'error', title: 'Nginx server reload config faild, please check your last settings!'});
                        }
                    }
                } catch (message) {
                    this._toast.fire({icon: 'error', title: message});
                }

                dialog.hide();

                if (this._onLoadTable) {
                    this._onLoadTable();
                }
            },
            undefined,
            'Delete'
        );
    }

}