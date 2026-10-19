import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {
    DefaultReturn,
    SchemaDefaultReturn,
    SchemaSettingsList,
    SchemaSettingsResponse,
    SettingsResponse
} from 'flyingfish_schemas';
import {FlyingFishACLRouteCheckUser} from '../../ACL/FlyingFishACLRouteCheckUser.js';
import {List} from './Settings/List.js';
import {Save} from './Settings/Save.js';

/**
 * Settings
 */
export class Settings extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/settings/list',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<SettingsResponse> => {
                return List.getList();
            },
            {
                aclRight: 'settings.read',
                description: 'Read the settings list',
                responseBodySchema: SchemaSettingsResponse
            }
        );

        this._post(
            '/json/settings/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return Save.saveSettings(data.body!);
            },
            {
                aclRight: 'settings.write',
                description: 'Save the settings list',
                bodySchema: SchemaSettingsList,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        return super.getExpressRouter();
    }

}