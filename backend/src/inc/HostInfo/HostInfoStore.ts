import {HostInfo} from 'flyingfish_schemas';

export type onEventDataUpdate = (data: HostInfo|null) => void;

/**
 * HostInfoStore — how is my host ip. An in-process store for this node's host/gateway facts
 * (hostip, gateway, interface, gatewaymac). The data is reported by the `hostagent` part
 * over HTTP (`POST /json/router/host-info`); the former Redis pub/sub transport was
 * removed. Consumers (UpnpNat, DynDns, the dashboard, the HTTP→HTTPS redirect host) read
 * {@link HostInfoStore.getData} / subscribe via {@link HostInfoStore.registerEvent}.
 */
export class HostInfoStore {

    /**
     * data
     * @private
     */
    private static _data: HostInfo|null = null;

    /**
     * events
     * @private
     */
    private static _events: onEventDataUpdate[] = [];

    /**
     * getData
     */
    public static getData(): HostInfo|null {
        return HostInfoStore._data;
    }

    /**
     * setData
     * @param data
     */
    public static setData(data: HostInfo|null): void {
        HostInfoStore._data = data;

        for (const event of HostInfoStore._events) {
            event(HostInfoStore._data);
        }
    }

    /**
     * Register an event
     * @param {onEventDataUpdate} event
     */
    public static registerEvent(event: onEventDataUpdate): void {
        HostInfoStore._events.push(event);
    }

}
