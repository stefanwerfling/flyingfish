import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {
    DefaultReturn,
    DomainDeleteResponse,
    DomainPermissionsResponse,
    DomainRecordDeleteResponse,
    DomainRecordSaveResponse,
    DomainResponse,
    DomainSaveResponse,
    SchemaDefaultReturn,
    SchemaDomainData,
    SchemaDomainDelete,
    SchemaDomainDeleteResponse,
    SchemaDomainPermissionDelete,
    SchemaDomainPermissionSave,
    SchemaDomainPermissionsRequest,
    SchemaDomainPermissionsResponse,
    SchemaDomainRecordDelete,
    SchemaDomainRecordDeleteResponse,
    SchemaDomainRecordSave,
    SchemaDomainRecordSaveResponse,
    SchemaDomainResponse,
    SchemaDomainSaveResponse,
    RightDomain
} from 'flyingfish_schemas';
import {FlyingFishRouteCheckUserLogin} from '../../Application/Server/FlyingFishRouteCheckUserLogin.js';
import {DomainAccess} from '../../ACL/DomainAccess.js';

import {List} from './Domain/List.js';
import {Delete as DomainDelete} from './Domain/Delete.js';
import {Permissions as DomainPermissions} from './Domain/Permissions.js';
import {Delete as DomainRecordDelete} from './Domain/Record/Delete.js';
import {Save as DomainRecordSave} from './Domain/Record/Save.js';
import {Save as DomainSave} from './Domain/Save.js';

/**
 * Domain
 */
export class Domain extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/domain/list',
            FlyingFishRouteCheckUserLogin,
            async(req): Promise<DomainResponse> => {
                return List.getDomains(await DomainAccess.fromRequest(req));
            },
            {
                description: 'Read the domain list',
                responseBodySchema: SchemaDomainResponse
            }
        );

        this._post(
            '/json/domain/save',
            FlyingFishRouteCheckUserLogin,
            async(req, _res, data): Promise<DomainSaveResponse> => {
                const body = data.body!;
                const access = await DomainAccess.fromRequest(req);

                if (body.id === 0) {
                    await access.require(RightDomain.domain_create);
                } else {
                    await access.require(RightDomain.domain_write, await DomainAccess.uuidForDomain(body.id));
                }

                return DomainSave.saveDomain(body);
            },
            {
                description: 'Save a domain',
                bodySchema: SchemaDomainData,
                responseBodySchema: SchemaDomainSaveResponse
            }
        );

        this._post(
            '/json/domain/delete',
            FlyingFishRouteCheckUserLogin,
            async(req, _res, data): Promise<DomainDeleteResponse> => {
                const access = await DomainAccess.fromRequest(req);
                await access.require(RightDomain.domain_delete, await DomainAccess.uuidForDomain(data.body!.id));

                return DomainDelete.deleteDomain(data.body!);
            },
            {
                description: 'Delete a domain',
                bodySchema: SchemaDomainDelete,
                responseBodySchema: SchemaDomainDeleteResponse
            }
        );

        this._post(
            '/json/domain/record/save',
            FlyingFishRouteCheckUserLogin,
            async(req, _res, data): Promise<DomainRecordSaveResponse> => {
                const body = data.body!;
                const domainId = body.record.id === 0 ? body.domain_id : await DomainAccess.recordDomain(body.record.id, body.domain_id);
                const access = await DomainAccess.fromRequest(req);
                await access.require(RightDomain.domain_write, await DomainAccess.uuidForDomain(domainId));

                return DomainRecordSave.saveDomainRecord(data.body!);
            },
            {
                description: 'Save a domain record',
                bodySchema: SchemaDomainRecordSave,
                responseBodySchema: SchemaDomainRecordSaveResponse
            }
        );

        this._post(
            '/json/domain/record/delete',
            FlyingFishRouteCheckUserLogin,
            async(req, _res, data): Promise<DomainRecordDeleteResponse> => {
                const domainId = await DomainAccess.recordDomain(data.body!.id);
                const access = await DomainAccess.fromRequest(req);
                await access.require(RightDomain.domain_write, await DomainAccess.uuidForDomain(domainId));

                return DomainRecordDelete.deleteDomainRecord(data.body!);
            },
            {
                description: 'Delete a domain record',
                bodySchema: SchemaDomainRecordDelete,
                responseBodySchema: SchemaDomainRecordDeleteResponse
            }
        );

        // Per-domain role grants (9.5.13). Managing a domain's permissions needs
        // domain.permissions.manage ON THAT domain; the grant itself is a cluster-global
        // rbac_role_assignment scoped by the domain's cluster uuid, so it gossips like a
        // node-group grant (see Domain/Permissions.ts).
        this._post(
            '/json/domain/permissions/list',
            FlyingFishRouteCheckUserLogin,
            async(req, _res, data): Promise<DomainPermissionsResponse> => {
                const access = await DomainAccess.fromRequest(req);
                await access.require(RightDomain.domain_permissions_manage, await DomainAccess.uuidForDomain(data.body!.domain_id));

                return DomainPermissions.list(data.body!);
            },
            {
                description: 'List the role grants scoped to a domain',
                bodySchema: SchemaDomainPermissionsRequest,
                responseBodySchema: SchemaDomainPermissionsResponse
            }
        );

        this._post(
            '/json/domain/permissions/save',
            FlyingFishRouteCheckUserLogin,
            async(req, _res, data): Promise<DefaultReturn> => {
                const access = await DomainAccess.fromRequest(req);
                await access.require(RightDomain.domain_permissions_manage, await DomainAccess.uuidForDomain(data.body!.domain_id));

                return DomainPermissions.save(data.body!);
            },
            {
                description: 'Grant a role to a group on a domain',
                bodySchema: SchemaDomainPermissionSave,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._post(
            '/json/domain/permissions/delete',
            FlyingFishRouteCheckUserLogin,
            async(req, _res, data): Promise<DefaultReturn> => {
                const access = await DomainAccess.fromRequest(req);
                await access.require(RightDomain.domain_permissions_manage, await DomainPermissions.assignmentUuid(data.body!.id));

                return DomainPermissions.delete(data.body!);
            },
            {
                description: 'Remove a role grant from a domain',
                bodySchema: SchemaDomainPermissionDelete,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        return super.getExpressRouter();
    }

}