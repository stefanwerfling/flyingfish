import {Logger} from '@stefanwerfling/figtree';
import {NftablesRouterConfig} from 'flyingfish_core';
import {loadNetfilterBinding, NetfilterNativeBinding} from 'flyingfish_netfilter/loader.mjs';

/**
 * Applies the resolved router config to the HOST network (Pi-router epic, Phase 2b)
 * via the native netfilter binding (`flyingfish_netfilter`, FlyingFish's own netlink
 * library): the binding programs the nftables ruleset over netlink + sets the forwarding
 * sysctls. Runs in the hostagent part's privileged (NET_ADMIN, host-net) container. The
 * binding + its loader/types live in the native package; this is the app-side glue that
 * maps the resolved config onto `applyRouter`.
 *
 * The native `applyRouter` replaces the whole FlyingFish ruleset atomically per call,
 * so each reconcile deterministically converges to the config.
 */
export class NetfilterApplier {

    private readonly _binding: NetfilterNativeBinding | null;

    /**
     * @param binding - the native binding (defaults to the loaded `flyingfish_netfilter`)
     */
    public constructor(binding?: NetfilterNativeBinding | null) {
        this._binding = binding === undefined ? loadNetfilterBinding() : binding;
    }

    /**
     * Whether the native binding is available (else apply is a logged no-op).
     */
    public isAvailable(): boolean {
        return this._binding !== null;
    }

    /**
     * Program the host nftables + forwarding sysctls for the given router config.
     * @param config - the resolved router config
     */
    public apply(config: NftablesRouterConfig): void {
        if (this._binding === null) {
            Logger.getLogger().warn('netfilter: native binding unavailable — ruleset NOT applied');

            return;
        }

        this._binding.applyRouter(config.wanInterface, config.lans, config.forward, config.forwards ?? []);
    }

}