import {MigrationInterface, QueryRunner} from 'typeorm';

/**
 * Per-interface link MTU (Pi-router epic — WAN PMTU fix): add `mtu` to `network_interface`.
 * 0 = auto (on a `wan`-role interface the hostagent probes the real upstream path MTU and
 * applies it, so the native `rt mtu` MSS clamp matches a smaller PMTU — e.g. 1492 on Telekom
 * PPPoE). Without it, full-size 1500-byte TCP segments are black-holed and streams stall
 * mid-transfer. A value > 0 is a manual override. Appended after AddDomainClusterUuid.
 */
export class AddNetworkInterfaceMtu1790800000000 implements MigrationInterface {

    public name = 'AddNetworkInterfaceMtu1790800000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("ALTER TABLE `network_interface` ADD `mtu` int NOT NULL DEFAULT '0'");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("ALTER TABLE `network_interface` DROP COLUMN `mtu`");
    }

}
