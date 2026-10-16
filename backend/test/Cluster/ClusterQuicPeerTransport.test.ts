/**
 * Unit tests for the QUIC cluster peer transport one-port bootstrap (Cluster/Mesh
 * epic 9.5.12.2, model (b) cross-Hub join), exercised against the REAL native
 * clusterquic binding over UDP loopback — so the QUIC stream lifecycle (the dialer's
 * HELLO opens the bi-stream, the accept side keeps the abruptly-closing connection
 * alive until the dialer closes so its HELLO is delivered) is covered, not just the
 * JS logic. Two nodes enrolled under SEPARATE cluster CAs can't authenticate
 * normally; after the bootstrap pre-flight each side has learned+trusts the other's
 * CA (the dialer pins the acceptor's root fingerprint), and a normal re-dial then
 * forms an authenticated mesh channel both ways.
 */
import {createRequire} from 'module';
import {
    caChainRootFingerprint,
    ClusterPeerChannel,
    ClusterQuicPeerTransport,
    PkiBootstrapTokenStore,
    PkiCaPurpose,
    PkiCaTree,
    PkiCaTreeResult,
    PkiCertificateBuilder,
    PkiEnrollmentService
} from 'flyingfish_core';

const require = createRequire(import.meta.url);
const quicBinding = require('flyingfish_clusterquic');

const SETTLE_MS = 500;
const KNOWN_TOKEN = 'join-token-cross-hub-xyz';

type TestNode = {nodeUid: string; certificate: string; privateKey: string;};

type TestCa = {tree: PkiCaTreeResult; service: PkiEnrollmentService; tokens: PkiBootstrapTokenStore; caChain: string[];};

describe('ClusterQuicPeerTransport one-port bootstrap (cluster/mesh 9.5.12.2)', () => {
    /**
     * Build an independent cluster CA (its own Hub), mirroring a separate site.
     * @param organization - the O= for this CA tree
     */
    const makeCa = async(organization: string): Promise<TestCa> => {
        const tree = await PkiCaTree.create({organization: organization});
        const tokens = new PkiBootstrapTokenStore();
        const service = new PkiEnrollmentService(tree, tokens);

        return {tree: tree, service: service, tokens: tokens, caChain: service.getCaChain(PkiCaPurpose.cluster)};
    };

    /**
     * Enroll a cluster node under a CA and return its identity + key.
     * @param ca - the CA to enroll under
     * @param commonName - the node common name
     */
    const enrollNode = async(ca: TestCa, commonName: string): Promise<TestNode> => {
        const {token} = ca.tokens.issue({purpose: PkiCaPurpose.cluster, autoApprove: true});
        const keys = await PkiCertificateBuilder.generateKeyPair();
        const csr = await PkiCertificateBuilder.createCsr(`CN=${commonName}`, keys);
        const request = await ca.service.enroll({csr: csr, bootstrapToken: token, commonName: commonName});
        const pem = await PkiCertificateBuilder.exportKeyPair(keys);

        return {nodeUid: request.nodeUid, certificate: request.issued!.certificate, privateKey: pem.privateKey};
    };

    test('two nodes under SEPARATE CAs cross-trust via the QUIC bootstrap, then mesh normally', async() => {
        // Two independent Hubs/CAs (home + keyweb).
        const caHub = await makeCa('FlyingFishHubCA');   // the existing cluster (acceptor)
        const caJoin = await makeCa('FlyingFishJoinCA'); // the joining node (dialer)

        const nodeHub = await enrollNode(caHub, 'quicHub');
        const nodeJoin = await enrollNode(caJoin, 'quicJoin');

        const bootstrapTrustHub: string[] = [];
        const bootstrapTrustJoin: string[] = [];

        // Acceptor (existing cluster): dynamic trust + the accept-side bootstrap context.
        const transportHub = new ClusterQuicPeerTransport({
            certificate: nodeHub.certificate,
            privateKey: nodeHub.privateKey,
            caChain: caHub.caChain,
            trustProvider: (): string[] => [...caHub.caChain, ...bootstrapTrustHub],
            bootstrap: {
                ownCaChain: caHub.caChain,
                validateToken: (token: string): boolean => token === KNOWN_TOKEN,
                onAcceptedCa: (chain: string[]): void => {
                    bootstrapTrustHub.push(...chain);
                }
            }
        }, quicBinding);

        // Joiner (dialer): dynamic trust, learns the hub CA during the pre-flight.
        const transportJoin = new ClusterQuicPeerTransport({
            certificate: nodeJoin.certificate,
            privateKey: nodeJoin.privateKey,
            caChain: caJoin.caChain,
            trustProvider: (): string[] => [...caJoin.caChain, ...bootstrapTrustJoin]
        }, quicBinding);

        let resolveInbound: (channel: ClusterPeerChannel) => void = (): void => undefined;
        const inboundOnHub = new Promise<ClusterPeerChannel>((resolve): void => {
            resolveInbound = resolve;
        });

        const port = await transportHub.listen(0, (channel): void => resolveInbound(channel));

        // Sanity: without the bootstrap, the joiner (foreign CA) would be refused — the
        // acceptor would run the bootstrap path instead of admitting. We go straight to
        // the bootstrap pre-flight the joining node runs.
        const trusted = await transportJoin.bootstrap('127.0.0.1', port, {
            token: KNOWN_TOKEN,
            pinFingerprint: caChainRootFingerprint(caHub.caChain),
            ownCaChain: caJoin.caChain,
            onAcceptedCa: (chain: string[]): void => {
                bootstrapTrustJoin.push(...chain);
            }
        });

        // Dialer pinned + accepted the hub CA.
        expect(trusted).toBe(true);
        expect(bootstrapTrustJoin.length).toBeGreaterThan(0);

        // Let the accept side finish processing the dialer's HELLO (token → onAcceptedCa).
        await new Promise((resolve): void => {
            setTimeout(resolve, SETTLE_MS);
        });

        // Acceptor learned + staged the joiner CA.
        expect(bootstrapTrustHub.length).toBeGreaterThan(0);

        // Now a NORMAL re-dial authenticates against the enlarged trust set both ways.
        const clientChannel = await transportJoin.connect('127.0.0.1', port);
        const serverChannel = await inboundOnHub;

        expect(clientChannel.identity.nodeUid).toBe(nodeHub.nodeUid);
        expect(clientChannel.identity.purpose).toBe(PkiCaPurpose.cluster);
        expect(serverChannel.identity.nodeUid).toBe(nodeJoin.nodeUid);

        // Messages flow both ways over the cross-Hub channel.
        const gotOnHub = new Promise<string>((resolve): void => {
            serverChannel.onMessage((message): void => resolve(Buffer.from(message).toString()));
        });
        clientChannel.send(Buffer.from('hello-from-join'));
        expect(await gotOnHub).toBe('hello-from-join');

        const gotOnJoin = new Promise<string>((resolve): void => {
            clientChannel.onMessage((message): void => resolve(Buffer.from(message).toString()));
        });
        serverChannel.send(Buffer.from('hello-from-hub'));
        expect(await gotOnJoin).toBe('hello-from-hub');

        clientChannel.close();
        await transportHub.close();
        await transportJoin.close();
    }, 30000);

    test('a wrong CA pin fails the bootstrap (no trust established)', async() => {
        const caHub = await makeCa('FlyingFishHubCA2');
        const caJoin = await makeCa('FlyingFishJoinCA2');
        const caOther = await makeCa('FlyingFishOtherCA2');

        const nodeHub = await enrollNode(caHub, 'quicHub2');
        const nodeJoin = await enrollNode(caJoin, 'quicJoin2');

        const bootstrapTrustHub: string[] = [];
        const bootstrapTrustJoin: string[] = [];

        const transportHub = new ClusterQuicPeerTransport({
            certificate: nodeHub.certificate,
            privateKey: nodeHub.privateKey,
            caChain: caHub.caChain,
            trustProvider: (): string[] => [...caHub.caChain, ...bootstrapTrustHub],
            bootstrap: {
                ownCaChain: caHub.caChain,
                validateToken: (token: string): boolean => token === KNOWN_TOKEN,
                onAcceptedCa: (chain: string[]): void => {
                    bootstrapTrustHub.push(...chain);
                }
            }
        }, quicBinding);

        const transportJoin = new ClusterQuicPeerTransport({
            certificate: nodeJoin.certificate,
            privateKey: nodeJoin.privateKey,
            caChain: caJoin.caChain
        }, quicBinding);

        const port = await transportHub.listen(0, (): void => undefined);

        // Pin the WRONG CA (caOther) — the acceptor presents caHub, so the pin mismatches.
        const trusted = await transportJoin.bootstrap('127.0.0.1', port, {
            token: KNOWN_TOKEN,
            pinFingerprint: caChainRootFingerprint(caOther.caChain),
            ownCaChain: caJoin.caChain,
            onAcceptedCa: (chain: string[]): void => {
                bootstrapTrustJoin.push(...chain);
            }
        });

        expect(trusted).toBe(false);
        expect(bootstrapTrustJoin.length).toBe(0);

        await transportHub.close();
        await transportJoin.close();
    }, 30000);
});
