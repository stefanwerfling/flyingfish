import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {
    CredentialProviderResponse,
    CredentialResponse,
    CredentialUsersResponse,
    DefaultReturn,
    SchemaCredential,
    SchemaCredentialProviderResponse,
    SchemaCredentialResponse,
    SchemaCredentialUser,
    SchemaCredentialUsersRequest,
    SchemaCredentialUsersResponse,
    SchemaDefaultReturn
} from 'flyingfish_schemas';
import {FlyingFishACLRouteCheckUser} from '../../ACL/FlyingFishACLRouteCheckUser.js';
import {List} from './Credential/List.js';
import {Provider} from './Credential/Provider.js';
import {Save} from './Credential/Save.js';
import {List as UserList} from './Credential/User/List.js';
import {Save as UserSave} from './Credential/User/Save.js';

/**
 * Credential route
 */
export class Credential extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/credential/provider/list',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<CredentialProviderResponse> => {
                return Provider.getProviders();
            },
            {
                aclRight: 'credential.read',
                description: 'Read the credential provider list',
                responseBodySchema: SchemaCredentialProviderResponse
            }
        );

        this._get(
            '/json/credential/list',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<CredentialResponse> => {
                return List.getCredentials();
            },
            {
                aclRight: 'credential.read',
                description: 'Read the credential list',
                responseBodySchema: SchemaCredentialResponse
            }
        );

        this._post(
            '/json/credential/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return Save.saveCredential(data.body!);
            },
            {
                aclRight: 'credential.write',
                description: 'Save a credential',
                bodySchema: SchemaCredential,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._post(
            '/json/credential/user/list',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<CredentialUsersResponse> => {
                return UserList.getUsers(data.body!);
            },
            {
                aclRight: 'credential.read',
                description: 'Read the credential user list',
                bodySchema: SchemaCredentialUsersRequest,
                responseBodySchema: SchemaCredentialUsersResponse
            }
        );

        this._post(
            '/json/credential/user/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return UserSave.saveUser(data.body!);
            },
            {
                aclRight: 'credential.write',
                description: 'Save a credential user',
                bodySchema: SchemaCredentialUser,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        return super.getExpressRouter();
    }

}