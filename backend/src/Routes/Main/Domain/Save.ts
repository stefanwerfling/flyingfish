import {webcrypto} from 'crypto';
import {DomainDB, DomainServiceDB} from 'flyingfish_core';
import {DomainData, DomainSaveResponse, StatusCodes} from 'flyingfish_schemas';

/**
 * Save
 */
export class Save {

    /**
     * saveDomain
     * @param data
     */
    public static async saveDomain(data: DomainData): Promise<DomainSaveResponse> {
        let aDomain: DomainDB | null = null;

        if (data.id !== 0) {
            const tDomain = await DomainServiceDB.getInstance().findOne(data.id);

            if (tDomain) {
                if (tDomain.fixdomain) {
                    return {
                        statusCode: StatusCodes.INTERNAL_ERROR,
                        msg: `entry is not editable by id: ${data.id}`
                    };
                }

                aDomain = tDomain;
            } else {
                return {
                    statusCode: StatusCodes.INTERNAL_ERROR,
                    msg: `entry not found by id: ${data.id}`
                };
            }
        }

        if (aDomain === null) {
            aDomain = new DomainDB();
        }

        // Assign the cluster-stable identifier once, on create (9.5.13). Per-domain RBAC
        // grants scope by this UUID so they gossip across the mesh; it must never change
        // for the life of the domain. Backfilled for pre-existing rows by migration.
        if (aDomain.cluster_uuid === undefined || aDomain.cluster_uuid === '') {
            aDomain.cluster_uuid = webcrypto.randomUUID();
        }

        aDomain.domainname = data.name.toLowerCase();
        aDomain.disable = data.disable;
        aDomain.cluster_priority = data.cluster_priority ?? 0;
        aDomain.parent_id = await DomainServiceDB.getInstance().findParentId(data.name.toLowerCase());

        aDomain = await DomainServiceDB.getInstance().save(aDomain);

        if (aDomain.parent_id !== 0) {
            await DomainServiceDB.getInstance().updateChildrenToNewParent(aDomain);
        }

        return {
            statusCode: StatusCodes.OK
        };
    }

}