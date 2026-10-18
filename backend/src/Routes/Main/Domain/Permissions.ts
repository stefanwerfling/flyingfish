import {RouteError} from '@stefanwerfling/figtree';
import {StatusCodes as HttpStatus} from 'figtree-schemas';
import {
    DomainServiceDB,
    RbacGroupServiceDB,
    RbacPermissionServiceDB,
    RbacRoleAssignmentDB,
    RbacRoleAssignmentServiceDB,
    RbacRolePermissionServiceDB,
    RbacRoleServiceDB
} from 'flyingfish_core';
import {
    DefaultReturn,
    DomainPermissionDelete,
    DomainPermissionSave,
    DomainPermissionsRequest,
    DomainPermissionsResponse,
    StatusCodes
} from 'flyingfish_schemas';
import {ClusterTombstoneRecorder} from '../../../Application/Hub/ClusterTombstoneRecorder.js';

/** The RBAC resource type for a reverse-proxy domain. */
const DOMAIN_RESOURCE_TYPE = 'domain';

/**
 * Per-domain role grants (Cluster/Mesh epic 9.5.13). A domain grant is a normal
 * rbac_role_assignment scoped by the domain's cluster-stable `cluster_uuid`
 * (resource_type `domain`, resource_uuid the domain uuid) — so it gossips across the
 * mesh and matches only on the node owning that domain, exactly like a node-group grant.
 * The caller's `domain.permissions.manage` right on the target domain is enforced by the
 * route guard before any method here runs.
 */
export class Permissions {

    /**
     * Resolve a node-local domain id to its cluster-stable uuid.
     * @param domainId - the node-local domain id
     */
    private static async _clusterUuid(domainId: number): Promise<string> {
        const domain = await DomainServiceDB.getInstance().findOne(domainId);

        if (!domain || domain.cluster_uuid === '') {
            throw new RouteError(HttpStatus.FORBIDDEN, 'Unknown domain');
        }

        return domain.cluster_uuid;
    }

    /**
     * The domain uuid a role grant is scoped to, for the manage-right guard on delete.
     * Rejects grants that are not domain-scoped so this endpoint can only touch its own.
     * @param assignmentId - the role-grant id
     */
    public static async assignmentUuid(assignmentId: string): Promise<string> {
        const assignment = await RbacRoleAssignmentServiceDB.getInstance().findOne(assignmentId);

        if (!assignment || assignment.resource_type !== DOMAIN_RESOURCE_TYPE || assignment.resource_uuid === '') {
            throw new RouteError(HttpStatus.FORBIDDEN, 'Unknown domain grant');
        }

        return assignment.resource_uuid;
    }

    /**
     * The groups, roles and current domain-scoped grants for the management UI.
     * @param data - the target domain
     */
    public static async list(data: DomainPermissionsRequest): Promise<DomainPermissionsResponse> {
        const clusterUuid = await Permissions._clusterUuid(data.domain_id);

        const groups = await RbacGroupServiceDB.getInstance().findAll();
        const roles = await RbacRoleServiceDB.getInstance().findAll();
        const permissions = await RbacPermissionServiceDB.getInstance().findAll();
        const rolePermissions = await RbacRolePermissionServiceDB.getInstance().findAll();
        const assignments = await RbacRoleAssignmentServiceDB.getInstance().findAll();

        const permissionKey = new Map(permissions.map((entry) => [entry.id, entry.permission_key]));
        const rightsByRole = new Map<string, string[]>();

        for (const rolePermission of rolePermissions) {
            const key = permissionKey.get(rolePermission.permission_id);

            if (key === undefined) {
                continue;
            }

            const list = rightsByRole.get(rolePermission.role_id) ?? [];
            list.push(key);
            rightsByRole.set(rolePermission.role_id, list);
        }

        const roleName = new Map(roles.map((entry) => [entry.id, entry.name]));
        const groupName = new Map(groups.map((entry) => [entry.id, entry.name]));

        return {
            statusCode: StatusCodes.OK,
            groups: groups.map((entry) => ({id: entry.id, name: entry.name, disabled: entry.disable})),
            roles: roles.map((entry) => ({id: entry.id, name: entry.name, rights: rightsByRole.get(entry.id) ?? []})),
            assignments: assignments
            .filter((entry) => entry.resource_type === DOMAIN_RESOURCE_TYPE && entry.resource_uuid === clusterUuid)
            .map((entry) => ({
                id: entry.id,
                group_id: entry.group_id,
                role_id: entry.role_id,
                role_name: roleName.get(entry.role_id) ?? '',
                group_name: groupName.get(entry.group_id) ?? ''
            }))
        };
    }

    /**
     * Grant a role to a group, scoped to this domain's cluster uuid.
     * @param data - the grant to create
     */
    public static async save(data: DomainPermissionSave): Promise<DefaultReturn> {
        const clusterUuid = await Permissions._clusterUuid(data.domain_id);

        const entity = new RbacRoleAssignmentDB();
        entity.group_id = data.group_id;
        entity.role_id = data.role_id;
        entity.resource_type = DOMAIN_RESOURCE_TYPE;
        entity.resource_id = 0;
        entity.resource_uuid = clusterUuid;
        await RbacRoleAssignmentServiceDB.getInstance().save(entity);

        return {statusCode: StatusCodes.OK};
    }

    /**
     * Remove a domain role grant. Records a gossip tombstone because the grant is a
     * cluster-global policy row — a plain local delete would be re-published forever by
     * every other node that already converged its copy (Cluster/Mesh epic 9.5.12.8).
     * @param data - the grant to remove
     */
    public static async delete(data: DomainPermissionDelete): Promise<DefaultReturn> {
        const result = await RbacRoleAssignmentServiceDB.getInstance().remove(data.id);

        if (result.affected) {
            await ClusterTombstoneRecorder.record(`rbac_role_assignment:${data.id}`);
        }

        return {statusCode: StatusCodes.OK};
    }

}