import {jest} from '@jest/globals';
import {ACL} from '@stefanwerfling/figtree';
import {PermissionService, RbacAssignment} from 'flyingfish_core';
import {Role, RightDomain, RightLog, SessionData} from 'flyingfish_schemas';
import {FlyingFishACLRbac} from '../../src/ACL/FlyingFishACLRbac.js';
import {FlyingFishACLCheckUser} from '../../src/ACL/FlyingFishACLCheckUser.js';
import {FlyingFishACLSession} from '../../src/ACL/FlyingFishACLSession.js';
import {FlyingFishPermissions} from '../../src/ACL/FlyingFishPermissions.js';

const grant = (roleId: string, resourceType: string = '', resourceId: number = 0, resourceUuid: string = ''): RbacAssignment =>
    ({roleId: roleId, resourceType: resourceType, resourceId: resourceId, resourceUuid: resourceUuid});

const session = (userid: number): SessionData => ({id: 'test', user: {userid: userid, isLogin: true}});

describe('FlyingFish ACL hierarchy and DB grants', () => {
    const controller = new FlyingFishACLRbac();
    let rights: Record<string, string[]>;
    let permissions: PermissionService;

    beforeAll(() => {
        ACL.getInstance().addController(controller);
    });

    beforeEach(() => {
        rights = {
            admin: ['*'], reader: [RightLog.logs_read], editor: [RightDomain.domain_write],
            scopedAdmin: ['*'], nodeReader: [RightDomain.domain_read]
        };
        permissions = new PermissionService({
            groupIdsForUser: async(userId: number): Promise<string[]> => userId === 1 ? ['admin'] : ['readers', 'editors', 'scoped', 'nodes'],
            assignmentsForGroups: async(groups: string[]): Promise<RbacAssignment[]> => groups.flatMap((group) => {
                const assignments: Record<string, RbacAssignment[]> = {
                    admin: [grant('admin')], readers: [grant('reader')],
                    editors: [grant('editor', 'domain', 7)], scoped: [grant('scopedAdmin', 'domain', 9)],
                    nodes: [grant('nodeReader', 'node-group', 0, 'ng-1')]
                };

                return assignments[group] ?? [];
            }),
            permissionKeysForRoles: async(roles: string[]): Promise<string[]> => roles.flatMap((role) => rights[role] ?? [])
        });
        jest.spyOn(FlyingFishPermissions, 'getInstance').mockReturnValue(permissions);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('parent rights grant children, while child rights do not grant siblings or parents', async() => {
        expect(await controller.checkAccess(Role.user, RightDomain.domain_delete, [RightDomain.domain])).toBe(true);
        expect(await controller.checkAccess(Role.user, RightDomain.domain_delete, [RightDomain.domain_read])).toBe(false);
        expect(await controller.checkAccess(Role.user, RightDomain.domain, [RightDomain.domain_read])).toBe(false);
        expect(await controller.checkAccess(Role.user, RightLog.logs_read)).toBe(false);
    });

    test('preserves custom DB keys and the admin wildcard without polluting the shared rights tree', async() => {
        expect(await controller.checkAccess(Role.user, 'plugin.custom', ['plugin.custom'])).toBe(true);
        expect(await controller.checkAccess(Role.user, 'plugin.custom', [])).toBe(false);
        expect(await controller.checkAccess(Role.root, 'plugin.custom')).toBe(true);
        expect(await controller.checkAccess(Role.user, 'plugin.custom', ['*'])).toBe(true);
        expect(await controller.checkAccess('flyingfish-user:1', RightLog.logs_read, ['*'])).toBe(false);
        expect(FlyingFishACLRbac.RIGHTS['plugin.custom']).toBeUndefined();
    });

    test('refreshes a legacy session and excludes every scoped grant from global rights', async() => {
        const current = session(2);
        await FlyingFishACLSession.prepare(current);
        expect(current.user?.userid).toBe(2);
        expect(current.user?.role).toBe(Role.user);
        expect(current.user?.rights).toEqual([RightLog.logs_read]);
        expect(await FlyingFishACLCheckUser.check(current.user, RightDomain.domain_write)).toBe(false);
        expect(await FlyingFishACLCheckUser.check(current.user, RightLog.logs_read)).toBe(true);
    });

    test('unions multiple group roles for the exact resource without leaking a scoped wildcard', async() => {
        const current = session(2);
        await FlyingFishACLSession.prepare(current);
        expect(await FlyingFishACLCheckUser.check(current.user, RightDomain.domain_write, {type: 'domain', id: 7})).toBe(true);
        expect(await FlyingFishACLCheckUser.check(current.user, RightLog.logs_read, {type: 'domain', id: 7})).toBe(true);
        expect(await FlyingFishACLCheckUser.check(current.user, RightDomain.domain_write, {type: 'domain', id: 8})).toBe(false);
        expect(await FlyingFishACLCheckUser.check(current.user, 'custom.any', {type: 'domain', id: 9})).toBe(true);
        expect(await FlyingFishACLCheckUser.check(current.user, 'custom.any')).toBe(false);
        expect(current.user?.role).toBe(Role.user);
        expect(current.user?.rights).not.toContain('*');
    });

    test('keeps UUID-scoped node-group grants separate from other UUIDs and numeric ids', async() => {
        const current = session(2);
        await FlyingFishACLSession.prepare(current);
        expect(await FlyingFishACLCheckUser.check(current.user, RightDomain.domain_read, {type: 'node-group', uuid: 'ng-1'})).toBe(true);
        expect(await FlyingFishACLCheckUser.check(current.user, RightDomain.domain_read, {type: 'node-group', uuid: 'ng-2'})).toBe(false);
        expect(await FlyingFishACLCheckUser.check(current.user, RightDomain.domain_read, {type: 'node-group', id: 0})).toBe(false);
    });

    test('refresh removes revoked rights and clears a stale root role before a DB failure', async() => {
        const current = session(1);
        await FlyingFishACLSession.prepare(current);
        expect(current.user?.role).toBe(Role.root);
        rights.admin = [];
        await FlyingFishACLSession.prepare(current);
        expect(current.user?.role).toBe(Role.user);
        expect(await FlyingFishACLCheckUser.check(current.user, RightLog.logs_read)).toBe(false);
        rights.admin = ['*'];
        await FlyingFishACLSession.prepare(current);
        jest.spyOn(permissions, 'rightsForUser').mockRejectedValue(new Error('DB offline'));
        await expect(FlyingFishACLSession.prepare(current)).rejects.toThrow('DB offline');
        expect(current.user?.role).toBe(Role.guest);
        expect(current.user?.rights).toEqual([]);
    });

    test('an in-flight refresh cannot restore privileges after logout', async() => {
        const current = session(1);
        let resolveRights!: (rights: string[]) => void;
        jest.spyOn(permissions, 'rightsForUser').mockImplementation(async() => new Promise<string[]>((resolve): void => {
            resolveRights = resolve;
        }));
        const refresh = FlyingFishACLSession.prepare(current);
        current.user!.isLogin = false;
        FlyingFishACLSession.clear(current);
        resolveRights(['*']);
        await refresh;
        expect(current.user?.role).toBe(Role.guest);
        expect(current.user?.rights).toEqual([]);
    });

    test('logout clears rights and no logged-out or invalid user can authorize', async() => {
        const current = session(1);
        await FlyingFishACLSession.prepare(current);
        current.user!.isLogin = false;
        FlyingFishACLSession.clear(current);
        expect(current.user?.rights).toEqual([]);
        expect(await FlyingFishACLCheckUser.check(current.user, RightLog.logs_read)).toBe(false);
        expect(await FlyingFishACLCheckUser.check({isLogin: true, userid: 0, role: Role.root, rights: ['*']}, RightLog.logs_read)).toBe(false);
    });
});