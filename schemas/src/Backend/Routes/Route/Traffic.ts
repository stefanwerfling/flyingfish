import {ExtractSchemaResultType, Vts} from 'vts';
import {SchemaDefaultReturn} from '../../../Core/Server/Routes/DefaultReturn.js';

/**
 * Per-domain request rate, derived from the nginx access-log stream (not persisted).
 * `spark` is the trailing per-second request counts (oldest→newest); `reqPerSec` is the
 * recent average.
 */
export const SchemaRouteTrafficEntry = Vts.object({
    domain: Vts.string(),
    reqPerSec: Vts.number(),
    spark: Vts.array(Vts.number())
});

/**
 * RouteTrafficEntry
 */
export type RouteTrafficEntry = ExtractSchemaResultType<typeof SchemaRouteTrafficEntry>;

/**
 * SchemaRouteTrafficResponse
 */
export const SchemaRouteTrafficResponse = SchemaDefaultReturn.extend({
    list: Vts.array(SchemaRouteTrafficEntry)
});

/**
 * RouteTrafficResponse
 */
export type RouteTrafficResponse = ExtractSchemaResultType<typeof SchemaRouteTrafficResponse>;
