import {Args, Logger} from '@stefanwerfling/figtree';
import {X509Certificate} from 'crypto';
import {
    aggregateClusterCaSet,
    ClusterDatapath,
    ClusterGossip,
    ClusterGossipStore,
    ClusterL4AcceptedEndpoints,
    ClusterL4CompositeDialer,
    ClusterL4Proto,
    ClusterL4Route,
    ClusterL4RouteHandle,
    ClusterL4RouteReconciler,
    ClusterL4TcpDialer,
    ClusterL4TcpListener,
    ClusterL4Tunnel,
    ClusterL4UdpDialer,
    ClusterL4UdpListener,
    ClusterMembership,
    ClusterMuxKind,
    clusterTrustChain,
    ClusterPeerInfo,
    ClusterPeerMux,
    ClusterQuicPeerTransport,
    ClusterRouteTable,
    ClusterTlsPeerTransport,
    ClusterWssPeerTransport,
    HubClusterL4RouteProvider,
    HubClusterPeerRoster,
    IClusterMessageChannel,
    IClusterL4Stream,
    IClusterPeerTransport,
    NativeTunDevice,
    PkiBootstrapSocketClient,
    PkiCaPurpose,
    PkiClientIdentity,
    PkiNodeClient,
    PkiNodeEnroller,
    PkiNodeFileStore,
    PkiNodeHttpTransport,
    PkiNodeIdentity,
    startHubRegistration,
    HubLogTransport
} from 'flyingfish_core';
import {SchemaDefaultArgs} from 'figtree-schemas';
import {buildClusterCapabilityManifest} from 'flyingfish_schemas';
import * as fs from 'fs';
import os from 'os';
import path from 'path';
import {v4 as uuid} from 'uuid';
import {QuicBindingLoader} from './inc/Cluster/QuicBindingLoader.js';
import {TunBindingLoader} from './inc/Cluster/TunBindingLoader.js';
import {Config} from './inc/Config/Config.js';
import {HttpServer} from './inc/Server/HttpServer.js';
import {Datapath, DatapathNodeStatus} from './Routes/Main/Datapath.js';

const SESSION_MAX_AGE = 6000000;
const DEFAULT_PEER_PORT = 5336;
const DEFAULT_SYNC_INTERVAL_MS = 30000;
const DEFAULT_TUN_NAME = 'ff0';
const DEFAULT_OVERLAY_NETMASK = '255.255.0.0';
const JOIN_TOKEN_VALIDATE_TIMEOUT_MS = 5000;

/**
 * Validate (and consume) a joining peer's bootstrap token against this node's own
 * pkiserver (Cluster/Mesh epic 9.5.12.2, model (b) accept side, cross-Hub join).
 * Returns false on any missing config, transport failure, or an invalid/expired/used
 * token — so an unauthenticated peer is never admitted into this node's trust set.
 * @param pkiUrl - this node's pkiserver base URL
 * @param secret - the shared admin token secret
 * @param token - the peer's presented join token
 */
async function validateJoinToken(pkiUrl: string | undefined, secret: string | undefined, token: string): Promise<boolean> {
    if (pkiUrl === undefined || secret === undefined || secret === '') {
        return false;
    }

    try {
        const response = await fetch(`${pkiUrl.replace(/\/+$/u, '')}/pki/token/validate`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-ff-pki-token-secret': secret
            },
            body: JSON.stringify({token: token}),
            signal: AbortSignal.timeout(JOIN_TOKEN_VALIDATE_TIMEOUT_MS)
        });

        if (!response.ok) {
            return false;
        }

        const body = await response.json() as {valid?: unknown;};

        return body.valid === true;
    } catch (error) {
        Logger.getLogger().warn(`Cluster datapath join: token validation failed: ${error}`);

        return false;
    }
}

/**
 * Main — the cluster data-plane node: its own PKI cluster identity, mesh peer
 * transport, and (in its privileged container) a TUN device the ClusterDatapath
 * bridges to the peer channels for L3 forwarding.
 */
(async(): Promise<void> => {
    const argv = Args.get(SchemaDefaultArgs);
    let configfile = null;

    if (argv.config) {
        configfile = argv.config;

        try {
            if (!fs.existsSync(configfile)) {
                console.log(`Config not found: ${configfile}, exit.`);
                return;
            }
        } catch (err) {
            console.log(`Config is not load: ${configfile}, exit.`);
            console.error(err);
            return;
        }
    } else {
        const defaultConfig = path.join(path.resolve(), `/${Config.DEFAULT_CONFIG_FILE}`);

        if (fs.existsSync(defaultConfig)) {
            console.log(`Found and use setup config: ${defaultConfig} ....`);
            configfile = defaultConfig;
        }
    }

    let useEnv = false;

    if (argv.envargs && argv.envargs === '1') {
        useEnv = true;
    }

    const tConfig = await Config.getInstance().load(configfile, useEnv);

    if (tConfig === null) {
        console.log(`Configloader is return empty config, please check your configfile: ${configfile}`);
        return;
    }

    // -----------------------------------------------------------------------------------------------------------------

    Logger.getLogger();

    // Ship this part's logs to the Hub's central Log-Center (filterable log UI).
    if (tConfig.registry) {
        Logger.getLogger().add(new HubLogTransport({
            hubUrl: tConfig.registry.url,
            secret: tConfig.registry.secret,
            area: 'cluster-datapath'
        }));
    }

    Logger.getLogger().info('Start FlyingFish Cluster Datapath ...');

    const commonName = tConfig.pki?.commonName ?? `datapath@${os.hostname()}`;
    const overlayIp = tConfig.cluster?.overlayIp ?? '';

    const status: DatapathNodeStatus = {
        nodeUid: '',
        overlayIp: overlayIp,
        transport: tConfig.cluster?.transport ?? 'tls',
        enrolled: false,
        tunActive: false,
        tunIfName: '',
        l4Tunnels: 0,
        peers: (): string[] => []
    };

    // Node PKI (Cluster/Mesh epic 9.5.9): enroll + auto-renew this node's own
    // cluster certificate under the `cluster` CA purpose — its verifiable mesh
    // identity. Optional and non-fatal.
    let nodeIdentity: PkiClientIdentity | undefined;
    let enrolledIdentity: PkiNodeIdentity | undefined;

    if (tConfig.pki) {
        try {
            const store = new PkiNodeFileStore(
                tConfig.pki.storeDir ?? tConfig.flyingfish_libpath ?? Config.DEFAULT_FF_DIR
            );

            const bootstrapSocket = tConfig.pki.bootstrapSocket;
            const bootstrapTokenProvider = bootstrapSocket
                ? (purpose: PkiCaPurpose): Promise<string> => new PkiBootstrapSocketClient(bootstrapSocket).fetchToken(purpose)
                : undefined;

            const enroller = new PkiNodeEnroller(
                new PkiNodeClient(new PkiNodeHttpTransport(tConfig.pki.url)),
                store,
                {
                    bootstrapToken: tConfig.pki.bootstrapToken,
                    bootstrapTokenProvider: bootstrapTokenProvider,
                    purpose: PkiCaPurpose.cluster,
                    commonName: commonName
                }
            );

            const identity = await enroller.ensure();

            enrolledIdentity = identity;
            nodeIdentity = {cert: identity.certificate, key: identity.privateKey};
            status.nodeUid = identity.nodeUid;
            status.enrolled = true;

            Logger.getLogger().info(`Cluster datapath PKI identity ready (nodeUid ${identity.nodeUid})`);
        } catch (error) {
            Logger.getLogger().error('Cluster datapath PKI enrollment failed (continuing without a node certificate)', error);
        }
    }

    // start server ----------------------------------------------------------------------------------------------------

    const aport = tConfig.clusterdatapath?.port ?? Config.DEFAULT_CLUSTERDATAPATH_PORT;

    const mServer = new HttpServer({
        realm: 'FlyingFish',
        port: aport,
        session: {
            secret: uuid(),
            ssl_path: '',
            cookie_path: '/',
            max_age: SESSION_MAX_AGE
        },
        routes: [
            new Datapath(status)
        ]
    });

    await mServer.setupAndListen();

    // Announce this node to the Hub registry (part list). Optional.
    if (tConfig.registry) {
        await startHubRegistration(
            tConfig.registry.url,
            tConfig.registry.secret,
            buildClusterCapabilityManifest(`datapath@${os.hostname()}`),
            {identity: nodeIdentity}
        );
    }

    // Mesh data plane (Cluster/Mesh epic 9.5.1): with a cluster identity and the
    // Hub registry, bring up the peer transport, the L3 datapath over a TUN device,
    // and the announce/sync loop that keeps the roster + routes current.
    if (enrolledIdentity && tConfig.registry) {
        try {
            // Cross-Hub trust (Cluster/Mesh epic 9.5.12.2, model (b)): the gossip store
            // holds the converged member-CA set; the transport verifies each peer against
            // the live union of all members' CAs, re-evaluated per handshake, so a
            // newly-joined (foreign-CA) peer authenticates without a restart.
            const gossipStore = new ClusterGossipStore(enrolledIdentity.nodeUid);
            const ownChain = enrolledIdentity.chain;

            // CAs of peers admitted via the one-port bootstrap join, before their own
            // `ca:<uid>` descriptor has gossiped back — unioned into the live trust set.
            const bootstrapTrust: string[] = [];
            const pkiUrl = tConfig.pki?.url;
            const pkiTokenSecret = tConfig.pki?.tokenSecret;

            const transportOptions = {
                certificate: enrolledIdentity.certificate,
                privateKey: enrolledIdentity.privateKey,
                caChain: ownChain,
                trustProvider: (): string[] => clusterTrustChain(aggregateClusterCaSet(gossipStore.liveEntries()), [...ownChain, ...bootstrapTrust]),
                // Accept side of the one-port join: admit a not-yet-trusted inbound peer
                // just far enough to validate its join token; on success its CA joins the
                // bootstrap trust set so its next (normal) connection authenticates.
                bootstrap: {
                    ownCaChain: ownChain,
                    validateToken: async(token: string): Promise<boolean> => validateJoinToken(pkiUrl, pkiTokenSecret, token),
                    onAcceptedCa: (chain: string[]): void => {
                        bootstrapTrust.push(...chain);
                    }
                }
            };

            let transportName = tConfig.cluster?.transport ?? 'tls';
            let transport: IClusterPeerTransport;

            if (transportName === 'quic') {
                const quicBinding = QuicBindingLoader.load();

                if (quicBinding === null) {
                    Logger.getLogger().warn('QUIC binding unavailable — falling back to the TLS peer transport');
                    transportName = 'tls';
                    transport = new ClusterTlsPeerTransport(transportOptions);
                } else {
                    transport = new ClusterQuicPeerTransport(transportOptions, quicBinding);
                }
            } else if (transportName === 'wss') {
                transport = new ClusterWssPeerTransport(transportOptions);
            } else {
                transportName = 'tls';
                transport = new ClusterTlsPeerTransport(transportOptions);
            }

            // eslint-disable-next-line require-atomic-updates -- single-run boot, no concurrent status writer yet
            status.transport = transportName;

            const membership = new ClusterMembership(transport, enrolledIdentity.nodeUid);
            const routeTable = new ClusterRouteTable();

            // Cluster gossip (9.5.12.2): anti-entropy over each peer's Gossip mux
            // sub-channel converges the member-CA set with no central Hub, so two
            // independent Hubs that join cross-trust each other's CA.
            const gossip = new ClusterGossip(gossipStore);

            status.peers = (): string[] => membership.peers();

            // Each peer link is multiplexed (Cluster/Mesh epic 9.5.2): L3 packets and
            // L4 tunnel streams share the one authenticated channel. The datapath
            // sends outbound packets over the peer's L3 mux sub-channel, resolved here.
            const packetByNode = new Map<string, IClusterMessageChannel>();

            // Bring up the TUN device + L3 datapath. Optional: without the native
            // binding (or CAP_NET_ADMIN) the node still runs the mesh — and L4
            // tunnels, which need no TUN — just without L3 packet forwarding.
            let datapath: ClusterDatapath | undefined;
            const tunBinding = TunBindingLoader.load();

            if (tunBinding !== null && overlayIp.length > 0) {
                try {
                    const tunName = tConfig.cluster?.tunName ?? DEFAULT_TUN_NAME;
                    const netmask = tConfig.cluster?.overlayNetmask ?? DEFAULT_OVERLAY_NETMASK;
                    const nativeTun = tunBinding.TunDevice.open(tunName, overlayIp, netmask);
                    const tun = new NativeTunDevice(nativeTun);

                    datapath = new ClusterDatapath(tun, routeTable, (nodeUid) => packetByNode.get(nodeUid));
                    datapath.start();

                    // eslint-disable-next-line require-atomic-updates -- single-run boot, no concurrent status writer yet
                    status.tunActive = true;
                    // eslint-disable-next-line require-atomic-updates -- single-run boot, no concurrent status writer yet
                    status.tunIfName = nativeTun.ifName;

                    Logger.getLogger().info(`Cluster datapath TUN ${nativeTun.ifName} up (overlay ${overlayIp})`);
                } catch (error) {
                    Logger.getLogger().error('Cluster datapath TUN device failed to open (mesh runs without L3 forwarding)', error);
                }
            } else {
                Logger.getLogger().warn('Cluster datapath running without a TUN device (no binding or no overlay IP)');
            }

            // L4 tunnel coordinator (Cluster/Mesh epic 9.5.2): one session per peer,
            // dialing egress targets over TCP or UDP (composite dialer picks by proto).
            const l4Tunnel = new ClusterL4Tunnel(
                enrolledIdentity.nodeUid,
                new ClusterL4CompositeDialer(new ClusterL4TcpDialer(), new ClusterL4UdpDialer())
            );

            // Wire every peer channel (set before start so none is missed): multiplex
            // it, feed the L3 sub-channel to the datapath and the L4 sub-channel to the
            // tunnel, and tear both down when the link closes.
            membership.onPeer((channel) => {
                const nodeUid = channel.identity.nodeUid;
                const mux = new ClusterPeerMux(channel);
                const packetChannel = mux.channel(ClusterMuxKind.Packet);

                // The nodeUid is read from the peer's verified cert, so this is proof the
                // peer authenticated against the cross-trusted CA set (model (b) join).
                Logger.getLogger().info(`Cluster datapath mesh peer connected (authenticated nodeUid ${nodeUid})`);

                packetByNode.set(nodeUid, packetChannel);

                if (datapath !== undefined) {
                    datapath.attachPeer(packetChannel);
                }

                l4Tunnel.addPeer(nodeUid, mux.channel(ClusterMuxKind.L4));
                gossip.addPeer(nodeUid, mux.channel(ClusterMuxKind.Gossip));

                mux.onClose((): void => {
                    packetByNode.delete(nodeUid);
                    l4Tunnel.removePeer(nodeUid);
                    gossip.removePeer(nodeUid);
                });
            });

            // L4 routes (Cluster/Mesh epic 9.5.4): this node's configured tunnels become
            // cluster-wide routes it owns and publishes; every node syncs the full set
            // and the reconciler binds/unbinds ingress listeners to match — dynamic,
            // cluster-managed routing (no restart to add/remove a service).
            const localRoutes: ClusterL4Route[] = (tConfig.tunnels ?? []).map((rule): ClusterL4Route => ({
                id: `${enrolledIdentity!.nodeUid}:${rule.listenHost ?? '*'}:${rule.listenPort}`,
                proto: (rule.proto ?? 'tcp').toLowerCase() === 'udp' ? ClusterL4Proto.Udp : ClusterL4Proto.Tcp,
                ingressNodeUid: enrolledIdentity!.nodeUid,
                listenHost: rule.listenHost,
                listenPort: rule.listenPort,
                egressNodeUid: rule.egressNodeUid,
                targetHost: rule.targetHost,
                targetPort: rule.targetPort,
                proxyProtocol: rule.proxyProtocol
            }));

            // Bind one route's ingress listener (TCP or UDP, per route.proto). Each
            // accepted connection/flow opens a tunnelled stream to the egress peer.
            const bindRoute = async(route: ClusterL4Route): Promise<ClusterL4RouteHandle | null> => {
                const target = {proto: route.proto, host: route.targetHost, port: route.targetPort};
                const isUdp = route.proto === ClusterL4Proto.Udp;

                const onConnection = (stream: IClusterL4Stream, endpoints: ClusterL4AcceptedEndpoints | undefined): void => {
                    // Preserve the client IP (9.5.3, TCP only): carry the socket endpoints
                    // when the route asks for it, so the egress emits a PROXY v2 header.
                    const clientInfo = !isUdp && route.proxyProtocol === true && endpoints !== undefined
                        ? {
                            sourceHost: endpoints.source.host,
                            sourcePort: endpoints.source.port,
                            destHost: endpoints.destination.host,
                            destPort: endpoints.destination.port
                        }
                        : undefined;

                    l4Tunnel.open(route.egressNodeUid, target, stream, clientInfo);
                };

                const listener = isUdp ? new ClusterL4UdpListener(onConnection) : new ClusterL4TcpListener(onConnection);

                try {
                    const boundPort = await listener.listen(route.listenPort, route.listenHost);

                    Logger.getLogger().info(`L4 route ${route.id} (${isUdp ? 'udp' : 'tcp'}) ${route.listenHost ?? '0.0.0.0'}:${boundPort} → ${route.egressNodeUid} (${route.targetHost}:${route.targetPort})`);

                    return {close: async(): Promise<void> => listener.close()};
                } catch (error) {
                    Logger.getLogger().error(`L4 route ${route.id} failed to bind port ${route.listenPort}`, error);

                    return null;
                }
            };

            const routeProvider = new HubClusterL4RouteProvider({
                hubUrl: tConfig.registry.url,
                selfNodeUid: enrolledIdentity.nodeUid,
                secret: tConfig.registry.secret
            });
            const routeReconciler = new ClusterL4RouteReconciler(enrolledIdentity.nodeUid, bindRoute);

            const peerPort = await membership.start(tConfig.cluster?.peerPort ?? DEFAULT_PEER_PORT);

            // Seed peers (9.5.5, DS-Lite outbound): dial these UNCONDITIONALLY each
            // sync, bypassing the lower-nodeUid-dials rule. A node that can only reach
            // out (behind DS-Lite / CGNAT) seeds its reachable peer (e.g. the public
            // Keyweb node) so the mesh link always forms home→public; the public node
            // then relays inbound L4 traffic back over that established channel.
            // When the seed carries a join token + CA pin (cross-Hub join, 9.5.12.2),
            // the dial runs the one-port bootstrap first: pin the peer's CA root, stage
            // its chain into the bootstrap trust set, then re-dial normally to authenticate.
            for (const seed of tConfig.cluster?.seedPeers ?? []) {
                const seedBootstrap = (seed.token !== undefined && seed.pinFingerprint !== undefined)
                    ? {
                        token: seed.token,
                        pinFingerprint: seed.pinFingerprint,
                        ownCaChain: ownChain,
                        onAcceptedCa: (chain: string[]): void => {
                            bootstrapTrust.push(...chain);
                        }
                    }
                    : undefined;

                membership.addSeedPeer(seed.host, seed.port, seedBootstrap);
                Logger.getLogger().info(`Cluster datapath seed peer registered (always dial${seedBootstrap !== undefined ? ', cross-Hub bootstrap' : ''}): ${seed.host}:${seed.port}`);
            }

            // Publish this node's own CA chain into the gossip so the cluster converges
            // on the full member-CA set (model (b) cross-trust): every node then trusts
            // every member's CA. Seeded once; the CA is stable within a run.
            if (ownChain.length > 0) {
                gossipStore.set(`ca:${enrolledIdentity.nodeUid}`, {
                    nodeUid: enrolledIdentity.nodeUid,
                    chain: ownChain,
                    rootFingerprint: new X509Certificate(ownChain[ownChain.length - 1]).fingerprint256
                });
            }

            const roster = new HubClusterPeerRoster({
                hubUrl: tConfig.registry.url,
                selfNodeUid: enrolledIdentity.nodeUid,
                secret: tConfig.registry.secret
            });

            const advertiseHost = tConfig.cluster?.advertiseHost ?? os.hostname();
            const syncIntervalMs = tConfig.cluster?.syncIntervalMs ?? DEFAULT_SYNC_INTERVAL_MS;

            // Announce our endpoint + overlay IP, refresh the route table from the
            // roster, dial the un-connected peers, then publish this node's L4 routes
            // and reconcile ingress listeners against the cluster-wide set. Best-effort
            // each interval.
            const syncOnce = async(): Promise<void> => {
                // The Hub-facing steps (roster announce/list) are best-effort: a Hub
                // outage — or a cross-Hub node whose own Hub is elsewhere — must NOT stop
                // the peer mesh from forming. Seed peers (the cross-Hub bootstrap join)
                // are dialed by membership.sync regardless, and gossip converges CAs over
                // the mesh, so a node can join a cluster whose roster it is not in.
                let peers: ClusterPeerInfo[] = [];

                try {
                    await roster.announce(advertiseHost, peerPort, overlayIp.length > 0 ? overlayIp : undefined);
                    peers = await roster.list();
                } catch (error) {
                    Logger.getLogger().warn('Cluster datapath roster announce/list failed (continuing; mesh forms via seeds + gossip)', error);
                }

                routeTable.applyRoster(peers);

                await membership.sync({list: (): Promise<ClusterPeerInfo[]> => Promise.resolve(peers)});

                // Anti-entropy round: converge the member-CA (and node) descriptors with
                // every connected peer, so a cross-Hub-joined peer's CA stays trusted.
                gossip.sync();

                try {
                    await routeProvider.publish(localRoutes);
                    await routeReconciler.reconcile(await routeProvider.list());
                    status.l4Tunnels = routeReconciler.activeCount();
                } catch (error) {
                    Logger.getLogger().warn('Cluster datapath route publish/reconcile failed (continuing; will retry next interval)', error);
                }
            };

            await syncOnce();

            setInterval((): void => {
                syncOnce().catch((error: unknown): void => {
                    Logger.getLogger().warn('Cluster datapath sync failed (will retry next interval)', error);
                });
            }, syncIntervalMs).unref();

            Logger.getLogger().info(`Cluster datapath mesh (${transportName}) listening on peer port ${peerPort} (advertising ${advertiseHost})`);
        } catch (error) {
            Logger.getLogger().error('Cluster datapath mesh failed to start (continuing without the mesh)', error);
        }
    }
})().catch((error: unknown): void => {
    // The logging framework may not be seated yet if boot fails this early,
    // so report to stderr and exit non-zero (lets the container restart).
    console.error('FlyingFish cluster datapath failed to start:', error);
    process.exit(1);
});