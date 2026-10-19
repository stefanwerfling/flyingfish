import {
    RightRbac,
    DefaultReturn,
    RbacCatalogResponse,
    RbacOverviewResponse,
    SchemaDefaultReturn,
    SchemaRbacCatalogResponse,
    SchemaRbacAssignmentEntry,
    SchemaRbacGroupEntry,
    SchemaRbacIdRequest,
    SchemaRbacMembershipEntry,
    SchemaRbacMembershipIdRequest,
    SchemaRbacOverviewResponse,
    SchemaRbacPermissionEntry,
    SchemaRbacRoleEntry,
    SchemaRbacRolePermissionEntry,
    StatusCodes
} from 'flyingfish_schemas';
import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {
    RbacGroupDB,
    RbacGroupServiceDB,
    RbacPermissionDB,
    RbacPermissionServiceDB,
    RbacRoleAssignmentDB,
    RbacRoleAssignmentServiceDB,
    RbacRoleDB,
    RbacRolePermissionDB,
    RbacRolePermissionServiceDB,
    RbacRoleServiceDB,
    RbacUserGroupDB,
    RbacUserGroupServiceDB
} from 'flyingfish_core';

import {FlyingFishACLRouteCheckUser} from '../../ACL/FlyingFishACLRouteCheckUser.js';
import {ClusterTombstoneRecorder} from '../../Application/Hub/ClusterTombstoneRecorder.js';
import {HubRegistryService} from '../../Application/Hub/HubRegistryService.js';

/**
 * Rbac — the RBAC management API (epic 9.5.13, slice 4): CRUD over groups, roles,
 * permissions, role↔permission bindings, group↔role grants (scoped) and user↔group
 * memberships, plus a single overview read for the management UI. Every endpoint
 * requires the `rbac.manage` permission (the seeded superadmin holds `*`).
 */
export class Rbac extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/rbac/overview',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<RbacOverviewResponse> => {
                return {
                    statusCode: StatusCodes.OK,
                    groups: (await RbacGroupServiceDB.getInstance().findAll()).map((entry) => ({
                        id: entry.id, name: entry.name, description: entry.description, disable: entry.disable
                    })),
                    roles: (await RbacRoleServiceDB.getInstance().findAll()).map((entry) => ({
                        id: entry.id, name: entry.name, description: entry.description
                    })),
                    permissions: (await RbacPermissionServiceDB.getInstance().findAll()).map((entry) => ({
                        id: entry.id, permission_key: entry.permission_key, description: entry.description
                    })),
                    assignments: (await RbacRoleAssignmentServiceDB.getInstance().findAll()).map((entry) => ({
                        id: entry.id, group_id: entry.group_id, role_id: entry.role_id,
                        resource_type: entry.resource_type, resource_id: entry.resource_id, resource_uuid: entry.resource_uuid
                    })),
                    memberships: (await RbacUserGroupServiceDB.getInstance().findAll()).map((entry) => ({
                        id: entry.id, user_id: entry.user_id, group_id: entry.group_id
                    })),
                    rolePermissions: (await RbacRolePermissionServiceDB.getInstance().findAll()).map((entry) => ({
                        id: entry.id, role_id: entry.role_id, permission_id: entry.permission_id
                    }))
                };
            },
            {
                aclRight: RightRbac.rbac_manage,
                description: 'Read the whole RBAC model for management',
                responseBodySchema: SchemaRbacOverviewResponse
            }
        );

        // The grantable-permission catalog, aggregated from every REGISTERED part's
        // self-declared capability permissions (epic 9.5.13). No central hardcoding: a
        // module — including a third-party one — becomes grantable purely by registering a
        // manifest that declares its permissions. The admin UI binds these to roles.
        this._get(
            '/json/rbac/catalog',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<RbacCatalogResponse> => {
                const seen = new Set<string>();
                const permissions: RbacCatalogResponse['permissions'] = [];

                for (const part of HubRegistryService.getInstance().getRegistry().list()) {
                    for (const capability of part.manifest.capabilities) {
                        for (const permission of capability.permissions ?? []) {
                            if (seen.has(permission.key)) {
                                continue;
                            }

                            seen.add(permission.key);
                            permissions.push({
                                key: permission.key,
                                label: permission.label,
                                module: capability.key,
                                part_id: part.manifest.part.id,
                                part_name: part.manifest.part.name
                            });
                        }
                    }
                }

                return {statusCode: StatusCodes.OK, permissions: permissions};
            },
            {
                aclRight: RightRbac.rbac_manage,
                description: 'Read the registry-derived grantable permission catalog',
                responseBodySchema: SchemaRbacCatalogResponse
            }
        );

        this._post('/json/rbac/group/save', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const body = data.body!;
            const entity = body.id === '' ? new RbacGroupDB() : await RbacGroupServiceDB.getInstance().findOne(body.id) ?? new RbacGroupDB();
            entity.name = body.name;
            entity.description = body.description ?? '';
            entity.disable = body.disable ?? false;
            await RbacGroupServiceDB.getInstance().save(entity);

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Create/update a group', bodySchema: SchemaRbacGroupEntry, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/role/save', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const body = data.body!;
            const entity = body.id === '' ? new RbacRoleDB() : await RbacRoleServiceDB.getInstance().findOne(body.id) ?? new RbacRoleDB();
            entity.name = body.name;
            entity.description = body.description ?? '';
            await RbacRoleServiceDB.getInstance().save(entity);

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Create/update a role', bodySchema: SchemaRbacRoleEntry, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/permission/save', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const body = data.body!;
            const entity = body.id === '' ? new RbacPermissionDB() : await RbacPermissionServiceDB.getInstance().findOne(body.id) ?? new RbacPermissionDB();
            entity.permission_key = body.permission_key;
            entity.description = body.description ?? '';
            await RbacPermissionServiceDB.getInstance().save(entity);

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Create/update a permission', bodySchema: SchemaRbacPermissionEntry, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/assignment/save', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const body = data.body!;
            const entity = body.id === '' ? new RbacRoleAssignmentDB() : await RbacRoleAssignmentServiceDB.getInstance().findOne(body.id) ?? new RbacRoleAssignmentDB();
            entity.group_id = body.group_id;
            entity.role_id = body.role_id;
            entity.resource_type = body.resource_type ?? '';
            entity.resource_id = body.resource_id ?? 0;
            entity.resource_uuid = body.resource_uuid ?? '';
            await RbacRoleAssignmentServiceDB.getInstance().save(entity);

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Grant a role to a group (optionally resource-scoped)', bodySchema: SchemaRbacAssignmentEntry, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/membership/save', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const body = data.body!;
            const entity = body.id === 0 ? new RbacUserGroupDB() : await RbacUserGroupServiceDB.getInstance().findOne(body.id) ?? new RbacUserGroupDB();
            entity.user_id = body.user_id;
            entity.group_id = body.group_id;
            await RbacUserGroupServiceDB.getInstance().save(entity);

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Add a user to a group', bodySchema: SchemaRbacMembershipEntry, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/rolepermission/save', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const body = data.body!;
            const entity = body.id === '' ? new RbacRolePermissionDB() : await RbacRolePermissionServiceDB.getInstance().findOne(body.id) ?? new RbacRolePermissionDB();
            entity.role_id = body.role_id;
            entity.permission_id = body.permission_id;
            await RbacRolePermissionServiceDB.getInstance().save(entity);

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Bind a permission to a role', bodySchema: SchemaRbacRolePermissionEntry, responseBodySchema: SchemaDefaultReturn});

        // Deletes below record a gossip tombstone for their id (Cluster/Mesh epic
        // 9.5.12.8 fix) — group/role/permission/assignment/role-permission are all
        // cluster-global shared policy rows (see ClusterRbacConverger), so a plain local
        // delete would leave every other node's already-converged copy re-publishing
        // itself forever. `rbac_user_group` (membership) is node-local and never
        // gossiped, so its delete below does NOT tombstone.
        this._post('/json/rbac/group/delete', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const result = await RbacGroupServiceDB.getInstance().remove(data.body!.id);

            if (result.affected) {
                await ClusterTombstoneRecorder.record(`rbac_group:${data.body!.id}`);
            }

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Delete a group', bodySchema: SchemaRbacIdRequest, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/role/delete', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const result = await RbacRoleServiceDB.getInstance().remove(data.body!.id);

            if (result.affected) {
                await ClusterTombstoneRecorder.record(`rbac_role:${data.body!.id}`);
            }

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Delete a role', bodySchema: SchemaRbacIdRequest, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/permission/delete', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const result = await RbacPermissionServiceDB.getInstance().remove(data.body!.id);

            if (result.affected) {
                await ClusterTombstoneRecorder.record(`rbac_permission:${data.body!.id}`);
            }

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Delete a permission', bodySchema: SchemaRbacIdRequest, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/assignment/delete', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const result = await RbacRoleAssignmentServiceDB.getInstance().remove(data.body!.id);

            if (result.affected) {
                await ClusterTombstoneRecorder.record(`rbac_role_assignment:${data.body!.id}`);
            }

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Delete a role grant', bodySchema: SchemaRbacIdRequest, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/membership/delete', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            await RbacUserGroupServiceDB.getInstance().remove(data.body!.id);

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Remove a user from a group', bodySchema: SchemaRbacMembershipIdRequest, responseBodySchema: SchemaDefaultReturn});

        this._post('/json/rbac/rolepermission/delete', FlyingFishACLRouteCheckUser.check, async(_req, _res, data): Promise<DefaultReturn> => {
            const result = await RbacRolePermissionServiceDB.getInstance().remove(data.body!.id);

            if (result.affected) {
                await ClusterTombstoneRecorder.record(`rbac_role_permission:${data.body!.id}`);
            }

            return {statusCode: StatusCodes.OK};
        }, {aclRight: RightRbac.rbac_manage, description: 'Unbind a permission from a role', bodySchema: SchemaRbacIdRequest, responseBodySchema: SchemaDefaultReturn});

        return super.getExpressRouter();
    }

}