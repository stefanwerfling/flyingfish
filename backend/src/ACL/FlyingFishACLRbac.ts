import {ACLRbac, ACLRight, ACLRole} from '@stefanwerfling/figtree';
import {Rbac} from 'rbac-simple';
import {FlyingFishRights, Role, RightLog, RightDomain, RightRouter, RightNetwork, RightNat, RightDhcp, RightCluster, RightRbac, RightUsers} from 'flyingfish_schemas';

/** A named permission can contain more specific child permissions. */
type RightsTree = {[key: string]: RightsTree;};

/** Figtree role/right hierarchy plus the effective rights of the current user. */
export class FlyingFishACLRbac extends ACLRbac<Role, FlyingFishRights> {

    public static readonly ROLES = [Role.root, Role.user, Role.guest];

    public static readonly RIGHTS: RightsTree = {
        [RightLog.logs]: {[RightLog.logs_read]: {}},
        [RightDomain.domain]: {[RightDomain.domain_read]: {}, [RightDomain.domain_create]: {}, [RightDomain.domain_write]: {}, [RightDomain.domain_delete]: {}, [RightDomain.domain_permissions_manage]: {}},
        [RightRouter.router]: {[RightRouter.router_read]: {}},
        [RightNetwork.network]: {[RightNetwork.network_write]: {}},
        [RightNat.nat]: {[RightNat.nat_write]: {}},
        [RightDhcp.dhcp]: {[RightDhcp.dhcp_write]: {}},
        [RightCluster.cluster]: {[RightCluster.cluster_manage]: {}},
        [RightRbac.rbac]: {[RightRbac.rbac_manage]: {}},
        [RightUsers.users]: {[RightUsers.users_manage]: {}}
    };

    public static readonly ASSOCIATIONS: Record<Role, FlyingFishRights[]> = {
        [Role.root]: Object.keys(FlyingFishACLRbac.RIGHTS) as FlyingFishRights[],
        [Role.user]: [],
        [Role.guest]: []
    };

    public constructor() {
        super();
        this._rbac = new Rbac<Role, FlyingFishRights>(FlyingFishACLRbac.ROLES, FlyingFishACLRbac.RIGHTS, FlyingFishACLRbac.ASSOCIATIONS);
    }

    /**
     * Evaluate request-local grants without mutating the singleton's associations.
     * @param role - the application role, never an encoded user id
     * @param right - the requested permission
     * @param userRightList - effective rights resolved from the current DB policy
     */
    public override async checkAccess(role: ACLRole, right: ACLRight, userRightList?: ACLRight[]): Promise<boolean> {
        if (!FlyingFishACLRbac.ROLES.includes(role as Role)) {
            return false;
        }

        // Preserve the existing wildcard for custom/plugin rights as well as built-ins.
        if (role === Role.root || userRightList?.includes('*')) {
            return true;
        }

        if (userRightList?.length) {
            const tree: RightsTree = {...FlyingFishACLRbac.RIGHTS};

            // DB-defined permissions need not have a built-in enum. Register only
            // unknown keys at the root; known keys must retain their parent hierarchy.
            for (const key of [...userRightList, right]) {
                if (!FlyingFishACLRbac._contains(FlyingFishACLRbac.RIGHTS, key)) {
                    tree[key] = {};
                }
            }

            const associations = {...FlyingFishACLRbac.ASSOCIATIONS, [role]: userRightList};
            const rbac = new Rbac<Role, string>(FlyingFishACLRbac.ROLES, tree, associations);

            if (rbac.checkAccess(role as Role, right)) {
                return true;
            }
        }

        return super.checkAccess(role, right);
    }

    /**
     * Whether a key already belongs to the built-in hierarchy.
     * @param tree - the rights tree
     * @param right - the key to locate
     */
    private static _contains(tree: RightsTree, right: string): boolean {
        return Object.entries(tree).some(([key, children]) => key === right || FlyingFishACLRbac._contains(children, right));
    }

}