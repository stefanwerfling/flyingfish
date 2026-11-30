import {Logger} from 'flyingfish_core';
import got from 'got';
import {ExtractSchemaResultType, Vts} from 'vts';

/**
 * Options for the answer objects, the api can have more fields than the ones read here.
 */
const SchemaIgnoreAdditionalItems = {
    objectSchema: {
        ignoreAdditionalItems: true
    }
};

/**
 * Schema for the InternetData ip answer.
 * Only the fields of the answer without an api key that are used here, the city, region, postal code and
 * coordinates come with a key and are not read.
 */
export const SchemaInternetDataIp = Vts.object({
    ip: Vts.string(),
    location: Vts.optional(Vts.object({
        continent_name: Vts.optional(Vts.string()),
        country: Vts.optional(Vts.string()),
        country_name: Vts.optional(Vts.string()),
        timezone: Vts.optional(Vts.string())
    }, SchemaIgnoreAdditionalItems)),
    asn: Vts.optional(Vts.object({
        asn: Vts.optional(Vts.number()),
        name: Vts.optional(Vts.string())
    }, SchemaIgnoreAdditionalItems))
}, SchemaIgnoreAdditionalItems);

/**
 * InternetDataIp
 */
export type InternetDataIp = ExtractSchemaResultType<typeof SchemaInternetDataIp>;

/**
 * InternetData
 * The lookup needs no api key (https://internetdata.io/terms, https://internetdata.io/privacy).
 */
export class InternetData {

    /**
     * Value of the "Ip Locate" setting that selects this provider.
     */
    public static readonly SETTING_KEY = 'internetdata.io';

    /**
     * location
     * @param ipAddress
     */
    public static async location(ipAddress: string): Promise<InternetDataIp|null> {
        try {
            const response = await got({
                url: `https://api.internetdata.io/${encodeURIComponent(ipAddress)}`,
                responseType: 'json',
                headers: {
                    Accept: 'application/json'
                }
            });

            if (response.body) {
                if (SchemaInternetDataIp.validate(response.body, [])) {
                    return response.body;
                }

                Logger.getLogger().warn(`InternetData::location: response is not validate schema by ip: ${ipAddress}!`);
            }
        } catch (e) {
            Logger.getLogger().error('InternetData::location:', e);
        }

        return null;
    }

}