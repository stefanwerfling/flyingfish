import {ACLRight, ACLRole, IACLController} from '@stefanwerfling/figtree';
import {FlyingFishPermissions} from '../Server/FlyingFishPermissions.js';

/**
 * Adapt FlyingFish's database-backed user/group policy to Figtree's ACL registry.
 * The session role identifies the user's policy, not a snapshot of a single DB role:
 * all current group grants and scoped assignments remain resolved by PermissionService.
 */
export class FlyingFishACLController implements IACLController {

    private static readonly ROLE_PREFIX = 'flyingfish-user:';

    /**
     * Create the server-controlled policy identity for a local user.
     * @param userId - the local numeric user id
     */
    public static roleForUser(userId: number): ACLRole {
        return `${FlyingFishACLController.ROLE_PREFIX}${userId}`;
    }

    /**
     * Resolve a Figtree ACL request using the existing group/role data source.
     * @param role - the policy identity prepared from the authenticated session
     * @param right - the requested application right
     */
    public async checkAccess(role: ACLRole, right: ACLRight): Promise<boolean> {
        if (!role.startsWith(FlyingFishACLController.ROLE_PREFIX)) {
            return false;
        }

        const rawId = role.slice(FlyingFishACLController.ROLE_PREFIX.length);
        const userId = Number(rawId);

        if (!Number.isSafeInteger(userId) || userId <= 0 || String(userId) !== rawId) {
            return false;
        }

        return FlyingFishPermissions.getInstance().can(userId, right);
    }

}