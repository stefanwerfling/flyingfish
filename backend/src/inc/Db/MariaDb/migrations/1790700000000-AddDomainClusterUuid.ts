import {MigrationInterface, QueryRunner} from 'typeorm';

/**
 * Add `cluster_uuid` to `domain` (Cluster/Mesh epic 9.5.13): a cluster-stable identifier
 * so a per-domain RBAC grant (resource_type `domain`) can scope by `resource_uuid` and
 * gossip across the mesh like a `node-group` grant, instead of the node-local int `id`
 * which means a different domain on every node. Existing domains are backfilled with a
 * fresh `UUID()` so previously created domains become grantable too. Appended after
 * AddPluginConfig.
 */
export class AddDomainClusterUuid1790700000000 implements MigrationInterface {

    public name = 'AddDomainClusterUuid1790700000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("ALTER TABLE `domain` ADD `cluster_uuid` varchar(36) NOT NULL DEFAULT ''");
        await queryRunner.query("UPDATE `domain` SET `cluster_uuid` = UUID() WHERE `cluster_uuid` = ''");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE `domain` DROP COLUMN `cluster_uuid`');
    }

}
