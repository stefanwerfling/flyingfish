import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {SystemConfigServiceDB} from 'flyingfish_core';
import {
    DefaultReturn,
    SchemaDefaultReturn,
    SchemaSystemConfigResponse,
    SchemaSystemConfigSaveRequest,
    SchemaSystemEffectiveConfigResponse,
    StatusCodes,
    SystemConfigResponse,
    SystemEffectiveConfigResponse
} from 'flyingfish_schemas';
import {FlyingFishRouteCheckServiceOrUserLogin} from '../../Application/Server/FlyingFishRouteCheckServiceOrUserLogin.js';
import {FlyingFishACLRouteCheckUser} from '../../ACL/FlyingFishACLRouteCheckUser.js';
import {NodeTargetResolver} from '../../inc/System/NodeTargetResolver.js';

/**
 * System — the node's operating mode + target settings (Attach/Router epic). Reads/writes
 * the node-local `system_config` singleton. Downstream services (DNS auto-records,
 * HTTP-redirect host, self-referential nginx targets) key off this.
 */
export class System extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/system/config',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<SystemConfigResponse> => {
                const config = await SystemConfigServiceDB.getInstance().getOrCreate();

                return {
                    statusCode: StatusCodes.OK,
                    config: {
                        mode: config.mode,
                        target_ip: config.target_ip,
                        attach_interface: config.attach_interface
                    }
                };
            },
            {
                aclRight: 'system.read',
                description: 'Read the node system config (operating mode + targets)',
                responseBodySchema: SchemaSystemConfigResponse
            }
        );

        // The resolved node target IP for service parts (the DNS server polls this for its
        // follow-node records). Registry-secret guarded (service) or a user login.
        this._get(
            '/json/system/effective-config',
            FlyingFishRouteCheckServiceOrUserLogin,
            async(): Promise<SystemEffectiveConfigResponse> => {
                const config = await SystemConfigServiceDB.getInstance().getOrCreate();
                const targetIp = await NodeTargetResolver.resolve();

                return {
                    statusCode: StatusCodes.OK,
                    mode: config.mode,
                    target_ip: targetIp
                };
            },
            {
                description: 'Read the node resolved effective config (target IP + mode) for service parts',
                responseBodySchema: SchemaSystemEffectiveConfigResponse
            }
        );

        this._post(
            '/json/system/config/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                const body = data.body!;
                const service = SystemConfigServiceDB.getInstance();
                const config = await service.getOrCreate();

                config.mode = body.mode === 'router' ? 'router' : 'attach';

                if (body.target_ip !== undefined) {
                    config.target_ip = body.target_ip;
                }

                if (body.attach_interface !== undefined) {
                    config.attach_interface = body.attach_interface;
                }

                await service.save(config);

                // reflect the new mode/target in the HTTP→HTTPS redirect host right away
                await NodeTargetResolver.applyToRedirectHost();

                return {statusCode: StatusCodes.OK};
            },
            {
                aclRight: 'system.write',
                description: 'Save the node system config (operating mode + targets)',
                bodySchema: SchemaSystemConfigSaveRequest,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        return super.getExpressRouter();
    }

}