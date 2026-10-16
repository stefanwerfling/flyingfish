/**
 * Unit tests for the backend HostInfoStore in-process store.
 *
 * HostInfoStore is now a plain static store for this node's host/gateway facts. The
 * facts are reported by the hostagent part over HTTP (POST /json/router/host-info,
 * schema-validated at the route layer) and land here via setData(); consumers
 * read getData() or subscribe with registerEvent(). The former Redis pub/sub
 * receiver (with its own schema validation) was removed. These tests cover the
 * store's set/get and event-fan-out semantics.
 */
import {HostInfo} from 'flyingfish_schemas';
import {HostInfoStore} from '../../src/inc/HostInfo/HostInfoStore.js';

const sampleData = (): HostInfo => {
    return {
        gatewaymac: 'aa:bb:cc:dd:ee:ff',
        network: '10.103.0.0/16',
        gateway: '10.103.0.1',
        interface: 'eth0',
        hostip: '10.103.0.3'
    };
};

describe('HostInfoStore store', () => {
    beforeEach(() => {
        HostInfoStore.setData(null);
    });

    test('setData stores host data readable via getData', () => {
        HostInfoStore.setData(sampleData());

        expect(HostInfoStore.getData()).toEqual(sampleData());
    });

    test('setData(null) clears the stored host data', () => {
        HostInfoStore.setData(sampleData());
        HostInfoStore.setData(null);

        expect(HostInfoStore.getData()).toBeNull();
    });

    test('registered events fire on setData', () => {
        let received: HostInfo | null = null;
        HostInfoStore.registerEvent((data) => {
            received = data;
        });

        HostInfoStore.setData(sampleData());

        expect(received).toEqual(sampleData());
    });
});
