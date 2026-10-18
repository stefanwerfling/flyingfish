/**
 * A resource a permission can be scoped to (RBAC epic 9.5.13/9.5.12.4): a type (e.g.
 * `domain`) and either a node-local int id (most resource types) or a cluster-stable UUID
 * (`uuid` — used by resource types identified the same way cluster-wide, e.g. `node-group`,
 * so a grant scoped to a node group means the same group on every node). A grant with an
 * empty resource type is global (applies to everything).
 */
export type RbacResource = {
    type: string;
    id: number;
} | {
    type: string;
    uuid: string;
};

/**
 * A role granted to (one of the user's) groups, with its scope. `resourceType` empty
 * (and `resourceId` 0, `resourceUuid` '') means a global grant. `roleId` is a
 * cluster-stable UUID (the policy is cluster-global); `resourceId` stays a node-local int
 * resource id, `resourceUuid` a cluster-stable UUID resource id (mutually exclusive with
 * `resourceId` — which one is meaningful depends on `resourceType`).
 */
export type RbacAssignment = {
    roleId: string;
    resourceType: string;
    resourceId: number;
    resourceUuid: string;
};

/**
 * The data the permission check needs, injected so the service is testable without a
 * database (the production implementation reads the rbac_* tables).
 */
export interface IRbacDataSource {

    /**
     * The ids (cluster-stable UUIDs) of the groups a user belongs to.
     * @param userId - the local user id
     */
    groupIdsForUser(userId: number): Promise<string[]>;

    /**
     * The role grants (with scope) of the given groups.
     * @param groupIds - the group ids (cluster-stable UUIDs)
     */
    assignmentsForGroups(groupIds: string[]): Promise<RbacAssignment[]>;

    /**
     * The permission keys held by the given roles.
     * @param roleIds - the role ids (cluster-stable UUIDs)
     */
    permissionKeysForRoles(roleIds: string[]): Promise<string[]>;
}

/**
 * The wildcard permission key held by the superadmin role — it satisfies any check.
 */
export const RBAC_PERMISSION_WILDCARD = '*';

/**
 * Resolves whether a user holds a permission (RBAC epic 9.5.13). A user's rights come
 * only through group membership: user → groups → role grants → roles → permissions.
 * A grant is either GLOBAL (empty resource type — applies to every check, this is how
 * superadmin works) or scoped to one resource (e.g. a `domain` id — applies only when
 * the check is for that exact resource). The `*` wildcard permission satisfies any
 * check. Pure logic over an injected {@link IRbacDataSource}.
 */
export class PermissionService {

    private readonly _source: IRbacDataSource;

    /**
     * @param source - the RBAC data source
     */
    public constructor(source: IRbacDataSource) {
        this._source = source;
    }

    /**
     * Whether the user may perform `permission`, optionally on a specific resource. A
     * global grant covers any resource; a resource-scoped grant applies only to the
     * given resource (and never to an unscoped check).
     * @param userId - the acting user
     * @param permission - the permission key required (e.g. `domain.write`)
     * @param resource - the resource the action targets, if any
     */
    public async can(userId: number, permission: string, resource?: RbacResource): Promise<boolean> {
        const keys = new Set(await this.rightsForUser(userId, resource));

        return keys.has(RBAC_PERMISSION_WILDCARD) || keys.has(permission);
    }

    /**
     * Effective permission keys from every matching group/role grant.
     * Global requests exclude scoped grants; resource requests include only global
     * grants and grants for the exact requested resource.
     * @param userId - the local user id
     * @param resource - optional resource scope
     */
    public async rightsForUser(userId: number, resource?: RbacResource): Promise<string[]> {
        const groupIds = await this._source.groupIdsForUser(userId);

        if (groupIds.length === 0) {
            return [];
        }

        const assignments = await this._source.assignmentsForGroups(groupIds);
        const roleIds = new Set<string>();

        for (const assignment of assignments) {
            if (PermissionService._applies(assignment, resource)) {
                roleIds.add(assignment.roleId);
            }
        }

        if (roleIds.size === 0) {
            return [];
        }

        return [...new Set(await this._source.permissionKeysForRoles(Array.from(roleIds)))];
    }

    /**
     * Snapshot current grants for a single list request, avoiding DB queries per domain.
     * @param userId - the local user id
     */
    public async snapshotForUser(userId: number): Promise<PermissionService> {
        const groups = await this._source.groupIdsForUser(userId);
        const assignments = await this._source.assignmentsForGroups(groups);
        const roles = [...new Set(assignments.map((assignment) => assignment.roleId))];
        const entries = await Promise.all(roles.map(async(role): Promise<[string, string[]]> =>
            [role, await this._source.permissionKeysForRoles([role])]));
        const permissions = new Map(entries);

        return new PermissionService({
            groupIdsForUser: async(id): Promise<string[]> => id === userId ? groups : [],
            assignmentsForGroups: async(): Promise<RbacAssignment[]> => assignments,
            permissionKeysForRoles: async(ids): Promise<string[]> => ids.flatMap((id) => permissions.get(id) ?? [])
        });
    }

    /**
     * Whether a grant applies to the current check: a global grant always does; a
     * scoped grant only when the check targets that exact resource.
     * @param assignment - the role grant
     * @param resource - the resource the check targets, if any
     */
    private static _applies(assignment: RbacAssignment, resource?: RbacResource): boolean {
        if (assignment.resourceType === '') {
            return true;
        }

        if (resource === undefined || assignment.resourceType !== resource.type) {
            return false;
        }

        if ('uuid' in resource) {
            return assignment.resourceUuid === resource.uuid;
        }

        // Guard against a UUID-scoped assignment (resourceId defaults to 0, unused)
        // coincidentally matching an id-shaped check for id 0.
        return assignment.resourceUuid === '' && assignment.resourceId === resource.id;
    }

}