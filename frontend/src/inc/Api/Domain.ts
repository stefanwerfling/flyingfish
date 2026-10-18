import {
    DomainData,
    DomainPermissionDelete,
    DomainPermissionSave,
    DomainPermissionsResponse,
    DomainRecordDelete,
    DomainRecordSave,
    DomainResponse,
    SchemaDefaultReturn,
    SchemaDomainDeleteResponse, SchemaDomainPermissionsResponse, SchemaDomainRecordDeleteResponse, SchemaDomainRecordSaveResponse,
    SchemaDomainResponse, SchemaDomainSaveResponse
} from 'flyingfish_schemas';
import {NetFetch} from '../Net/NetFetch.js';

/**
 * Domain
 */
export class Domain {

    /**
     * getDomains
     */
    public static async getDomains(): Promise<DomainResponse> {
        return NetFetch.getData('/json/domain/list', SchemaDomainResponse);
    }

    /**
     * saveDomain
     * @param domain
     */
    public static async saveDomain(domain: DomainData): Promise<boolean> {
        await NetFetch.postData('/json/domain/save', domain, SchemaDomainSaveResponse);
        return true;
    }

    /**
     * deleteDomain
     * @param domain
     */
    public static async deleteDomain(domain: DomainData): Promise<boolean> {
        await NetFetch.postData('/json/domain/delete', domain, SchemaDomainDeleteResponse);
        return true;
    }

    /**
     * getDomainPermissions — the groups, roles and current role grants scoped to a domain.
     * @param domainId - the domain id
     */
    public static async getDomainPermissions(domainId: number): Promise<DomainPermissionsResponse> {
        return NetFetch.postData('/json/domain/permissions/list', {domain_id: domainId}, SchemaDomainPermissionsResponse);
    }

    /**
     * saveDomainPermission — grant a role to a group on a domain.
     * @param data - the grant to create
     */
    public static async saveDomainPermission(data: DomainPermissionSave): Promise<boolean> {
        await NetFetch.postData('/json/domain/permissions/save', data, SchemaDefaultReturn);
        return true;
    }

    /**
     * deleteDomainPermission — remove a role grant from a domain.
     * @param data - the grant to remove
     */
    public static async deleteDomainPermission(data: DomainPermissionDelete): Promise<boolean> {
        await NetFetch.postData('/json/domain/permissions/delete', data, SchemaDefaultReturn);
        return true;
    }

    /**
     * saveDomainRecord
     * @param srecord
     */
    public static async saveDomainRecord(srecord: DomainRecordSave): Promise<boolean> {
        await NetFetch.postData('/json/domain/record/save', srecord, SchemaDomainRecordSaveResponse);
        return true;
    }

    /**
     * deleteDomainRecord
     * @param record
     */
    public static async deleteDomainRecord(record: DomainRecordDelete): Promise<boolean> {
        await NetFetch.postData('/json/domain/record/delete', record, SchemaDomainRecordDeleteResponse);
        return true;
    }

}