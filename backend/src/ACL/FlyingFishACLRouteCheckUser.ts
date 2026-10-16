import {RouteError} from '@stefanwerfling/figtree';
import {StatusCodes} from 'figtree-schemas';
import {Request, Response} from 'express';
import {FlyingFishACLCheckUser} from './FlyingFishACLCheckUser.js';
import {FlyingFishACLRouteCheckUserIsLogin} from './FlyingFishACLRouteCheckUserIsLogin.js';

/** Route ACL guard, following Kavula's separation of login and permission checks. */
export class FlyingFishACLRouteCheckUser {

    /**
     * Validate the login, then check the route's declared right through Figtree ACL.
     * @param request - the incoming request
     * @param _response - the route response
     * @param aclRight - the required right from the route description
     */
    public static async check(request: Request, _response: Response, aclRight?: string): Promise<boolean> {
        FlyingFishACLRouteCheckUserIsLogin.isLogin(request, true);

        if (aclRight && await FlyingFishACLCheckUser.checkRequest(request, aclRight)) {
            return true;
        }

        throw new RouteError(StatusCodes.FORBIDDEN, 'User has no access!');
    }

}