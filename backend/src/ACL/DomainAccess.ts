import {ACL, RouteError} from '@stefanwerfling/figtree';
import {StatusCodes} from 'figtree-schemas';
import {Request} from 'express';
import {DomainRecordServiceDB, DomainServiceDB, PermissionService} from 'flyingfish_core';
import {Role, SchemaRequestData} from 'flyingfish_schemas';
import {FlyingFishPermissions} from './FlyingFishPermissions.js';

/** Current request's domain policy, with no per-domain database lookups. */
export class DomainAccess {

    private constructor(private readonly _userId: number, private readonly _policy: PermissionService) {
    }

    /**
     * Load a fresh, user-isolated policy snapshot for this request.
     * @param request - the authenticated HTTP request
     */
    public static async fromRequest(request: Request): Promise<DomainAccess> {
        if (!SchemaRequestData.validate(request, []) || request.session.user?.isLogin !== true) {
            throw new RouteError(StatusCodes.UNAUTHORIZED, 'Login required');
        }

        const userId = request.session.user.userid;

        return new DomainAccess(userId, await FlyingFishPermissions.getInstance().snapshotForUser(userId));
    }

    /**
     * Evaluate global or exact-domain rights through the registered Figtree controller.
     * A domain is scoped by its cluster-stable UUID (9.5.13) — never its node-local int
     * id — so the grant means the same domain across the mesh.
     * @param right - the requested right
     * @param domainUuid - omit for global rights such as domain creation
     */
    public async can(right: string, domainUuid?: string): Promise<boolean> {
        const resource = domainUuid === undefined ? undefined : {type: 'domain', uuid: domainUuid};
        const rights = await this._policy.rightsForUser(this._userId, resource);

        return ACL.getInstance().checkAccess(Role.user, right, rights);
    }

    /**
     * Fail closed before a handler performs any mutation.
     * @param right - the requested right
     * @param domainUuid - optional exact domain scope (cluster-stable UUID)
     */
    public async require(right: string, domainUuid?: string): Promise<void> {
        if (!await this.can(right, domainUuid)) {
            throw new RouteError(StatusCodes.FORBIDDEN, 'User has no access to this domain');
        }
    }

    /**
     * Resolve a node-local domain id to its cluster-stable UUID for scoping a check.
     * @param domainId - the node-local domain id
     */
    public static async uuidForDomain(domainId: number): Promise<string> {
        const domain = await DomainServiceDB.getInstance().findOne(domainId);

        if (!domain || domain.cluster_uuid === '') {
            throw new RouteError(StatusCodes.FORBIDDEN, 'Unknown domain');
        }

        return domain.cluster_uuid;
    }

    /**
     * Resolve the real owner of a record, never trusting a client-supplied domain id.
     * @param recordId - existing record id
     * @param claimedDomainId - optional domain id supplied by the save request
     */
    public static async recordDomain(recordId: number, claimedDomainId?: number): Promise<number> {
        const record = await DomainRecordServiceDB.getInstance().findOne(recordId);

        if (!record || (claimedDomainId !== undefined && record.domain_id !== claimedDomainId)) {
            throw new RouteError(StatusCodes.FORBIDDEN, 'Record does not belong to this domain');
        }

        return record.domain_id;
    }

}