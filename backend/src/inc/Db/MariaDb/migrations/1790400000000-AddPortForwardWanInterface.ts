import {MigrationInterface, QueryRunner} from 'typeorm';

/**
 * Add the `wan_interface` column to `port_forward` (Attach/Router epic). It scopes an
 * inbound rule to one or more incoming (WAN) interfaces, stored as a comma-separated list
 * of NIC names; empty = all interfaces / the global WAN-role interface (the previous
 * behaviour). In attach mode (no WAN role) it names the host NIC(s) the rule listens on.
 * Default empty so existing rules keep their behaviour.
 */
export class AddPortForwardWanInterface1790400000000 implements MigrationInterface {

    public name = 'AddPortForwardWanInterface1790400000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "ALTER TABLE `port_forward` ADD `wan_interface` varchar(255) NOT NULL DEFAULT ''"
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE `port_forward` DROP COLUMN `wan_interface`');
    }

}
