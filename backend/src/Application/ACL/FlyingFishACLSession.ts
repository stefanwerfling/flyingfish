import {DefaultRouteCheckUserIsLogin, DefaultRouteCheckUserIsLoginACL} from '@stefanwerfling/figtree';
import {Request, Response} from 'express';
import {SchemaRequestData, SchemaSessionData} from 'flyingfish_schemas';
import {FlyingFishACLController} from './FlyingFishACLController.js';

/** Session compatibility boundary: numeric FlyingFish ids, string ids in Figtree. */
export class FlyingFishACLSession {

    /**
     * Derive the ACL identity from the authenticated user on every request.
     * Existing sessions without a role remain valid; logged-out sessions lose their role.
     * @param session - the server-side session
     */
    public static prepare(session: unknown): void {
        if (SchemaSessionData.validate(session, []) && session.user) {
            session.user.role = session.user.isLogin === true
                ? FlyingFishACLController.roleForUser(session.user.userid)
                : undefined;
        }
    }

    /**
     * Delegate login and ACL enforcement to Figtree, adapting only the session id type.
     * @param request - the incoming request
     * @param response - the route response
     * @param aclRight - the right declared by the route
     */
    public static async checkLogin(request: Request, response: Response, aclRight?: string): Promise<boolean> {
        const adapted = FlyingFishACLSession._adaptRequest(request);

        if (aclRight === undefined) {
            return DefaultRouteCheckUserIsLogin(adapted, true);
        }

        return DefaultRouteCheckUserIsLoginACL(adapted, response, aclRight);
    }

    /**
     * Figtree's login predicate using FlyingFish's numeric-id session schema.
     * @param request - the incoming request
     */
    public static isLogin(request: Request): boolean {
        return DefaultRouteCheckUserIsLogin(FlyingFishACLSession._adaptRequest(request), false);
    }

    /**
     * Convert the session shape without changing the numeric ids used by application code.
     * @param request - the incoming request
     */
    private static _adaptRequest(request: Request): unknown {
        if (!SchemaRequestData.validate(request, []) || !request.session.user) {
            return {};
        }

        FlyingFishACLSession.prepare(request.session);

        return {
            session: {
                ...request.session,
                user: {...request.session.user, userid: String(request.session.user.userid)}
            }
        };
    }

}