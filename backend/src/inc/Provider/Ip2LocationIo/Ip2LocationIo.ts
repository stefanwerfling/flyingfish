import {Logger} from 'flyingfish_core';
import got from 'got';
import {ExtractSchemaResultType, Vts} from 'vts';

/**
 * Options for the answer object, paid plans return more fields than the ones read here.
 */
const SchemaIgnoreAdditionalItems = {
    objectSchema: {
        ignoreAdditionalItems: true
    }
};

/**
 * Schema for IP2Location.io data, only the fields that are read here.
 */
export const SchemaIp2LocationIoData = Vts.object({
    ip: Vts.string(),
    country_code: Vts.or([Vts.string(), Vts.null()]),
    country_name: Vts.or([Vts.string(), Vts.null()]),
    region_name: Vts.or([Vts.string(), Vts.null()]),
    city_name: Vts.or([Vts.string(), Vts.null()]),
    latitude: Vts.or([Vts.number(), Vts.null()]),
    longitude: Vts.or([Vts.number(), Vts.null()]),
    zip_code: Vts.or([Vts.string(), Vts.null()]),
    time_zone: Vts.or([Vts.string(), Vts.null()]),
    asn: Vts.or([Vts.string(), Vts.null()]),
    as: Vts.or([Vts.string(), Vts.null()]),
    is_proxy: Vts.or([Vts.boolean(), Vts.null()])
}, SchemaIgnoreAdditionalItems);

/**
 * Ip2LocationIoData
 */
export type Ip2LocationIoData = ExtractSchemaResultType<typeof SchemaIp2LocationIoData>;

/**
 * Ip2LocationIo
 * Lookup against the IP2Location.io API (https://www.ip2location.io).
 * Without an api key it allows 1,000 lookups a day, a free api key allows 50,000 lookups a month.
 */
export class Ip2LocationIo {

    /**
     * Value of the "Ip Locate" setting that selects this provider.
     */
    public static readonly PROVIDER_NAME = 'ip2location.io';

    /**
     * Check an answer, an error answer or an unknown answer gives null.
     * @param {unknown} body
     * @return {Ip2LocationIoData|null}
     */
    public static parse(body: unknown): Ip2LocationIoData|null {
        if (SchemaIp2LocationIoData.validate(body, [])) {
            return body;
        }

        return null;
    }

    /**
     * location
     * @param {string} ipAddress
     * @param {string} apiKey optional, empty for none
     * @return {Ip2LocationIoData|null}
     */
    public static async location(ipAddress: string, apiKey: string = ''): Promise<Ip2LocationIoData|null> {
        try {
            const headers: Record<string, string> = {
                Accept: 'application/json'
            };

            if (apiKey !== '') {
                headers.Authorization = `Bearer ${apiKey}`;
            }

            const response = await got({
                url: `https://api.ip2location.io/?ip=${encodeURIComponent(ipAddress)}`,
                responseType: 'json',
                headers: headers
            });

            if (response.body) {
                const data = Ip2LocationIo.parse(response.body);

                if (data) {
                    return data;
                }

                Logger.getLogger().warn(`Ip2LocationIo::location: response is not validate schema by ip: ${ipAddress}!`);
            }
        } catch (e) {
            Logger.getLogger().error('Ip2LocationIo::location:', e);
        }

        return null;
    }

}