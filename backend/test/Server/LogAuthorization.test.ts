import {jest} from '@jest/globals';
import express, {Request, Response} from 'express';
import {createServer, IncomingMessage} from 'http';
import {TestLogSocket} from './TestLogSocket.js';
import {PassThrough} from 'stream';
import {TLSSocket} from 'tls';
import request from 'supertest';
import {WebSocket, WebSocketServer as RawWebSocketServer} from 'ws';
import {ACL, WebSocketServer} from '@stefanwerfling/figtree';
import {FlyingFishACLRbac} from '../../src/ACL/FlyingFishACLRbac.js';
import {LogStreamHub} from '../../src/inc/Log/LogStreamHub.js';
import {LogEndpoint} from '../../src/Routes/WebSocket/LogEndpoint.js';
import {LogEntryServiceDB, PermissionService, PkiHubTrust, RbacAssignment} from 'flyingfish_core';
import {SessionUserData, StatusCodes} from 'flyingfish_schemas';
import {FlyingFishRouteCheckUserLogin} from '../../src/Application/Server/FlyingFishRouteCheckUserLogin.js';
import {FlyingFishPermissions} from '../../src/ACL/FlyingFishPermissions.js';
import {FlyingFishHttpServer} from '../../src/Application/Server/FlyingFishHttpServer.js';
import {FlyingFishConfig} from '../../src/Application/Config/FlyingFishConfig.js';
import {PkiTrust} from '../../src/Application/Hub/PkiTrust.js';
import {Log} from '../../src/Routes/Main/Log.js';

// Exercise real route guards and permission evaluation without a database.
const permissions = new PermissionService({
    groupIdsForUser: async(userId: number): Promise<string[]> => [String(userId)],
    assignmentsForGroups: async(groupIds: string[]): Promise<RbacAssignment[]> => groupIds.map((id) => ({
        roleId: id, resourceType: '', resourceId: 0, resourceUuid: ''
    })),
    permissionKeysForRoles: async(roleIds: string[]): Promise<string[]> => roleIds.flatMap((id) => {
        if (id === '1') {
            return ['*'];
        }

        return id === '2' ? ['logs.read'] : [];
    })
});

const user = (userid: number): SessionUserData => ({isLogin: true, userid: userid});

class LogServerHarness extends FlyingFishHttpServer {

    public constructor() {
        super({realm: 'test', session: {secret: 'test', max_age: 1000, ssl_path: '', cookie_path: '/'}});
    }

    public attach(sessionUser?: SessionUserData, parserError?: Error): WebSocketServer {
        this._server = createServer();
        this._sessionParser = (req, _res, next): void => {
            Object.assign(req, {session: {id: 'test', user: sessionUser}});
            next(parserError);
        };
        const server = new WebSocketServer(this, {heartbeatMs: 0});
        server.addEndpoint(new LogEndpoint());
        server.start();

        return server;
    }

    public upgrade(socket: PassThrough, url: string = '/ws/logs'): void {
        this._server!.emit('upgrade', {url: url} as IncomingMessage, socket, Buffer.alloc(0));
    }

}

describe('Log authorization', () => {
    const query = jest.fn<LogEntryServiceDB['query']>();
    const areas = jest.fn<LogEntryServiceDB['distinctAreas']>();
    const ingest = jest.fn<LogEntryServiceDB['ingestMany']>();

    const app = (sessionUser?: SessionUserData, mtls: boolean = false): express.Express => {
        const result = express();
        result.use(express.json());
        result.use((req, _res, next): void => {
            Object.assign(req, {session: {id: 'test', user: sessionUser}});
            if (mtls) {
                const socket = new TLSSocket(new PassThrough());
                jest.spyOn(socket, 'getPeerCertificate').mockReturnValue({raw: Buffer.from('test-cert')} as ReturnType<TLSSocket['getPeerCertificate']>);
                Object.defineProperty(req, 'socket', {value: socket});
            }
            next();
        });
        result.use(new Log().getExpressRouter());

        return result;
    };

    beforeAll(() => {
        ACL.getInstance().addController(new FlyingFishACLRbac());
    });

    beforeEach(() => {
        query.mockReset().mockResolvedValue({items: [], total: 0});
        areas.mockReset().mockResolvedValue(['backend']);
        ingest.mockReset().mockResolvedValue(0);
        jest.spyOn(FlyingFishPermissions, 'getInstance').mockReturnValue(permissions);
        jest.spyOn(LogEntryServiceDB, 'getInstance').mockReturnValue({
            query: query, distinctAreas: areas, ingestMany: ingest
        } as unknown as LogEntryServiceDB);
        jest.spyOn(FlyingFishConfig.getInstance(), 'get').mockReturnValue({registry: {secret: 'test-service-secret'}} as ReturnType<FlyingFishConfig['get']>);
        jest.spyOn(PkiTrust, 'get').mockReturnValue(null);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('routes without aclRight retain their login-only behavior', async() => {
        const can = jest.spyOn(permissions, 'can');
        const req = {session: {id: 'test', user: user(3)}} as unknown as Request;
        expect(await FlyingFishRouteCheckUserLogin(req, {} as Response)).toBe(true);
        expect(can).not.toHaveBeenCalled();
    });

    test.each([undefined, user(3), {isLogin: false, userid: 2}])('denies log reads without a logged-in reader: %j', async(sessionUser) => {
        const api = app(sessionUser);
        expect((await request(api).post('/json/logs/query').send({})).body.statusCode).toBe(sessionUser?.isLogin === true ? '403' : StatusCodes.UNAUTHORIZED);
        expect((await request(api).get('/json/logs/areas')).body.statusCode).toBe(sessionUser?.isLogin === true ? '403' : StatusCodes.UNAUTHORIZED);
        expect(query).not.toHaveBeenCalled();
        expect(areas).not.toHaveBeenCalled();
    });

    test.each([user(1), user(2)])('allows admin and logs.read users: %j', async(sessionUser) => {
        const api = app(sessionUser);
        expect((await request(api).post('/json/logs/query').send({})).body.statusCode).toBe(StatusCodes.OK);
        expect((await request(api).get('/json/logs/areas')).body.areas).toEqual(['backend']);
        expect(query).toHaveBeenCalledTimes(1);
    });

    test.each([undefined, user(1), user(2)])('browser sessions cannot ingest logs: %j', async(sessionUser) => {
        const response = await request(app(sessionUser)).post('/json/logs/ingest').send({records: []});
        expect(response.body.statusCode).toBe(StatusCodes.UNAUTHORIZED);
        expect(ingest).not.toHaveBeenCalled();
    });

    test('allows ingest with the registry secret, but the secret does not grant reads', async() => {
        const api = app();
        expect((await request(api).post('/json/logs/ingest').set('x-flyingfish-registry-secret', 'test-service-secret').send({records: []})).body.statusCode).toBe(StatusCodes.OK);
        expect((await request(api).get('/json/logs/areas').set('x-flyingfish-registry-secret', 'test-service-secret')).body.statusCode).toBe(StatusCodes.UNAUTHORIZED);
        expect((await request(api).post('/json/logs/ingest').set('x-flyingfish-registry-secret', 'wrong').send({records: []})).body.statusCode).toBe(StatusCodes.UNAUTHORIZED);
        expect(ingest).toHaveBeenCalledTimes(1);
    });

    test.each([true, false])('ingest checks the mTLS trust decision: %s', async(trusted) => {
        const authenticate = jest.fn<PkiHubTrust['authenticate']>().mockResolvedValue(trusted ? {} as Awaited<ReturnType<PkiHubTrust['authenticate']>> : null);
        jest.spyOn(PkiTrust, 'get').mockReturnValue({authenticate: authenticate} as unknown as PkiHubTrust);
        const response = await request(app(undefined, true)).post('/json/logs/ingest').send({records: []});
        expect(response.body.statusCode).toBe(trusted ? StatusCodes.OK : StatusCodes.UNAUTHORIZED);
        expect(authenticate).toHaveBeenCalledTimes(1);
        expect(ingest).toHaveBeenCalledTimes(trusted ? 1 : 0);
    });

    test.each([undefined, user(3), {isLogin: false, userid: 2}, user(1), user(2)])('WebSocket gates data using effective user rights: %j', async(sessionUser) => {
        const server = new LogServerHarness();
        const wss = server.attach(sessionUser);
        const ws = new TestLogSocket();
        const upgrade = jest.spyOn(RawWebSocketServer.prototype, 'handleUpgrade').mockImplementation((req, _socket, _head, callback): void => {
            callback(ws as unknown as WebSocket, req);
        });
        const socket = new PassThrough();
        const baseline = LogStreamHub.getInstance().subscriberCount();
        server.upgrade(socket, '/ws/logs?areas=backend');
        await new Promise<void>((resolve): void => { setImmediate(resolve); });
        const loggedIn = sessionUser?.isLogin === true;
        const allowed = loggedIn && sessionUser.userid !== 3;
        expect(upgrade).toHaveBeenCalledTimes(loggedIn ? 1 : 0);
        expect(LogStreamHub.getInstance().subscriberCount()).toBe(baseline + (allowed ? 1 : 0));
        LogStreamHub.getInstance().publish([{area: 'backend', level: 'info', message: 'test', ts: Date.now()}]);
        expect(ws.send).toHaveBeenCalledTimes(allowed ? 1 : 0);
        if (loggedIn && !allowed) {
            expect(ws.close).toHaveBeenCalledWith(4403, 'User has no access!');
        }
        socket.destroy();
        await wss.stop();
        expect(LogStreamHub.getInstance().subscriberCount()).toBe(baseline);
    });

    test.each(['permission error', 'session error', 'wrong path'])('WebSocket fails closed on %s', async(reason) => {
        const server = new LogServerHarness();
        const wss = server.attach(user(1), reason === 'session error' ? new Error('session failed') : undefined);
        const upgrade = jest.spyOn(RawWebSocketServer.prototype, 'handleUpgrade').mockImplementation((): void => undefined);
        if (reason === 'permission error') {
            jest.spyOn(permissions, 'rightsForUser').mockRejectedValue(new Error('DB unavailable'));
        }
        const socket = new PassThrough();
        server.upgrade(socket, reason === 'wrong path' ? '/ws/logs-other' : '/ws/logs');
        await new Promise<void>((resolve): void => { setImmediate(resolve); });
        expect(upgrade).not.toHaveBeenCalled();
        expect(socket.destroyed).toBe(reason !== 'wrong path');
        socket.destroy();
        await wss.stop();
    });
});