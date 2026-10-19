import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {
    DefaultReturn,
    ListenResponse,
    SchemaDefaultReturn,
    SchemaListenData,
    SchemaListenDelete,
    SchemaListenResponse
} from 'flyingfish_schemas';
import {FlyingFishACLRouteCheckUser} from '../../ACL/FlyingFishACLRouteCheckUser.js';
import {Delete} from './Listen/Delete.js';
import {List} from './Listen/List.js';
import {Save} from './Listen/Save.js';

/**
 * Listen
 */
export class Listen extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/listen/list',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<ListenResponse> => {
                return List.getListens();
            },
            {
                aclRight: 'listen.read',
                description: 'Read the listen list',
                responseBodySchema: SchemaListenResponse
            }
        );

        this._post(
            '/json/listen/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return Save.saveListen(data.body!);
            },
            {
                aclRight: 'listen.write',
                description: 'Save a listen',
                bodySchema: SchemaListenData,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._post(
            '/json/listen/delete',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return Delete.deleteListen(data.body!);
            },
            {
                aclRight: 'listen.delete',
                description: 'Delete a listen',
                bodySchema: SchemaListenDelete,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        return super.getExpressRouter();
    }

}