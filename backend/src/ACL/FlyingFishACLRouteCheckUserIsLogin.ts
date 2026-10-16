import {DefaultRouteCheckUserIsLogin} from '@stefanwerfling/figtree';
import {Request} from 'express';
import {SchemaRequestData} from 'flyingfish_schemas';

/** Login-only guard, independent of ACL policy and DB lookups. */
export class FlyingFishACLRouteCheckUserIsLogin {

    /**
     * Use the application session schema directly, retaining numeric user ids.
     * Figtree's runtime accepts a custom schema; its installed declaration types
     * that argument too narrowly to the default string-id schema.
     * @param request - the incoming request
     * @param sendAutoResponse - throw the framework's unauthorized error on failure
     */
    public static isLogin(request: Request, sendAutoResponse: boolean = false): boolean {
        const schema = SchemaRequestData as unknown as Parameters<typeof DefaultRouteCheckUserIsLogin>[2];

        return DefaultRouteCheckUserIsLogin(request, sendAutoResponse, schema);
    }

    /**
     * Route-check signature for authenticated endpoints with no global ACL right.
     * @param request - the incoming request
     */
    public static async check(request: Request): Promise<boolean> {
        return FlyingFishACLRouteCheckUserIsLogin.isLogin(request, true);
    }

}