import {
    DashboardInfoResponse,
    PublicIPBlacklistCheckResponse,
    SchemaDashboardInfoResponse,
    SchemaPublicIPBlacklistCheckResponse,
} from 'flyingfish_schemas';
import {NetFetch} from '../Net/NetFetch.js';

/**
 * Dashboard
 */
export class Dashboard {

    /**
     * getInfo
     */
    public static async getInfo(): Promise<DashboardInfoResponse> {
        return NetFetch.getData('/json/dashboard/info', SchemaDashboardInfoResponse);
    }

    /**
     * publicIpBlacklistCheck
     */
    public static async publicIpBlacklistCheck(): Promise<PublicIPBlacklistCheckResponse> {
        return NetFetch.getData('/json/dashboard/publicipblacklistcheck', SchemaPublicIPBlacklistCheckResponse);
    }


}