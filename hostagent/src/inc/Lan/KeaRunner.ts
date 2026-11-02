import {Logger} from '@stefanwerfling/figtree';
import {buildKeaDhcp6Config, deriveKeaPdLan, ipInCidr, KeaPdLan, parseKeaPdLeases} from 'flyingfish_core';
import {ChildProcess, spawn} from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {loadNetfilterBinding, NetfilterNativeBinding} from 'flyingfish_netfilter/loader.mjs';

/**
 * A pd-server LAN as the reconcile loop knows it (interface + its link ULA + the delegated
 * lifetime). The runner derives the Kea PD subnet/pool from the ULA.
 */
export type KeaPdInput = {
    interface: string;
    ula: string;
    leaseSeconds: number;
};

const KEA_CONF = path.join(os.tmpdir(), 'ff-kea-dhcp6.conf');

const KEA_LEASES = path.join(os.tmpdir(), 'ff-kea-leases6.csv');

/**
 * KeaRunner — runs ONE `kea-dhcp6` process serving DHCPv6 prefix delegation for all
 * `pd-server` LANs (Pi-router epic — ULA-PD server), and installs the routes to the
 * delegated prefixes ITSELF (Kea only delegates). dnsmasq cannot delegate prefixes, so Kea
 * runs alongside it (dnsmasq keeps DHCPv4 + RA/SLAAC for direct clients).
 *
 * Routing is done in code over the native netfilter binding (rtnetlink — no run_script hook,
 * no shell-out): the runner watches Kea's memfile lease database, and for each delegated
 * prefix (IA_PD) resolves the requesting router's link-local next-hop from the neighbour
 * table (by the lease's MAC) and installs the IPv6 route to it. Stale routes are removed when
 * their lease is gone. Runs in the hostagent (NET_ADMIN, host-net) container; real PD is only
 * verifiable against a PD-capable downstream router.
 */
export class KeaRunner {

    private _process: ChildProcess | null = null;

    private _currentKey = '';

    private _lans: KeaPdLan[] = [];

    private _watching = false;

    /**
     * How long (ms) to KEEP a delegated-prefix route after its lease last appeared, before
     * tearing it down. A grace window so a brief lease gap during the downstream router's
     * renewal does NOT drop its IPv6 — the route is only removed once the lease has been gone
     * for the whole window (the client has truly left), not the instant it misses one renewal.
     */
    private static readonly ROUTE_GRACE_MS = 2 * 60 * 60 * 1000;

    /**
     * Installed delegated-prefix routes, keyed `<prefix>/<len>` → the route detail (so a
     * changed next-hop re-installs, and a vanished lease is removed after the grace window).
     * `lastSeen` is the last time the lease was present (epoch ms).
     */
    private readonly _routes = new Map<string, {prefix: string; len: number; via: string; dev: string; lastSeen: number;}>();

    /**
     * Native rtnetlink binding for route add/del + neighbour lookup (loaded once). When it or
     * its methods are unavailable, PD routing is skipped (no `ip` shell-out fallback).
     */
    private readonly _binding: NetfilterNativeBinding | null = loadNetfilterBinding();

    /**
     * Reconcile the running Kea to the given pd-server LAN set: (re)start it when the set
     * changes, stop it when there are none, and (re)sync the delegated-prefix routes each
     * call (so a route missed because the neighbour was not yet known is retried). Best-effort.
     * @param inputs - the pd-server LANs (interface + link ULA + lease seconds)
     */
    public reconcile(inputs: KeaPdInput[]): void {
        const pdLans = inputs
            .map((input) => deriveKeaPdLan(input.interface, input.ula, input.leaseSeconds))
            .filter((lan): lan is KeaPdLan => lan !== null);

        this._lans = pdLans;

        const key = JSON.stringify(pdLans);

        if (key !== this._currentKey || (pdLans.length > 0 && this._process === null)) {
            this._currentKey = key;
            this._restart(pdLans);
        }

        // Re-sync routes every reconcile (retries any that could not resolve a next-hop yet).
        if (pdLans.length > 0) {
            this._syncRoutes().catch((): void => {
                // best-effort
            });
        }
    }

    /**
     * Stop Kea + the lease watcher and drop the installed routes.
     */
    public stop(): void {
        if (this._watching) {
            fs.unwatchFile(KEA_LEASES);
            this._watching = false;
        }

        if (this._process !== null) {
            this._process.removeAllListeners('close');
            this._process.kill();
            this._process = null;
        }

        for (const [, route] of this._routes) {
            this._routeDel(route.prefix, route.len, route.dev);
        }

        this._routes.clear();
    }

    /**
     * Install/replace an IPv6 route via the native rtnetlink binding. Returns false when the
     * binding is unavailable (PD routing is then skipped — no `ip` fallback).
     * @param prefix - the delegated prefix network address
     * @param len - the prefix length
     * @param via - the next-hop link-local
     * @param dev - the LAN interface
     */
    private _routeReplace(prefix: string, len: number, via: string, dev: string): boolean {
        if (typeof this._binding?.routeReplaceV6 !== 'function') {
            return false;
        }

        try {
            this._binding.routeReplaceV6(prefix, len, via, dev);

            return true;
        } catch (error) {
            Logger.getLogger().warn(`Hostagent PD: native route add failed for ${prefix}/${len}`, error);

            return false;
        }
    }

    /**
     * Delete an IPv6 route via the native binding (no-op when unavailable; no `ip` fallback).
     * @param prefix - the delegated prefix network address
     * @param len - the prefix length
     * @param dev - the LAN interface
     */
    private _routeDel(prefix: string, len: number, dev: string): void {
        if (typeof this._binding?.routeDelV6 !== 'function') {
            return;
        }

        try {
            this._binding.routeDelV6(prefix, len, dev);
        } catch {
            // best-effort
        }
    }

    /**
     * Resolve a downstream router's link-local next-hop on `dev` by its MAC, via the native
     * neighbour table (no `ip` shell-out). Returns '' when the binding or the entry is absent.
     * @param dev - the LAN interface
     * @param hwaddr - the requesting router's MAC (from the Kea lease)
     */
    private _nextHopFor(dev: string, hwaddr: string): string {
        if (typeof this._binding?.neighList !== 'function' || hwaddr === '') {
            return '';
        }

        const want = hwaddr.toLowerCase();

        try {
            const entry = this._binding.neighList(dev)
                .find((neigh) => neigh.lladdr.toLowerCase() === want && neigh.address.toLowerCase().startsWith('fe80:'));

            return entry?.address ?? '';
        } catch {
            return '';
        }
    }

    /**
     * (Re)start Kea for the given LAN set, or stop it when empty.
     * @param pdLans - the resolved pd-server LANs
     */
    private _restart(pdLans: KeaPdLan[]): void {
        this.stop();

        if (pdLans.length === 0) {
            return;
        }

        // Kea needs its runtime dirs to exist for the PID/lock files (/run/kea, a tmpfs
        // recreated each boot) and the persisted server DUID (/var/lib/kea); create them
        // best-effort so kea-dhcp6 doesn't fatal on start.
        for (const dir of ['/run/kea', '/var/lib/kea']) {
            try {
                fs.mkdirSync(dir, {recursive: true});
            } catch {
                // best-effort
            }
        }

        fs.writeFileSync(KEA_CONF, buildKeaDhcp6Config(pdLans, KEA_LEASES));

        this._process = spawn('kea-dhcp6', ['-c', KEA_CONF], {stdio: ['ignore', 'ignore', 'pipe']});

        this._process.stderr?.on('data', (chunk: Buffer): void => {
            Logger.getLogger().silly(`kea-dhcp6: ${chunk.toString().trim()}`);
        });

        this._process.on('error', (error: Error): void => {
            Logger.getLogger().error('Hostagent PD: kea-dhcp6 failed to start', error);
        });

        this._process.on('close', (code: number | null): void => {
            Logger.getLogger().warn(`Hostagent PD: kea-dhcp6 exited (code ${code}); restarting in 5s`);
            this._process = null;
            this._currentKey = '';
            setTimeout((): void => this._restart(this._lans), 5000).unref();
        });

        if (!this._watching) {
            this._watching = true;
            fs.watchFile(KEA_LEASES, {interval: 5000}, (): void => {
                this._syncRoutes().catch((): void => {
                    // best-effort
                });
            });
        }

        Logger.getLogger().info(`Hostagent PD: kea-dhcp6 delegating on ${pdLans.map((lan) => lan.interface).join(', ')}`);
    }

    /**
     * Reconcile the delegated-prefix routes to Kea's current leases: add/update a route for
     * each delegated prefix (via the requesting router's link-local, by MAC) and remove
     * routes whose lease is gone. Best-effort — a prefix whose next-hop can't be resolved
     * yet is retried on the next lease-file change / reconcile.
     */
    private async _syncRoutes(): Promise<void> {
        let csv: string;

        try {
            csv = await fs.promises.readFile(KEA_LEASES, 'utf8');
        } catch {
            return;
        }

        const desired = new Set<string>();
        const now = Date.now();

        for (const lease of parseKeaPdLeases(csv)) {
            const lan = this._lans.find((entry) => ipInCidr(lease.prefix, `${entry.poolPrefix}/${entry.poolPrefixLength}`));

            if (lan === undefined || lease.hwaddr === '') {
                continue;
            }

            const routeKey = `${lease.prefix}/${lease.prefixLength}`;
            desired.add(routeKey);

            // The lease is present → refresh its grace clock even if the route is unchanged.
            const tracked = this._routes.get(routeKey);

            if (tracked !== undefined) {
                tracked.lastSeen = now;
            }

            // Resolve the downstream router's link-local next-hop from the neighbour table
            // (native, by the lease's MAC); the route WRITE is native too.
            const nextHop = this._nextHopFor(lan.interface, lease.hwaddr);

            if (nextHop === '' || tracked?.via === nextHop) {
                continue;
            }

            if (this._routeReplace(lease.prefix, lease.prefixLength, nextHop, lan.interface)) {
                this._routes.set(routeKey, {prefix: lease.prefix, len: lease.prefixLength, via: nextHop, dev: lan.interface, lastSeen: now});
                Logger.getLogger().info(`Hostagent PD: routed ${routeKey} via ${nextHop} dev ${lan.interface}`);
            }
        }

        // Remove routes only once their lease has been gone for the whole grace window — a
        // single missed renewal must NOT drop downstream IPv6 (see ROUTE_GRACE_MS).
        for (const [routeKey, route] of [...this._routes]) {
            if (!desired.has(routeKey) && (now - route.lastSeen) > KeaRunner.ROUTE_GRACE_MS) {
                this._routeDel(route.prefix, route.len, route.dev);
                this._routes.delete(routeKey);
                Logger.getLogger().info(`Hostagent PD: removed stale route ${routeKey} (lease gone > grace window)`);
            }
        }
    }

}
