import {
    RbacAssignmentEntry,
    RbacCatalogResponse,
    RbacGroupEntry,
    RbacIdRequest,
    RbacMembershipEntry,
    RbacMembershipIdRequest,
    RbacOverviewResponse,
    RbacPermissionEntry,
    RbacRoleEntry,
    RbacRolePermissionEntry,
    SchemaDefaultReturn,
    SchemaRbacCatalogResponse,
    SchemaRbacOverviewResponse
} from 'flyingfish_schemas';
import {NetFetch} from '../Net/NetFetch.js';

/**
 * Rbac — client for the RBAC management API (epic 9.5.13). Reads the whole model and the
 * registry-derived permission catalog, and performs the CRUD that wires
 * module-right → role → group → user, i.e. "grant module X right Y to user N".
 */
export class Rbac {

    /**
     * getOverview — the whole RBAC model (groups, roles, permissions, bindings, grants).
     */
    public static async getOverview(): Promise<RbacOverviewResponse> {
        return NetFetch.getData('/json/rbac/overview', SchemaRbacOverviewResponse);
    }

    /**
     * getCatalog — the grantable permissions aggregated from registered parts.
     */
    public static async getCatalog(): Promise<RbacCatalogResponse> {
        return NetFetch.getData('/json/rbac/catalog', SchemaRbacCatalogResponse);
    }

    /**
     * saveGroup
     * @param entry - the group (empty id creates)
     */
    public static async saveGroup(entry: RbacGroupEntry): Promise<boolean> {
        await NetFetch.postData('/json/rbac/group/save', entry, SchemaDefaultReturn);
        return true;
    }

    /**
     * deleteGroup
     * @param id - the group id
     */
    public static async deleteGroup(id: RbacIdRequest): Promise<boolean> {
        await NetFetch.postData('/json/rbac/group/delete', id, SchemaDefaultReturn);
        return true;
    }

    /**
     * saveRole
     * @param entry - the role (empty id creates)
     */
    public static async saveRole(entry: RbacRoleEntry): Promise<boolean> {
        await NetFetch.postData('/json/rbac/role/save', entry, SchemaDefaultReturn);
        return true;
    }

    /**
     * deleteRole
     * @param id - the role id
     */
    public static async deleteRole(id: RbacIdRequest): Promise<boolean> {
        await NetFetch.postData('/json/rbac/role/delete', id, SchemaDefaultReturn);
        return true;
    }

    /**
     * savePermission — create/update a permission row (by key). The RBAC UI calls this
     * on-grant so a catalog permission becomes a real row before it is bound to a role.
     * @param entry - the permission (empty id creates)
     */
    public static async savePermission(entry: RbacPermissionEntry): Promise<boolean> {
        await NetFetch.postData('/json/rbac/permission/save', entry, SchemaDefaultReturn);
        return true;
    }

    /**
     * deletePermission
     * @param id - the permission id
     */
    public static async deletePermission(id: RbacIdRequest): Promise<boolean> {
        await NetFetch.postData('/json/rbac/permission/delete', id, SchemaDefaultReturn);
        return true;
    }

    /**
     * bindRolePermission — bind a permission to a role.
     * @param entry - the role↔permission binding (empty id creates)
     */
    public static async bindRolePermission(entry: RbacRolePermissionEntry): Promise<boolean> {
        await NetFetch.postData('/json/rbac/rolepermission/save', entry, SchemaDefaultReturn);
        return true;
    }

    /**
     * unbindRolePermission
     * @param id - the binding id
     */
    public static async unbindRolePermission(id: RbacIdRequest): Promise<boolean> {
        await NetFetch.postData('/json/rbac/rolepermission/delete', id, SchemaDefaultReturn);
        return true;
    }

    /**
     * saveAssignment — grant a role to a group (optionally resource-scoped).
     * @param entry - the assignment (empty id creates)
     */
    public static async saveAssignment(entry: RbacAssignmentEntry): Promise<boolean> {
        await NetFetch.postData('/json/rbac/assignment/save', entry, SchemaDefaultReturn);
        return true;
    }

    /**
     * deleteAssignment
     * @param id - the assignment id
     */
    public static async deleteAssignment(id: RbacIdRequest): Promise<boolean> {
        await NetFetch.postData('/json/rbac/assignment/delete', id, SchemaDefaultReturn);
        return true;
    }

    /**
     * saveMembership — add a user to a group.
     * @param entry - the membership (0 id creates)
     */
    public static async saveMembership(entry: RbacMembershipEntry): Promise<boolean> {
        await NetFetch.postData('/json/rbac/membership/save', entry, SchemaDefaultReturn);
        return true;
    }

    /**
     * deleteMembership
     * @param id - the membership id
     */
    public static async deleteMembership(id: RbacMembershipIdRequest): Promise<boolean> {
        await NetFetch.postData('/json/rbac/membership/delete', id, SchemaDefaultReturn);
        return true;
    }

}