import {ExtractSchemaResultType, Vts} from 'vts';
import {SchemaDefaultReturn} from '../../../Core/Server/Routes/DefaultReturn.js';

/** Domain-local role grants; global RBAC assignments are managed separately. */
export const SchemaDomainPermissionsRequest = Vts.object({domain_id: Vts.number()});
export const SchemaDomainPermissionSave = SchemaDomainPermissionsRequest.extend({group_id: Vts.string(), role_id: Vts.string()});
export const SchemaDomainPermissionDelete = SchemaDomainPermissionsRequest.extend({id: Vts.string()});
export const SchemaDomainPermissionsResponse = SchemaDefaultReturn.extend({
    groups: Vts.array(Vts.object({id: Vts.string(), name: Vts.string(), disabled: Vts.boolean()})),
    roles: Vts.array(Vts.object({id: Vts.string(), name: Vts.string(), rights: Vts.array(Vts.string())})),
    assignments: Vts.array(Vts.object({id: Vts.string(), group_id: Vts.string(), role_id: Vts.string(), role_name: Vts.string(), group_name: Vts.string()}))
});
export type DomainPermissionsRequest = ExtractSchemaResultType<typeof SchemaDomainPermissionsRequest>;
export type DomainPermissionSave = ExtractSchemaResultType<typeof SchemaDomainPermissionSave>;
export type DomainPermissionDelete = ExtractSchemaResultType<typeof SchemaDomainPermissionDelete>;
export type DomainPermissionsResponse = ExtractSchemaResultType<typeof SchemaDomainPermissionsResponse>;