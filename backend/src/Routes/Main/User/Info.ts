import {UserServiceDB} from 'flyingfish_core';
import {SessionData, StatusCodes, UserInfoResponse} from 'flyingfish_schemas';
import {FlyingFishPermissions} from '../../../ACL/FlyingFishPermissions.js';

/**
 * Info
 */
export class Info {

    /**
     * getUserInfo
     */
    public static async getUserInfo(session: SessionData): Promise<UserInfoResponse> {
        if (session.user) {
            const user = await UserServiceDB.getInstance().findOne(session.user.userid);

            if (user) {
                // Effective global rights for the UI to gate on (RBAC epic 9.5.13): the
                // flat permission keys plus the derived role (`root` iff the `*` wildcard
                // is held, i.e. a superadmin). The sidebar hides a module whose read right
                // the user lacks; the backend still enforces every right independently.
                const rights = await FlyingFishPermissions.getInstance().rightsForUser(session.user.userid);

                return {
                    statusCode: StatusCodes.OK,
                    data: {
                        islogin: true,
                        user: {
                            id: user.id,
                            username: user.username,
                            email: user.email
                        },
                        role: rights.includes('*') ? 'root' : 'user',
                        rights: rights
                    }
                };
            }
        }

        return {
            statusCode: StatusCodes.INTERNAL_ERROR,
            msg: 'User not found!'
        };
    }

}