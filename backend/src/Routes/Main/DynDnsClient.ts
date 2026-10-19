import {Router} from 'express';
import {DefaultRoute} from '@stefanwerfling/figtree';
import {
    DefaultReturn,
    DynDnsClientListResponse,
    DynDnsClientProviderListResponse,
    SchemaDefaultReturn,
    SchemaDynDnsClientData,
    SchemaDynDnsClientDelete,
    SchemaDynDnsClientDomainRunRequest,
    SchemaDynDnsClientListResponse,
    SchemaDynDnsClientProviderListResponse
} from 'flyingfish_schemas';
import {FlyingFishACLRouteCheckUser} from '../../ACL/FlyingFishACLRouteCheckUser.js';
import {Delete} from './DynDnsClient/Delete.js';
import {List} from './DynDnsClient/List.js';
import {Providers} from './DynDnsClient/Providers.js';
import {Run} from './DynDnsClient/Run.js';
import {Save} from './DynDnsClient/Save.js';

/**
 * DynDnsClient
 */
export class DynDnsClient extends DefaultRoute {

    /**
     * getExpressRouter
     */
    public override getExpressRouter(): Router {
        this._get(
            '/json/dyndnsclient/list',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<DynDnsClientListResponse> => {
                return List.getList();
            },
            {
                aclRight: 'dyndnsclient.read',
                description: 'Read the DynDNS client list',
                responseBodySchema: SchemaDynDnsClientListResponse
            }
        );

        this._get(
            '/json/dyndnsclient/provider/list',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<DynDnsClientProviderListResponse> => {
                return Providers.getProviders();
            },
            {
                aclRight: 'dyndnsclient.read',
                description: 'Read the DynDNS client provider list',
                responseBodySchema: SchemaDynDnsClientProviderListResponse
            }
        );

        this._post(
            '/json/dyndnsclient/save',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return Save.saveClient(data.body!);
            },
            {
                aclRight: 'dyndnsclient.write',
                description: 'Save a DynDNS client',
                bodySchema: SchemaDynDnsClientData,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._post(
            '/json/dyndnsclient/delete',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return Delete.deleteClient(data.body!);
            },
            {
                aclRight: 'dyndnsclient.delete',
                description: 'Delete a DynDNS client',
                bodySchema: SchemaDynDnsClientDelete,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._get(
            '/json/dyndnsclient/run/service',
            FlyingFishACLRouteCheckUser.check,
            async(): Promise<DefaultReturn> => {
                return Run.rundService();
            },
            {
                aclRight: 'dyndnsclient.write',
                description: 'Run the DynDNS client service',
                responseBodySchema: SchemaDefaultReturn
            }
        );

        this._post(
            '/json/dyndnsclient/run/client',
            FlyingFishACLRouteCheckUser.check,
            async(_req, _res, data): Promise<DefaultReturn> => {
                return Run.runClient(data.body!);
            },
            {
                aclRight: 'dyndnsclient.write',
                description: 'Run a single DynDNS client',
                bodySchema: SchemaDynDnsClientDomainRunRequest,
                responseBodySchema: SchemaDefaultReturn
            }
        );

        return super.getExpressRouter();
    }

}