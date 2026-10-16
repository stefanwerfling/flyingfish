import {ClusterBootstrapAcceptContext, ClusterDialBootstrap, ClusterPeerHandler, ClusterPeerTransportOptions, IClusterPeerTransport} from './ClusterPeerTransport.js';
import {ClusterBootstrapHandshake} from './ClusterBootstrapHandshake.js';
import {ClusterPeerAuthenticator} from './ClusterPeerAuthenticator.js';
import {ClusterPeerChannel} from './ClusterPeerChannel.js';
import {QuicNativeBinding, QuicNativePeer, QuicNativeTransport} from './ClusterQuicNativeBinding.js';
import {QuicStreamDuplex} from './QuicStreamDuplex.js';
import {caChainRootFingerprint} from './ClusterCaAggregate.js';

/**
 * The QUIC cluster peer transport (Cluster/Mesh epic 9.5.1): the primary,
 * NAT-friendly, connection-migrating transport, built on FlyingFish's own native
 * QUIC binding (quinn + rustls) behind the same {@link IClusterPeerTransport} shape
 * as the TCP-TLS and WSS transports. The native layer does the QUIC I/O and mutual
 * TLS but leaves chain validation off; this JS layer runs the shared
 * {@link ClusterPeerAuthenticator} on the surfaced peer certificate (verify against
 * the cluster CA + require the `flyingfish://cluster/<nodeUid>` purpose), then wraps
 * each peer's QUIC bi-stream in a {@link QuicStreamDuplex} → {@link ClusterPeerChannel},
 * so everything above the transport is unchanged. The native addon is injected, so
 * `core` never hard-depends on the native package.
 */
export class ClusterQuicPeerTransport implements IClusterPeerTransport {

    private readonly _native: QuicNativeTransport;

    private readonly _caChain: string[];

    private readonly _trustProvider?: () => string[];

    private readonly _bootstrap?: ClusterBootstrapAcceptContext;

    private _accepting = false;

    /**
     * How long the accept side keeps the bootstrap connection alive after its HELLO,
     * waiting for the dialer to close (its close is the proof our HELLO arrived),
     * before tearing down anyway. QUIC `close()` is abrupt (quinn CONNECTION_CLOSE),
     * so we must not close while our HELLO could still be in flight.
     */
    private static readonly BOOTSTRAP_DRAIN_TIMEOUT_MS = 3000;

    /**
     * @param options - this node's cluster identity + the trusted CA chain, and the
     *                   optional accept-side bootstrap context (one-port cross-Hub join)
     * @param binding - the loaded native QUIC addon
     */
    public constructor(options: ClusterPeerTransportOptions, binding: QuicNativeBinding) {
        this._native = new binding.QuicTransport(options.certificate, options.privateKey);
        this._caChain = options.caChain;
        this._trustProvider = options.trustProvider;
        this._bootstrap = options.bootstrap;
    }

    /**
     * The current trust anchor set: the live union of member CAs when a provider is
     * given (model (b) cross-trust), else this node's own static CA chain.
     */
    private _trust(): string[] {
        return this._trustProvider?.() ?? this._caChain;
    }

    /**
     * Listen for inbound QUIC peers, authenticating each before handing up a channel.
     * Returns the bound port (pass 0 for an OS-assigned one).
     * @param port - the UDP port to bind (0 = OS-assigned)
     * @param onPeer - called with each authenticated inbound peer channel
     */
    public async listen(port: number, onPeer: ClusterPeerHandler): Promise<number> {
        const bound = await this._native.listen(port);
        this._accepting = true;
        this._acceptLoop(onPeer).catch((): void => undefined);

        return bound;
    }

    /**
     * Connect to a peer over QUIC, authenticating it before returning the channel.
     * @param host - the peer host
     * @param port - the peer port
     */
    public async connect(host: string, port: number): Promise<ClusterPeerChannel> {
        const peer = await this._native.connect(host, port);
        const channel = await this._admit(peer);

        if (channel === null) {
            peer.close();
            throw new Error('ClusterQuicPeerTransport: peer identity not trusted');
        }

        return channel;
    }

    /**
     * Stop listening and close the endpoints.
     */
    public async close(): Promise<void> {
        this._accepting = false;
        await this._native.close();
    }

    /**
     * Accept inbound peers until the endpoint closes (acceptPeer then rejects).
     * @param onPeer - the accepted-peer handler
     */
    private async _acceptLoop(onPeer: ClusterPeerHandler): Promise<void> {
        while (this._accepting) {
            let peer: QuicNativePeer;

            try {
                // eslint-disable-next-line no-await-in-loop -- sequential accept
                peer = await this._native.acceptPeer();
            } catch {
                break;
            }

            // eslint-disable-next-line no-await-in-loop -- authenticate before the next accept
            const channel = await this._admit(peer).catch((): null => null);

            if (channel !== null) {
                onPeer(channel);
                continue;
            }

            // Untrusted peer. If a one-port bootstrap context is configured, admit it
            // just far enough to run the CA/token exchange (its CA is added to the
            // bootstrap trust set on success); it then re-dials normally to form the
            // mesh. Otherwise drop it.
            if (this._bootstrap !== undefined) {
                // eslint-disable-next-line no-await-in-loop -- bootstrap before the next accept
                await this._acceptBootstrap(peer, this._bootstrap).catch((): void => undefined);
            }

            peer.close();
        }
    }

    /**
     * Authenticate a native peer and, if trusted, wrap it in a channel.
     * @param peer - the native QUIC peer
     */
    private async _admit(peer: QuicNativePeer): Promise<ClusterPeerChannel | null> {
        const identity = await ClusterPeerAuthenticator.authenticatePem(peer.peerCertPem, this._trust());

        if (identity === null) {
            return null;
        }

        return new ClusterPeerChannel(new QuicStreamDuplex(peer), identity);
    }

    /**
     * The one-port bootstrap pre-flight (dialer side, Cluster/Mesh epic 9.5.12.2
     * model (b)): dial the peer over QUIC, exchange CA chains + our join token over
     * the very stream the mesh will later use, pin the peer's CA root against the
     * expected fingerprint, hand the pinned CA to the sink, then close. Returns true
     * only when the pin matched — the mutual trust material is then in place and the
     * next normal {@link connect} authenticates and forms the channel. The native
     * layer admits the connection without chain validation (accept-any verifiers), so
     * this runs before either side trusts the other.
     * @param host - the peer host
     * @param port - the peer port
     * @param dial - the dial-side bootstrap params (token, CA pin, own CA, sink)
     */
    public async bootstrap(host: string, port: number, dial: ClusterDialBootstrap): Promise<boolean> {
        let peer: QuicNativePeer;

        try {
            peer = await this._native.connect(host, port);
        } catch {
            return false;
        }

        try {
            const peerHello = await ClusterBootstrapHandshake.exchange(
                new QuicStreamDuplex(peer),
                {caChain: dial.ownCaChain, token: dial.token}
            );

            let trusted = false;

            if (peerHello !== null && caChainRootFingerprint(peerHello.caChain) === dial.pinFingerprint) {
                dial.onAcceptedCa(peerHello.caChain);
                trusted = true;
            }

            peer.close();

            return trusted;
        } catch {
            peer.close();

            return false;
        }
    }

    /**
     * The accept side of the one-port bootstrap on an untrusted inbound QUIC peer:
     * send our CA, read the peer's HELLO, and — only if it carries a valid join token
     * — hand its CA up to the bootstrap trust set. Then keep the connection alive
     * until the dialer closes (its close proves our HELLO was delivered), bounded by a
     * timeout, before the caller tears the connection down. The peer re-dials normally
     * afterwards to form the mesh.
     * @param peer - the untrusted inbound native QUIC peer
     * @param bootstrap - the accept-side bootstrap context
     */
    private async _acceptBootstrap(peer: QuicNativePeer, bootstrap: ClusterBootstrapAcceptContext): Promise<void> {
        const duplex = new QuicStreamDuplex(peer);

        const peerHello = await ClusterBootstrapHandshake.exchange(duplex, {caChain: bootstrap.ownCaChain});

        if (peerHello !== null && peerHello.token !== undefined && await bootstrap.validateToken(peerHello.token)) {
            bootstrap.onAcceptedCa(peerHello.caChain);
        }

        // QUIC close() is abrupt, so wait for the dialer to close first (it only does
        // so after reading our HELLO) — bounded, in case it never does.
        await Promise.race([
            duplex.whenClosed(),
            new Promise<void>((resolve): void => {
                setTimeout(resolve, ClusterQuicPeerTransport.BOOTSTRAP_DRAIN_TIMEOUT_MS).unref();
            })
        ]);
    }

}