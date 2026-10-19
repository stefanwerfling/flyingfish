import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {
    DefaultReturn,
    PluginListResponse,
    PluginUiResponse,
    SchemaDefaultReturn,
    SchemaPluginDataSaveRequest,
    SchemaPluginEnableRequest,
    SchemaPluginListResponse,
    SchemaPluginNameRequest,
    SchemaPluginUiResponse
} from 'flyingfish_schemas';
import {FlyingFishACLRouteCheckUser} from '../../ACL/FlyingFishACLRouteCheckUser.js';
import {PluginActions} from './Plugin/PluginActions.js';

/**
 * Plugin route — plugin config-UI (9.9.x): list plugins, read a plugin's
 * declarative UI + values, save values, and enable/disable a plugin.
 */
export class Plugin extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/plugin/list',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<PluginListResponse> => {
                return PluginActions.getList();
            },
            {
                aclRight: 'plugin.read',
                description: 'List all discovered plugins with enabled/loaded/hasUi state',
                responseBodySchema: SchemaPluginListResponse
            }
        );

        this._post(
            '/json/plugin/ui',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<PluginUiResponse> => {
                return PluginActions.getUi(data.body!);
            },
            {
                aclRight: 'plugin.read',
                description: 'Read a plugin\'s declarative UI schema and current config values',
                bodySchema: SchemaPluginNameRequest,
                responseBodySchema: SchemaPluginUiResponse
            }
        );

        this._post(
            '/json/plugin/data/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return PluginActions.saveData(data.body!);
            },
            {
                aclRight: 'plugin.write',
                description: 'Validate and persist a plugin\'s config values',
                bodySchema: SchemaPluginDataSaveRequest,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._post(
            '/json/plugin/enable',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return PluginActions.setEnable(data.body!);
            },
            {
                aclRight: 'plugin.write',
                description: 'Enable or disable a plugin',
                bodySchema: SchemaPluginEnableRequest,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        return super.getExpressRouter();
    }

}