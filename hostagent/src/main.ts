import {Args, Logger} from '@stefanwerfling/figtree';
import {
    DnsmasqConfig,
    HubLogTransport,
    PkiBootstrapSocketClient,
    PkiCaPurpose,
    PkiClientIdentity,
    PkiNodeClient,
    PkiNodeEnroller,
    PkiNodeFileStore,
    PkiNodeHttpTransport,
    startHubRegistration
} from 'flyingfish_core';
import {SchemaDefaultArgs} from 'figtree-schemas';
import {loadNetfilterBinding} from 'flyingfish_netfilter/loader.mjs';
import {buildHostagentCapabilityManifest} from 'flyingfish_schemas';
import * as fs from 'fs';
import os from 'os';
import path from 'path';
import {Config} from './inc/Config/Config.js';
import {DhcpClientRunner} from './inc/Wan/DhcpClientRunner.js';
import {WanConfigClient} from './inc/Wan/WanConfigClient.js';
import {WanIpv6Maintainer} from './inc/Wan/WanIpv6Maintainer.js';
import {WanMtuApplier} from './inc/Wan/WanMtuApplier.js';
import {WanLeaseReporter} from './inc/Wan/WanLeaseReporter.js';
import {HostRouteProbe} from './inc/Discovery/HostRouteProbe.js';
import {HostInfoReporter} from './inc/Discovery/HostInfoReporter.js';
import {HostMetricsCollector} from './inc/Discovery/HostMetricsCollector.js';
import {DhcpLeaseReporter} from './inc/Lan/DhcpLeaseReporter.js';
import {DnsmasqRunner} from './inc/Lan/DnsmasqRunner.js';
import {ensureLanAddress, ensureLanIpv6, ensureLanLinkUp, setLanNativeOps} from './inc/Lan/LanAddress.js';
import {KeaRunner} from './inc/Lan/KeaRunner.js';
import {LanConfigClient} from './inc/Lan/LanConfigClient.js';
import {HostInterfaceScanner} from './inc/Discovery/HostInterfaceScanner.js';
import {InterfaceReporter} from './inc/Discovery/InterfaceReporter.js';
import {NetfilterApplier} from './inc/Netfilter/NetfilterApplier.js';
import {NetfilterConfigClient} from './inc/Netfilter/NetfilterConfigClient.js';


/**
 * Main — the network-device router part: enrolls a PKI service identity, self-registers
 * with the Hub, then on an interval manages the host NICs by role — runs the WAN DHCP
 * client (udhcpc) on the `wan`-role interface (reporting its lease) and the LAN DHCP/RA
 * server (dnsmasq) on the `lan`-role interface (reporting its leases). No server of its
 * own; it is a pull+apply reconciler for both roles.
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

    // Ship this part's logs to the Hub's central Log-Center (the filterable log UI), so
    // events like the WAN IPv6 prefix GC/rotation show up there live. Best-effort transport
    // (batched, bounded, never blocks or recurses — see HubLogTransport).
    if (tConfig.registry) {
        Logger.getLogger().add(new HubLogTransport({
            hubUrl: tConfig.registry.url,
            secret: tConfig.registry.secret,
            area: 'hostagent'
        }));
    }

    Logger.getLogger().info('Start FlyingFish Hostagent ...');

    const commonName = tConfig.pki?.commonName ?? `hostagent@${os.hostname()}`;

    // Node PKI (own-PKI epic 9.4): enroll + auto-renew this node's own service cert.
    let nodeIdentity: PkiClientIdentity | undefined;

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
                    purpose: PkiCaPurpose.service,
                    commonName: commonName
                }
            );

            const identity = await enroller.ensure();

            nodeIdentity = {cert: identity.certificate, key: identity.privateKey};

            Logger.getLogger().info(`Hostagent PKI identity ready (nodeUid ${identity.nodeUid})`);
        } catch (error) {
            Logger.getLogger().error('Hostagent PKI enrollment failed (continuing without a node certificate)', error);
        }
    }

    // Announce this node to the Hub registry (part list). Optional and best-effort:
    // a failed registration (e.g. the backend is briefly unreachable during a
    // redeploy) must NOT crash the part. hostagent has no server of its own, so an
    // unhandled throw here would drain the event loop and exit — turning one blip
    // into a crash-loop. The heartbeat set up inside startHubRegistration re-registers
    // once the Hub is reachable again; if the initial call throws, the reconcile loop
    // below still runs and keeps the datapath alive.
    if (tConfig.registry) {
        try {
            await startHubRegistration(
                tConfig.registry.url,
                tConfig.registry.secret,
                buildHostagentCapabilityManifest(`hostagent@${os.hostname()}`),
                {identity: nodeIdentity}
            );
        } catch (error) {
            Logger.getLogger().warn('Hostagent Hub registration failed (continuing; will retry on heartbeat)', error);
        }
    }

    // Reconcile loop for BOTH roles: run udhcpc on the WAN interface (report its lease)
    // and dnsmasq on the LAN interface (report its leases); restart either when its
    // interface / config changes. Best-effort each interval.
    if (tConfig.registry) {
        const wanConfigClient = new WanConfigClient(tConfig.registry.url, tConfig.registry.secret);
        const wanReporter = new WanLeaseReporter(tConfig.registry.url, tConfig.registry.secret);
        const lanConfigClient = new LanConfigClient(tConfig.registry.url, tConfig.registry.secret);
        const lanReporter = new DhcpLeaseReporter(tConfig.registry.url, tConfig.registry.secret);
        const interfaceReporter = new InterfaceReporter(tConfig.registry.url, tConfig.registry.secret);
        const hostInfoReporter = new HostInfoReporter(tConfig.registry.url, tConfig.registry.secret);
        const hostMetricsCollector = new HostMetricsCollector();
        const netfilterClient = new NetfilterConfigClient(tConfig.registry.url, tConfig.registry.secret);
        // Load the native netfilter binding once and share it: the ruleset applier AND the
        // WAN path-MTU probe both live in it (the probe replaces the `ping -M do` shell-out).
        const netfilterBinding = loadNetfilterBinding();
        const netfilterApplier = new NetfilterApplier(netfilterBinding);
        // Let the LAN helpers use the native link/addr ops too (rtnetlink, no `ip` shell-out).
        setLanNativeOps(netfilterBinding);
        const intervalMs = tConfig.hostagent?.reconcileIntervalMs ?? Config.DEFAULT_RECONCILE_INTERVAL_MS;

        if (!netfilterApplier.isAvailable()) {
            Logger.getLogger().warn('Hostagent netfilter: native binding unavailable — running without applying the nftables ruleset');
        }

        let wanRunner: DhcpClientRunner | null = null;
        // Keeps the WAN's IPv6 addressing healthy across ISP prefix rotations (removes
        // black-hole deprecated prefixes → kernel purges their masqueraded conntrack).
        const wanIpv6Maintainer = new WanIpv6Maintainer(netfilterBinding);
        // Keeps the WAN NIC's MTU correct (manual or auto-probed) so the native `rt mtu`
        // MSS clamp matches the real upstream PMTU — fixes TCP streams stalling mid-transfer
        // behind a smaller-PMTU uplink (e.g. Telekom PPPoE = 1492). Auto-detection uses the
        // netfilter addon's native DF-ICMP probe (public resolvers as anchors); 0 = unknown →
        // the applier leaves the link untouched. Returns 0 if the binding/probe is missing.
        const wanMtuApplier = new WanMtuApplier(
            (): number => netfilterBinding?.probePathMtu?.(['1.1.1.1', '8.8.8.8', '9.9.9.9'], 1280, 1500, 500) ?? 0,
            {
                getMtu: (dev): number => netfilterBinding?.linkGetMtu?.(dev) ?? 0,
                setMtu: (dev, mtu): boolean => {
                    if (!netfilterBinding?.linkSetMtu) {
                        return false;
                    }

                    try {
                        netfilterBinding.linkSetMtu(dev, mtu);

                        return true;
                    } catch {
                        return false;
                    }
                }
            }
        );
        const lanRunners = new Map<string, DnsmasqRunner>();
        // The native RA sender takes IPv6 Router Advertisements over from dnsmasq (so we own
        // the NAT66 timing). Tracks iface → a params key, to (re)start only on change.
        const raState = new Map<string, string>();
        const nativeRaAvailable = typeof netfilterBinding?.raStart === 'function';
        // One Kea DHCPv6 process serves prefix delegation for ALL pd-server LANs (dnsmasq
        // can't delegate); it runs alongside dnsmasq (which keeps DHCPv4 + RA/SLAAC).
        const keaRunner = new KeaRunner();

        // WAN: run udhcpc on the wan-role interface.
        const reconcileWan = async(): Promise<void> => {
            const {wanInterface, wanMtu} = await wanConfigClient.fetchWan();

            if (wanInterface === '') {
                if (wanRunner !== null) {
                    wanRunner.stop();
                    wanRunner = null;
                }

                return;
            }

            // Keep the WAN NIC's MTU correct (manual override, or auto-probed path MTU) so the
            // `rt mtu` MSS clamp matches the real uplink — otherwise full-size segments stall.
            wanMtuApplier.reconcile(wanInterface, wanMtu);

            // Drop stale (deprecated) WAN IPv6 prefixes left behind by ISP prefix rotations,
            // so NAT66 never masquerades to a black-holed source (see WanIpv6Maintainer).
            wanIpv6Maintainer.reconcile(wanInterface);

            if (wanRunner === null || wanRunner.iface !== wanInterface) {
                if (wanRunner !== null) {
                    wanRunner.stop();
                }

                wanRunner = new DhcpClientRunner(wanInterface, (lease): void => {
                    Logger.getLogger().info(`Hostagent WAN: lease on ${lease.interface} ${lease.ipv4_address}/${lease.ipv4_prefix} via ${lease.gateway}`);
                    wanReporter.report(lease).catch((): void => {
                        // best-effort
                    });
                });
                wanRunner.start();

                Logger.getLogger().info(`Hostagent WAN: running udhcpc on ${wanInterface}`);
            }
        };

        // Start/restart the native IPv6 RA sender for a LAN (only when its params changed, so
        // the sender thread is not churned every reconcile). The router lifetime is kept above
        // the prefix lifetimes — the addon rejects an unsafe config — which is the NAT66 fix.
        const reconcileNativeRa = (iface: string, lan: {ipv6Mode: string; ipv6Ula: string; leaseSeconds: number; raRouterLifetime: number; raInterval: number;}): boolean => {
            const prefix = lan.ipv6Ula.split('/')[0];
            const preferred = lan.leaseSeconds > 0 ? lan.leaseSeconds : 3600;
            const valid = preferred;
            // Keep the router lifetime strictly above the prefix lifetimes (with headroom).
            const routerLifetime = Math.max(lan.raRouterLifetime > 0 ? lan.raRouterLifetime : 9000, valid + 600);
            const interval = lan.raInterval > 0 ? lan.raInterval : 60;
            // pd-server: set the RA Other-config flag so the downstream router keeps doing
            // DHCPv6-PD (requesting its delegated prefix) — nat66 is pure SLAAC (O off).
            const otherConfig = lan.ipv6Mode === 'pd-server';
            const key = `${prefix}|${routerLifetime}|${valid}|${preferred}|${interval}|${otherConfig}`;

            if (raState.get(iface) === key) {
                return true; // already advertising this exact config
            }

            try {
                netfilterBinding!.raStart!(iface, prefix, 64, routerLifetime, valid, preferred, 0, '', otherConfig, interval);
                raState.set(iface, key);
                Logger.getLogger().info(`Hostagent LAN: native RA on ${iface} (prefix ${prefix}/64, router-lifetime ${routerLifetime}s, interval ${interval}s, O=${otherConfig})`);

                return true;
            } catch (error) {
                // Could not take over RA → leave dnsmasq's RA on (never leave the link with NO
                // RA sender, which would expire downstream IPv6).
                Logger.getLogger().warn(`Hostagent LAN: could not start native RA on ${iface} — keeping dnsmasq RA`, error);

                return false;
            }
        };

        // LAN: run dnsmasq on the lan-role interface.
        const reconcileLan = async(): Promise<void> => {
            const lanConfigs = await lanConfigClient.fetchConfigs();
            const seen = new Set<string>();
            // LANs that have the native RA sender this cycle (others get it stopped below).
            const raWanted = new Set<string>();
            // pd-server LANs delegate ULA prefixes downstream via a single shared Kea.
            const pdInputs: {interface: string; ula: string; leaseSeconds: number;}[] = [];

            // One dnsmasq per LAN interface (each its own subnet + lease file, so their
            // leases don't clobber each other).
            for (const lanConfig of lanConfigs) {
                const iface = lanConfig.lanInterface;

                if (iface === '') {
                    continue;
                }

                // Carrier-skip: don't touch an interface that is GONE (e.g. an unplugged USB
                // NIC — configuring it would fail every `ip` call with "Cannot find device")
                // or has no live link (unplugged/flapping). Leave it out of `seen` so its
                // dnsmasq is stopped below. It is picked up again once a stable link returns.
                if (!HostInterfaceScanner.exists(iface)) {
                    continue;
                }

                ensureLanLinkUp(iface);

                if (!HostInterfaceScanner.hasCarrier(iface)) {
                    continue;
                }

                seen.add(iface);

                // Assign the LAN interface its static IP (up + addr) regardless of whether
                // DHCP is enabled — the interface must own its gateway address for routing
                // and for dnsmasq to bind to the subnet.
                ensureLanAddress(iface, lanConfig.address, lanConfig.prefix);

                // IPv6 (nat66/pd-server): assign the ULA /64 + ensure a link-local so
                // dnsmasq's RA can be sourced and hit the wire (else clients never get IPv6).
                ensureLanIpv6(iface, lanConfig.ipv6Mode, lanConfig.ipv6Ula);

                // pd-server: collect for the shared Kea DHCPv6-PD server (dnsmasq still
                // does RA/SLAAC on this interface for directly-attached clients).
                if (lanConfig.ipv6Mode === 'pd-server' && lanConfig.ipv6Ula !== '') {
                    pdInputs.push({interface: iface, ula: lanConfig.ipv6Ula, leaseSeconds: lanConfig.leaseSeconds});
                }

                // IPv6 RA: when the native sender is available, FlyingFish advertises the RA
                // itself (so we control the lifetimes — the NAT66 stability fix) and dnsmasq's
                // RA is switched OFF to avoid two senders on one link. Falls back to dnsmasq's
                // RA when the binding lacks raStart.
                const wantRa = lanConfig.raEnable &&
                    (lanConfig.ipv6Mode === 'nat66' || lanConfig.ipv6Mode === 'pd-server') &&
                    lanConfig.ipv6Ula !== '';

                // Only disable dnsmasq's RA if the native sender ACTUALLY took over — a failed
                // native start must fall back to dnsmasq RA, never leave the link with no RA.
                const nativeRa = nativeRaAvailable && wantRa && reconcileNativeRa(iface, lanConfig);

                if (nativeRa) {
                    raWanted.add(iface);
                }

                const dnsmasqConfig: DnsmasqConfig = {
                    ...lanConfig,
                    // Native RA owns the advertisement → stop dnsmasq from also sending it.
                    raEnable: nativeRa ? false : lanConfig.raEnable,
                    leaseFile: path.join(os.tmpdir(), `ff-lan-${iface}.leases`)
                };

                const existing = lanRunners.get(iface);

                if (existing && existing.matches(dnsmasqConfig)) {
                    continue;
                }

                if (existing) {
                    existing.stop();
                }

                const runner = new DnsmasqRunner(dnsmasqConfig, (leases): void => {
                    lanReporter.report(leases, iface).catch((): void => {
                        // best-effort
                    });
                });
                runner.start();
                lanRunners.set(iface, runner);

                Logger.getLogger().info(`Hostagent LAN: dnsmasq reconciled for ${iface} (enable=${dnsmasqConfig.enable})`);
            }

            // Stop dnsmasq for LAN interfaces that dropped out of the config.
            for (const [iface, runner] of lanRunners) {
                if (!seen.has(iface)) {
                    runner.stop();
                    lanRunners.delete(iface);
                    Logger.getLogger().info(`Hostagent LAN: dnsmasq stopped for removed interface ${iface}`);
                }
            }

            // Stop the native RA sender for interfaces that no longer want it (removed, RA
            // disabled, or mode changed) — so dnsmasq can take RA back / the link goes quiet.
            for (const iface of raState.keys()) {
                if (!raWanted.has(iface)) {
                    try {
                        netfilterBinding?.raStop?.(iface);
                    } catch {
                        // best-effort
                    }

                    raState.delete(iface);
                    Logger.getLogger().info(`Hostagent LAN: native RA stopped for ${iface}`);
                }
            }

            // Reconcile the shared Kea DHCPv6-PD server to the current pd-server LAN set.
            keaRunner.reconcile(pdInputs);
        };

        // Discovery: report the live host NIC list so the management UI can offer a
        // NIC select box (a hot-plugged USB NIC shows up within one interval).
        const reconcileInterfaces = async(): Promise<void> => {
            await interfaceReporter.report(HostInterfaceScanner.scan());
        };

        // Host info (absorbed from the former ff-himhip part): probe the default-route
        // host IP + gateway (+ gateway MAC via the neighbour table) and report it to the
        // Hub over HTTP (replaces HostInfoStore-over-Redis).
        const reconcileHostInfo = async(): Promise<void> => {
            const hostInfo = HostRouteProbe.probe(netfilterBinding);

            if (hostInfo !== null) {
                // Attach live host resource metrics (CPU/RAM/disk/load/temp) alongside
                // the host/gateway facts, so the dashboard Host card shows real figures.
                hostInfo.metrics = await hostMetricsCollector.collect();
                await hostInfoReporter.report(hostInfo);
            }
        };

        // Netfilter (absorbed from the former ff-netfilter part): pull the resolved
        // router config + program the host nftables ruleset via the native binding.
        const reconcileNetfilter = async(): Promise<void> => {
            const config = await netfilterClient.fetchConfig();

            if (config === null) {
                return;
            }

            netfilterApplier.apply(config);
        };

        const reconcileOnce = async(): Promise<void> => {
            await reconcileInterfaces();
            await reconcileHostInfo();
            await reconcileWan();
            await reconcileLan();
            await reconcileNetfilter();
        };

        await reconcileOnce().catch((error: unknown): void => {
            // The first reconcile is best-effort too: a transient failure (backend
            // not ready yet) must not exit the process before the interval below
            // takes over.
            Logger.getLogger().warn('Hostagent initial reconcile failed (will retry next interval)', error);
        });

        // NOT unref'd: this reconcile loop IS the daemon's reason to live. hostagent
        // has no listening server; if the interval were unref'd the process would
        // stay up only while a child (udhcpc/dnsmasq) happens to be running, so a
        // reconcile that spawns nothing (e.g. no roles assigned yet, or a transient
        // config-fetch failure) would drain the event loop and exit → crash-loop.
        // Keeping the timer ref'd lets the part ride out transient failures and
        // self-heal on the next tick. Docker stops it with SIGTERM.
        setInterval((): void => {
            reconcileOnce().catch((error: unknown): void => {
                Logger.getLogger().warn('Hostagent reconcile failed (will retry next interval)', error);
            });
        }, intervalMs);

        // Fast interface/traffic report: re-report the live NIC list (with fresh rx/tx byte
        // counters) every few seconds so the UI's in/out rate is smooth, WITHOUT running the
        // heavy reconcile (which re-applies the nftables ruleset — doing that every few
        // seconds would hiccup the datapath). unref'd: the main reconcile loop above is the
        // daemon's keep-alive.
        setInterval((): void => {
            reconcileInterfaces().catch((): void => {
                // best-effort
            });
        }, Config.DEFAULT_INTERFACE_REPORT_INTERVAL_MS).unref();
    }
})().catch((error: unknown): void => {
    console.error('FlyingFish hostagent failed to start:', error);
    process.exit(1);
});