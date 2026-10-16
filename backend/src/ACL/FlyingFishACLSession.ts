import {SessionData, Role, SchemaSessionData} from 'flyingfish_schemas';
import {FlyingFishPermissions} from './FlyingFishPermissions.js';

/** Resolve current global grants into a session compatible with the application's ACL. */
export class FlyingFishACLSession {

    /**
     * Refresh role and rights from DB groups; scoped grants never become global rights.
     * @param session - the server-side session, including legacy sessions without ACL data
     */
    public static async prepare(session: unknown): Promise<void> {
        if (!SchemaSessionData.validate(session, []) || !session.user) {
            return;
        }

        const user = session.user;
        const userId = user.userid;
        Object.assign(user, {role: Role.guest, rights: []});

        if (user.isLogin !== true || !Number.isSafeInteger(userId) || userId <= 0) {
            return;
        }

        const rights = await FlyingFishPermissions.getInstance().rightsForUser(userId);

        // A concurrent logout or identity change must not restore old privileges.
        if (session.user !== user || user.isLogin !== true || user.userid !== userId) {
            return;
        }

        Object.assign(user, {role: rights.includes('*') ? Role.root : Role.user, rights: rights});
    }

    /**
     * Erase authorization data on logout or a failed login attempt.
     * @param session - the application session
     */
    public static clear(session: SessionData): void {
        if (session.user) {
            session.user.role = Role.guest;
            session.user.rights = [];
        }
    }

}