import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {
    DefaultReturn,
    RouteTrafficResponse,
    RoutesResponse,
    SchemaDefaultReturn,
    SchemaRouteHttpDelete,
    SchemaRouteHttpSave,
    SchemaRouteStreamDelete,
    SchemaRouteStreamSave,
    SchemaRouteTrafficResponse,
    SchemaRoutesResponse,
    StatusCodes
} from 'flyingfish_schemas';
import {FlyingFishACLRouteCheckUser} from '../../ACL/FlyingFishACLRouteCheckUser.js';
import {NginxTrafficMeter} from '../../inc/Nginx/NginxTrafficMeter.js';
import {Delete as DeleteHttp} from './Route/Http/Delete.js';
import {Delete as DeleteStream} from './Route/Stream/Delete.js';
import {List} from './Route/List.js';
import {Save as SaveHttp} from './Route/Http/Save.js';
import {Save as SaveStream} from './Route/Stream/Save.js';

/**
 * Route
 */
export class Route extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/route/list',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<RoutesResponse> => {
                return List.getRoutes();
            },
            {
                aclRight: 'route.read',
                description: 'Read the route list',
                responseBodySchema: SchemaRoutesResponse
            }
        );

        this._get(
            '/json/route/traffic',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<RouteTrafficResponse> => {
                return {
                    statusCode: StatusCodes.OK,
                    list: NginxTrafficMeter.getInstance().snapshot()
                };
            },
            {
                aclRight: 'route.read',
                description: 'Per-domain request rate derived from the nginx access-log stream (live, not persisted)',
                responseBodySchema: SchemaRouteTrafficResponse
            }
        );

        this._post(
            '/json/route/stream/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return SaveStream.saveStreamRoute(data.body!);
            },
            {
                aclRight: 'route.write',
                description: 'Save a stream route',
                bodySchema: SchemaRouteStreamSave,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._post(
            '/json/route/stream/delete',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return DeleteStream.deleteStreamRoute(data.body!);
            },
            {
                aclRight: 'route.delete',
                description: 'Delete a stream route',
                bodySchema: SchemaRouteStreamDelete,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._post(
            '/json/route/http/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return SaveHttp.saveHttpRoute(data.body!);
            },
            {
                aclRight: 'route.write',
                description: 'Save an HTTP route',
                bodySchema: SchemaRouteHttpSave,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._post(
            '/json/route/http/delete',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return DeleteHttp.deleteHttpRoute(data.body!);
            },
            {
                aclRight: 'route.delete',
                description: 'Delete an HTTP route',
                bodySchema: SchemaRouteHttpDelete,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        return super.getExpressRouter();
    }

}