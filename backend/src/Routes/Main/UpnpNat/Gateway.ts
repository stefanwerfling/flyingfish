import {StatusCodes, UpnpNatCurrentGatwayInfoResponse} from 'flyingfish_schemas';
import {HostInfoStore} from '../../../inc/HostInfo/HostInfoStore.js';

/**
 * Gateway
 */
export class Gateway {

    /**
     * getCurrentGatewayInfo
     */
    public static async getCurrentGatewayInfo(): Promise<UpnpNatCurrentGatwayInfoResponse> {
        const hostInfo = HostInfoStore.getData();

        if (hostInfo !== null) {
            return {
                statusCode: StatusCodes.OK,
                data: {
                    gatway_address: hostInfo.gateway,
                    gatwaymac_address: hostInfo.gatewaymac,
                    client_address: hostInfo.hostip
                }
            };
        }

        return {
            statusCode: StatusCodes.INTERNAL_ERROR
        };
    }

}