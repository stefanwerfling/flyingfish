import {DomainAccess} from '../../../ACL/DomainAccess.js';
import {DomainRecordServiceDB, DomainServiceDB} from 'flyingfish_core';
import {
    RightDomain,
    DomainData,
    DomainRecord,
    DomainResponse,
    StatusCodes
} from 'flyingfish_schemas';

/**
 * List
 */
export class List {

    /**
     * getDomains
     */
    public static async getDomains(access: DomainAccess | null): Promise<DomainResponse> {
        const domainList: DomainData[] = [];
        const domains = await DomainServiceDB.getInstance().findAll();

        for await (const domain of domains) {
            if (access !== null && !await access.can(RightDomain.domain_read, domain.cluster_uuid)) {
                continue;
            }
            const recordList: DomainRecord[] = [];

            const records = await DomainRecordServiceDB.getInstance().findAllByDomain(domain.id);

            for (const record of records) {
                recordList.push({
                    id: record.id,
                    type: record.dtype,
                    class: record.dclass,
                    ttl: record.ttl,
                    value: record.dvalue,
                    update_by_dnsclient: record.update_by_dnsclient,
                    follow_node: record.follow_node,
                    last_update: record.last_update
                });
            }

            domainList.push({
                id: domain.id,
                name: domain.domainname,
                fix: domain.fixdomain,
                recordless: domain.recordless,
                disable: domain.disable,
                records: recordList,
                parent_id: domain.parent_id,
                cluster_priority: domain.cluster_priority,
                access: access === null ? undefined : {
                    write: await access.can(RightDomain.domain_write, domain.cluster_uuid),
                    delete: await access.can(RightDomain.domain_delete, domain.cluster_uuid),
                    manage_permissions: await access.can(RightDomain.domain_permissions_manage, domain.cluster_uuid)
                }
            });
        }

        const visible = new Set(domainList.map((domain) => domain.id));

        for (const domain of domainList) {
            if (!visible.has(domain.parent_id)) {
                domain.parent_id = 0;
            }
        }

        return {
            can_create: access === null ? false : await access.can(RightDomain.domain_create),
            statusCode: StatusCodes.OK,
            list: domainList
        };
    }

}