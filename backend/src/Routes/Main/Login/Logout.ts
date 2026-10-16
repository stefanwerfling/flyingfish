import {FlyingFishACLSession} from '../../../ACL/FlyingFishACLSession.js';
import {Logger} from '@stefanwerfling/figtree';
import {DefaultReturn, SessionData, StatusCodes} from 'flyingfish_schemas';

/**
 * Logout
 */
export class Logout {

    /**
     * logout
     * @param session
     */
    public static async logout(session: SessionData): Promise<DefaultReturn> {
        if (session.user) {
            session.user.userid = 0;
            session.user.isLogin = false;
            FlyingFishACLSession.clear(session);
        }

        Logger.getLogger().info('Logout success by session: %s', session.id);

        return {
            statusCode: StatusCodes.OK
        };
    }

}