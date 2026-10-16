import {ACL} from '@stefanwerfling/figtree';
import {Request} from 'express';
import {RbacResource} from 'flyingfish_core';
import {Role, SchemaRequestData, SessionUserData} from 'flyingfish_schemas';
import {FlyingFishPermissions} from './FlyingFishPermissions.js';
import {FlyingFishACLSession} from './FlyingFishACLSession.js';

/** Shared HTTP, WebSocket and resource-level ACL entry point. */
export class FlyingFishACLCheckUser {

    /**
     * Check effective global session rights, or freshly resolve an exact resource scope.
     * @param user - the authenticated session user
     * @param right - the requested permission
     * @param resource - optional domain/node-group scope
     */
    public static async check(user: SessionUserData | undefined, right: string, resource?: RbacResource): Promise<boolean> {
        if (user?.isLogin !== true || !Number.isSafeInteger(user.userid) || user.userid <= 0) {
            return false;
        }

        if (resource) {
            const rights = await FlyingFishPermissions.getInstance().rightsForUser(user.userid, resource);

            // A scoped wildcard authorizes this check only, never the global session.
            return ACL.getInstance().checkAccess(Role.user, right, rights);
        }

        if (!user.role || !user.rights) {
            return false;
        }

        return ACL.getInstance().checkAccess(user.role, right, user.rights);
    }

    /**
     * Resolve current policy for an authenticated HTTP request before checking access.
     * @param request - the incoming request
     * @param right - the requested permission
     * @param resource - optional resource scope
     */
    public static async checkRequest(request: Request, right: string, resource?: RbacResource): Promise<boolean> {
        if (!SchemaRequestData.validate(request, []) || request.session.user?.isLogin !== true) {
            return false;
        }

        await FlyingFishACLSession.prepare(request.session);

        return FlyingFishACLCheckUser.check(request.session.user, right, resource);
    }

}