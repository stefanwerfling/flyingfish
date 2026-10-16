import {MigrationInterface, QueryRunner} from 'typeorm';

/**
 * Add the `target_listen_id` column to `port_forward` (Attach/Router epic). A `host`
 * forward can target a reverse-proxy stream listen (`nginx_listen.id`) instead of a manual
 * host IP/port; the backend resolves it to the nginx container's docker-internal IP + the
 * listen port at config time, so no host port publishing is needed. 0 = manual host (the
 * previous behaviour). Default 0 so existing rules keep their behaviour.
 */
export class AddPortForwardTargetListen1790500000000 implements MigrationInterface {

    public name = 'AddPortForwardTargetListen1790500000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            'ALTER TABLE `port_forward` ADD `target_listen_id` int NOT NULL DEFAULT 0'
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('ALTER TABLE `port_forward` DROP COLUMN `target_listen_id`');
    }

}
