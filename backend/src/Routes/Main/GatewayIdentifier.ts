import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {
    DefaultReturn,
    GatewayIdentifierListResponse,
    GatewayIdentifierSaveResponse,
    SchemaDefaultReturn,
    SchemaGatewayIdentifierDelete,
    SchemaGatewayIdentifierEntry,
    SchemaGatewayIdentifierListResponse,
    SchemaGatewayIdentifierSaveResponse
} from 'flyingfish_schemas';
import {FlyingFishACLRouteCheckUser} from '../../ACL/FlyingFishACLRouteCheckUser.js';
import {Delete} from './GatewayIdentifier/Delete.js';
import {List} from './GatewayIdentifier/List.js';
import {Save} from './GatewayIdentifier/Save.js';

/**
 * GatewayIdentifier
 */
export class GatewayIdentifier extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/gatewayidentifier/list',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<GatewayIdentifierListResponse> => {
                return List.getList();
            },
            {
                aclRight: 'gateway.read',
                description: 'Read the gateway identifier list',
                responseBodySchema: SchemaGatewayIdentifierListResponse
            }
        );

        this._post(
            '/json/gatewayidentifier/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<GatewayIdentifierSaveResponse> => {
                return Save.save(data.body!);
            },
            {
                aclRight: 'gateway.write',
                description: 'Save a gateway identifier',
                bodySchema: SchemaGatewayIdentifierEntry,
                responseBodySchema: SchemaGatewayIdentifierSaveResponse
            }
        );

        this._post(
            '/json/gatewayidentifier/delete',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return Delete.delete(data.body!);
            },
            {
                aclRight: 'gateway.delete',
                description: 'Delete a gateway identifier',
                bodySchema: SchemaGatewayIdentifierDelete,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        return super.getExpressRouter();
    }

}