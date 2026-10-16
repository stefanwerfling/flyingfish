import {LogEndpointLoader} from './Routes/LogEndpointLoader.js';
import {FlyingFishACLController} from './ACL/FlyingFishACLController.js';
import {ACL, BackendApp, Logger, MariaDBService, PluginService} from '@stefanwerfling/figtree';
import {ConfigOptions, DefaultArgs, SchemaDefaultArgs} from 'figtree-schemas';
import {DbLogTransport, PluginServiceNames} from 'flyingfish_core';
import os from 'os';
import path from 'path';
import {Schema} from 'vts';
import {CoreConfigBridge} from './Config/CoreConfigBridge.js';
import {HostInfoStore} from '../inc/HostInfo/HostInfoStore.js';
import {FlyingFishConfig} from './Config/FlyingFishConfig.js';
import {CoreDBConnectHook} from './Db/MariaDb/CoreDBConnectHook.js';
import {DBLoader} from './Db/MariaDb/DBLoader.js';
import {FirstInitSetupHook} from './Db/MariaDb/FirstInitSetupHook.js';
import {PluginEnableReconcileHook} from './Db/MariaDb/PluginEnableReconcileHook.js';
import {RouteLoader} from './Routes/RouteLoader.js';
import {FlyingFishHttpService} from './Server/FlyingFishHttpService.js';
import {BlacklistService} from './Service/BlacklistService.js';
import {DynDnsService} from './Service/DynDnsService.js';
import {HowIsMyPublicIpService} from './Service/HowIsMyPublicIpService.js';
import {IpLocationService} from './Service/IpLocationService.js';
import {IpService} from './Service/IpService.js';
import {LogRetentionService} from './Service/LogRetentionService.js';
import {NginxService} from './Service/NginxService.js';
import {SslCertService} from './Service/SslCertService.js';
import {UpnpNatService} from './Service/UpnpNatService.js';
import {HubRegistryService} from './Hub/HubRegistryService.js';
import {registerColocatedParts} from './Hub/PartCapabilityManifests.js';
import {PkiTrust} from './Hub/PkiTrust.js';
import {NginxStatusService} from './Service/NginxStatusService.js';
import {NodeTargetResolver} from '../inc/System/NodeTargetResolver.js';

/**
 * FlyingFishBackend
 *
 * The figtree application root for the FlyingFish backend. Replaces the
 * hand-wired boot sequence in the former `main.ts`: figtree's `BackendApp`
 * owns config loading, logging, the service lifecycle and graceful shutdown;
 * this subclass only declares which services make up FlyingFish.
 *
 * Strangler status: this first slice registers the database and HTTP server.
 * The remaining services (Nginx, DNS, DynDns, UPnP, SSL, IP location,
 * blacklist, HostInfoStore/Redis) are migrated onto `_serviceManager` incrementally.
 */
export class FlyingFishBackend extends BackendApp<DefaultArgs, ConfigOptions> {

    /**
     * Backend name.
     */
    public static NAME = 'flyingfish';

    /**
     * Constructor.
     */
    public constructor() {
        super(FlyingFishBackend.NAME);
    }

    /**
     * Return the config instance.
     * @return {FlyingFishConfig}
     * @protected
     */
    protected override _getConfigInstance(): FlyingFishConfig {
        const config = FlyingFishConfig.getInstance();
        config.setAppName(FlyingFishBackend.NAME);
        config.setAppTitle('FlyingFish');

        return config;
    }

    /**
     * Return the argument schema.
     * @return {Schema<DefaultArgs>|null}
     * @protected
     */
    protected override _getArgSchema(): Schema<DefaultArgs>|null {
        return SchemaDefaultArgs;
    }

    /**
     * Register the services.
     * @protected
     */
    protected override async _initServices(): Promise<void> {
        // Strangler bridge (config): seat the flyingfish_core Config singleton so
        // core code that reads `Config.getInstance().get()` (e.g. core's Logger)
        // sees the config the figtree boot loaded into FlyingFishConfig. Without
        // this, core reads an unseated plain Config (null) and falls back to
        // /var/log/flyingfish.
        CoreConfigBridge.seat();
        ACL.getInstance().addController(new FlyingFishACLController());

        // Feed the Hub's OWN logs into the central Log-Center store (area 'backend') so they
        // appear in the log UI next to the pushed part logs. Direct DB transport (no HTTP
        // self-loop); best-effort until the DB is up, recursion-guarded (see DbLogTransport).
        Logger.getLogger().add(new DbLogTransport({area: 'backend'}));

        // Plugin subsystem as a managed service: PluginService owns the figtree
        // PluginManager and runs scan/load in its start(). MariaDBService depends
        // on it (see below) so plugins are loaded before core's
        // `DBEntitiesLoader.loadEntities()` reads plugin-contributed entities.
        // pluginKey is pinned to 'flyingfish' because FlyingFish plugins declare
        // their manifest under the `flyingfish` package.json block (figtree
        // defaults the key to 'figtree'). Individual plugin load failures stay
        // non-fatal (PluginManager.load() catches per plugin); a scan failure
        // (e.g. missing node_modules) fails this Critical service and blocks the
        // dependent database boot.
        this._serviceManager.add(new PluginService(
            PluginServiceNames.backend,
            undefined,
            undefined,
            {
                appPath: path.resolve(),
                pluginKey: 'flyingfish'
            }
        ));

        this._serviceManager.add(
            new MariaDBService(
                DBLoader,
                undefined,
                // Start after the plugin service so plugin-contributed entities
                // are registered before loadEntities() runs.
                [ PluginService.NAME ],
                {
                    migrationsRun: true,
                    synchronize: false,
                    // Auto-baseline: databases from the former synchronize:true era
                    // (the `user` table exists but no `migrations` table yet) get
                    // InitialSchema stamped as applied instead of re-created, so
                    // existing v1.1.x installs upgrade without a schema clash.
                    baseline: {
                        legacyTable: 'user',
                        migrationName: 'InitialSchema1787961600000',
                        timestamp: 1787961600000
                    }
                },
                [ new CoreDBConnectHook(), new FirstInitSetupHook(), new PluginEnableReconcileHook() ]
            )
        );

        // Config is already loaded here (BackendApp loads it before
        // _initServices), so the conditional services below can gate on it.
        const config = FlyingFishConfig.getInstance().get();

        // Node PKI (v2 own-PKI epic 9.4): seed the CA pool (from the shared file the
        // pkiserver writes) + the revocation list so the HTTPS server's
        // _createServer can enable mTLS and the registry guard can authenticate
        // parts by their client certificate. Before the HTTP server is added/
        // started. Non-fatal (reading a file avoids a boot dependency on pkiserver).
        if (config?.pki?.caFile || config?.pki?.url) {
            await PkiTrust.init(config.pki.caFile, config.pki.url);
        }

        // HTTP server with the FlyingFish in-memory session store (Redis was
        // removed; all inter-service IPC now runs over HTTP).
        this._serviceManager.add(new FlyingFishHttpService(RouteLoader, undefined, undefined, {loader: LogEndpointLoader}));

        // NginxService keeps its singleton (the nginx reload route +
        // SslCertService call reload() on demand).
        this._serviceManager.add(NginxService.getInstance());

        this._serviceManager.add(new NginxStatusService());
        this._serviceManager.add(new IpLocationService());
        this._serviceManager.add(new BlacklistService());

        // Disk guard for the central Log-Center: prune the log store by age + row cap so
        // logs can never fill the disk (see LogRetentionService).
        this._serviceManager.add(new LogRetentionService());

        // Hub registry (v2 modular architecture): in-memory, no DB dependency.
        // Keeps its singleton so the registry routes reach the same instance.
        this._serviceManager.add(HubRegistryService.getInstance());

        // Self-register the co-located parts (the DNS server runs in this
        // process) directly with the Hub registry. Standalone part containers
        // (ddns/ssh/hostagent) POST their manifests over HTTP with the shared
        // registry secret instead.
        registerColocatedParts(HubRegistryService.getInstance().getRegistry(), os.hostname());

        // HowIsMyPublicIpService and IpService keep their singletons (consumers
        // read them on demand), so register those same instances here.
        this._serviceManager.add(HowIsMyPublicIpService.getInstance());
        this._serviceManager.add(IpService.getInstance());

        // SslCertService keeps its singleton (the SSL "run now" route reads it);
        // depends on nginx (reload). ACME DNS-01 now writes its temp records to
        // the shared DB table read by the standalone DNS server container.
        this._serviceManager.add(SslCertService.getInstance());

        // Conditional services: the former main.ts only started these when the
        // corresponding config flag was enabled.
        if (config?.upnpnat?.enable) {
            this._serviceManager.add(new UpnpNatService());
        }

        // DynDnsService keeps its singleton (HowIsMyPublicIpService triggers it +
        // the "run now" route reads it), so register that same instance here.
        if (config?.dyndnsclient?.enable) {
            this._serviceManager.add(DynDnsService.getInstance());
        }

        // HostInfoStore host/gateway facts are reported by the hostagent part over HTTP
        // (POST /json/router/host-info → HostInfoStore.setData). Re-point the HTTP->HTTPS
        // redirect at the node's resolved target IP whenever the host facts change
        // (the resolver honours the SystemConfig mode/override, Attach/Router epic).
        HostInfoStore.registerEvent((data): void => {
            if (data !== null) {
                void NodeTargetResolver.applyToRedirectHost();
            }
        });
    }

}