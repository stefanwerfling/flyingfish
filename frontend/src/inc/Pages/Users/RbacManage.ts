import {
    ButtonClass,
    ButtonMenu,
    ButtonType,
    Card,
    Content,
    ContentCol,
    ContentColSize,
    DialogConfirm,
    IconFa,
    ModalDialogType,
    Table,
    Td,
    Th,
    Tr
} from 'bambooo';
import {
    RbacCatalogPermission,
    RbacGroupEntry,
    RbacOverviewResponse,
    RbacRoleEntry,
    UserEntry
} from 'flyingfish_schemas';
import {Rbac as RbacAPI} from '../../Api/Rbac.js';
import {User as UserAPI} from '../../Api/User.js';
import {FfrModal, FfrSection, FfrField, FfrInput} from '../../Components/FfrModal.js';

/** Construct a table header cell (helper to keep bare `new` out of statements). */
const addHead = (row: Tr, label: string): Th => new Th(row, label);

/** Construct a table body cell. */
const addCell = (row: Tr, text: string): Td => new Td(row, text);

/**
 * Toast callback used to surface feedback through the owning page.
 */
export type RbacToast = (icon: 'success' | 'error', title: string) => void;

/**
 * RbacManage — the RBAC administration UI (epic 9.5.13). Renders three cards under the
 * Users page that wire the full chain "module X right Y → user N":
 *  - Roles: a role bundles permissions picked from the registry-derived catalog.
 *  - Groups: a group is granted roles.
 *  - Memberships: a user is put into groups.
 * Permissions are created on demand (a catalog key becomes a real rbac_permission row the
 * first time it is bound to a role). Everything is driven by /json/rbac/overview +
 * /json/rbac/catalog; the backend enforces rbac.manage on every call.
 */
export class RbacManage {

    /**
     * toast callback
     * @protected
     */
    protected readonly _toast: RbacToast;

    /**
     * role permission-picker modal
     * @protected
     */
    protected readonly _permModal: FfrModal;

    /**
     * generic name modal (create group / role)
     * @protected
     */
    protected readonly _nameModal: FfrModal;

    /**
     * group role-picker modal
     * @protected
     */
    protected readonly _rolePickModal: FfrModal;

    /**
     * user group-picker modal
     * @protected
     */
    protected readonly _groupPickModal: FfrModal;

    /**
     * reload callback, set in render()
     * @protected
     */
    protected _reload: (() => Promise<void>) | null = null;

    /**
     * @param toast - feedback callback
     */
    public constructor(toast: RbacToast) {
        this._toast = toast;
        this._permModal = new FfrModal('Role permissions', 'Save');
        this._nameModal = new FfrModal('Name', 'Save');
        this._rolePickModal = new FfrModal('Group roles', 'Save');
        this._groupPickModal = new FfrModal('User groups', 'Save');
    }

    /**
     * Render (and re-render) the RBAC cards into the given content element.
     * @param content - the page content element
     */
    public async render(content: Content): Promise<void> {
        this._reload = async(): Promise<void> => {
            await this.render(content);
        };

        let overview: RbacOverviewResponse;
        let catalog: RbacCatalogPermission[];

        try {
            overview = await RbacAPI.getOverview();
            catalog = (await RbacAPI.getCatalog()).permissions;
        } catch (message) {
            this._toast('error', `${message}`);
            return;
        }

        const users = await UserAPI.getUserList() ?? [];

        content.getElement().find('.ffrbac-card').remove();

        this._renderRoles(content, overview, catalog);
        this._renderGroups(content, overview);
        this._renderMemberships(content, overview, users);
    }

    /**
     * Roles card.
     * @param content - page content
     * @param overview - the RBAC model
     * @param catalog - the grantable permission catalog
     * @protected
     */
    protected _renderRoles(content: Content, overview: RbacOverviewResponse, catalog: RbacCatalogPermission[]): void {
        const card = new Card(new ContentCol(content, ContentColSize.col12));
        card.getMainElement().addClass('ffrbac-card');
        card.setTitle('Roles');

        const addBtn = jQuery('<button class="btn btn-default btn-sm" type="button">Add role</button>').appendTo(card.getToolsElement());
        addBtn.on('click', () => this._promptName('Add role', '', (name) => this._saveRole({id: '', name: name})));

        const table = new Table(card.getElement());
        const head = new Tr(table.getThead());
        addHead(head, 'Role');
        addHead(head, 'Permissions');
        addHead(head, '');

        const permKeyById = new Map(overview.permissions.map((perm) => [perm.id, perm.permission_key]));

        for (const role of overview.roles) {
            const keys = overview.rolePermissions
            .filter((binding) => binding.role_id === role.id)
            .map((binding) => permKeyById.get(binding.permission_id) ?? '')
            .filter((key) => key !== '');

            const row = new Tr(table.getTbody());
            addCell(row, role.name);
            addCell(row, keys.length === 0 ? '—' : keys.join(', '));

            const menu = new ButtonMenu(addCell(row, ''), IconFa.bars, true, ButtonType.borderless);
            menu.addMenuItem('Permissions', () => this._editRolePermissions(role, overview, catalog), IconFa.lock);
            menu.addMenuItem('Rename', () => this._promptName('Rename role', role.name, (name) => this._saveRole({id: role.id, name: name})), IconFa.edit);
            menu.addDivider();
            menu.addMenuItem('Delete', () => this._confirmDelete('role', role.name, () => RbacAPI.deleteRole({id: role.id})), IconFa.trash);
        }
    }

    /**
     * Groups card.
     * @param content - page content
     * @param overview - the RBAC model
     * @protected
     */
    protected _renderGroups(content: Content, overview: RbacOverviewResponse): void {
        const card = new Card(new ContentCol(content, ContentColSize.col12));
        card.getMainElement().addClass('ffrbac-card');
        card.setTitle('Groups');

        const addBtn = jQuery('<button class="btn btn-default btn-sm" type="button">Add group</button>').appendTo(card.getToolsElement());
        addBtn.on('click', () => this._promptName('Add group', '', (name) => this._saveGroup({id: '', name: name})));

        const table = new Table(card.getElement());
        const head = new Tr(table.getThead());
        addHead(head, 'Group');
        addHead(head, 'Roles');
        addHead(head, '');

        const roleNameById = new Map(overview.roles.map((role) => [role.id, role.name]));

        for (const group of overview.groups) {
            const roleNames = overview.assignments
            .filter((assignment) => assignment.group_id === group.id && (assignment.resource_type ?? '') === '')
            .map((assignment) => roleNameById.get(assignment.role_id) ?? '')
            .filter((name) => name !== '');

            const row = new Tr(table.getTbody());
            addCell(row, group.disable ? `${group.name} (disabled)` : group.name);
            addCell(row, roleNames.length === 0 ? '—' : roleNames.join(', '));

            const menu = new ButtonMenu(addCell(row, ''), IconFa.bars, true, ButtonType.borderless);
            menu.addMenuItem('Roles', () => this._editGroupRoles(group, overview), IconFa.lock);
            menu.addDivider();
            menu.addMenuItem('Delete', () => this._confirmDelete('group', group.name, () => RbacAPI.deleteGroup({id: group.id})), IconFa.trash);
        }
    }

    /**
     * Memberships card (user → groups).
     * @param content - page content
     * @param overview - the RBAC model
     * @param users - the user list
     * @protected
     */
    protected _renderMemberships(content: Content, overview: RbacOverviewResponse, users: UserEntry[]): void {
        const card = new Card(new ContentCol(content, ContentColSize.col12));
        card.getMainElement().addClass('ffrbac-card');
        card.setTitle('User memberships');

        const table = new Table(card.getElement());
        const head = new Tr(table.getThead());
        addHead(head, 'User');
        addHead(head, 'Groups');
        addHead(head, '');

        const groupNameById = new Map(overview.groups.map((group) => [group.id, group.name]));

        for (const user of users) {
            const groupNames = overview.memberships
            .filter((membership) => membership.user_id === user.id)
            .map((membership) => groupNameById.get(membership.group_id) ?? '')
            .filter((name) => name !== '');

            const row = new Tr(table.getTbody());
            addCell(row, user.username);
            addCell(row, groupNames.length === 0 ? '—' : groupNames.join(', '));

            const menu = new ButtonMenu(addCell(row, ''), IconFa.bars, true, ButtonType.borderless);
            menu.addMenuItem('Groups', () => this._editUserGroups(user, overview), IconFa.lock);
        }
    }

    /**
     * Build a checkbox list inside a modal body, returning a reader of the checked values.
     * @param body - the modal body
     * @param items - options {value, label, checked}
     * @param groupBy - optional group label per item value
     * @protected
     */
    protected _checkboxList(body: JQuery, items: {value: string; label: string; checked: boolean; group?: string;}[]): () => Set<string> {
        const boxes: JQuery[] = [];
        const groups = new Map<string, {value: string; label: string; checked: boolean;}[]>();

        for (const item of items) {
            const key = item.group ?? '';
            const list = groups.get(key) ?? [];
            list.push(item);
            groups.set(key, list);
        }

        for (const [groupLabel, list] of groups) {
            const section = new FfrSection(body, groupLabel === '' ? 'Permissions' : groupLabel);

            for (const item of list) {
                const label = jQuery('<label class="ffr-switch" style="display:flex;align-items:center;gap:8px;margin:2px 0;"></label>').appendTo(section.element);
                const box = jQuery('<input type="checkbox" />').prop('checked', item.checked).attr('data-value', item.value).appendTo(label);
                jQuery(document.createTextNode(` ${item.label}`)).appendTo(label);
                boxes.push(box);
            }
        }

        return (): Set<string> => {
            const checked = new Set<string>();

            for (const box of boxes) {
                if (box.prop('checked')) {
                    checked.add(`${box.attr('data-value')}`);
                }
            }

            return checked;
        };
    }

    /**
     * Edit which permissions a role grants (catalog picker, creating rows on grant).
     * @param role - the role
     * @param overview - the RBAC model
     * @param catalog - the grantable catalog
     * @protected
     */
    protected _editRolePermissions(role: RbacRoleEntry, overview: RbacOverviewResponse, catalog: RbacCatalogPermission[]): void {
        const permKeyById = new Map(overview.permissions.map((perm) => [perm.id, perm.permission_key]));
        const boundKeys = new Set(overview.rolePermissions
        .filter((binding) => binding.role_id === role.id)
        .map((binding) => permKeyById.get(binding.permission_id) ?? ''));

        this._permModal.setTitle(`Role permissions — ${role.name}`);
        this._permModal.clearBody();

        const read = this._checkboxList(this._permModal.getBody(), catalog.map((perm) => ({
            value: perm.key,
            label: `${perm.label}  (${perm.key})`,
            checked: boundKeys.has(perm.key),
            group: perm.module
        })));

        this._permModal.setOnSave(() => {
            this._applyRolePermissions(role, read());
        });

        this._permModal.show();
    }

    /**
     * Reconcile a role's permission bindings to the chosen catalog keys, creating any
     * missing rbac_permission rows first (on-grant).
     * @param role - the role
     * @param desiredKeys - the checked catalog keys
     * @protected
     */
    protected async _applyRolePermissions(role: RbacRoleEntry, desiredKeys: Set<string>): Promise<void> {
        try {
            // Catalog label for a nicer permission-row description.
            const catalog = (await RbacAPI.getCatalog()).permissions;
            const labelByKey = new Map(catalog.map((perm) => [perm.key, perm.label]));

            // Create any desired permission that has no row yet.
            let overview = await RbacAPI.getOverview();
            const existingKeys = new Set(overview.permissions.map((perm) => perm.permission_key));
            const toCreate = [...desiredKeys].filter((key) => !existingKeys.has(key));

            await Promise.all(toCreate.map((key) =>
                RbacAPI.savePermission({id: '', permission_key: key, description: labelByKey.get(key) ?? ''})));

            if (toCreate.length > 0) {
                overview = await RbacAPI.getOverview();
            }

            const permIdByKey = new Map(overview.permissions.map((perm) => [perm.permission_key, perm.id]));
            const permKeyById = new Map(overview.permissions.map((perm) => [perm.id, perm.permission_key]));
            const currentBindings = overview.rolePermissions.filter((binding) => binding.role_id === role.id);
            const currentKeys = new Set(currentBindings.map((binding) => permKeyById.get(binding.permission_id) ?? ''));

            // Bind newly-checked permissions.
            const toBind = [...desiredKeys]
            .filter((key) => !currentKeys.has(key))
            .map((key) => permIdByKey.get(key))
            .filter((permId): permId is string => permId !== undefined);

            // Unbind removed permissions.
            const toUnbind = currentBindings.filter((binding) => !desiredKeys.has(permKeyById.get(binding.permission_id) ?? ''));

            await Promise.all([
                ...toBind.map((permId) => RbacAPI.bindRolePermission({id: '', role_id: role.id, permission_id: permId})),
                ...toUnbind.map((binding) => RbacAPI.unbindRolePermission({id: binding.id}))
            ]);

            this._permModal.hide();
            this._toast('success', 'Role permissions saved.');
            await this._reloadNow();
        } catch (message) {
            this._toast('error', `${message}`);
        }
    }

    /**
     * Edit which roles a group holds (global assignments).
     * @param group - the group
     * @param overview - the RBAC model
     * @protected
     */
    protected _editGroupRoles(group: RbacGroupEntry, overview: RbacOverviewResponse): void {
        const assigned = new Set(overview.assignments
        .filter((assignment) => assignment.group_id === group.id && (assignment.resource_type ?? '') === '')
        .map((assignment) => assignment.role_id));

        this._rolePickModal.setTitle(`Group roles — ${group.name}`);
        this._rolePickModal.clearBody();

        const read = this._checkboxList(this._rolePickModal.getBody(), overview.roles.map((role) => ({
            value: role.id,
            label: role.name,
            checked: assigned.has(role.id),
            group: 'Roles'
        })));

        this._rolePickModal.setOnSave(() => {
            this._applyGroupRoles(group, overview, read());
        });

        this._rolePickModal.show();
    }

    /**
     * Reconcile a group's global role assignments.
     * @param group - the group
     * @param overview - the RBAC model (for the current assignments)
     * @param desiredRoleIds - the checked role ids
     * @protected
     */
    protected async _applyGroupRoles(group: RbacGroupEntry, overview: RbacOverviewResponse, desiredRoleIds: Set<string>): Promise<void> {
        try {
            const current = overview.assignments.filter((assignment) => assignment.group_id === group.id && (assignment.resource_type ?? '') === '');
            const currentRoleIds = new Set(current.map((assignment) => assignment.role_id));

            await Promise.all([
                ...[...desiredRoleIds]
                .filter((roleId) => !currentRoleIds.has(roleId))
                .map((roleId) => RbacAPI.saveAssignment({id: '', group_id: group.id, role_id: roleId})),
                ...current
                .filter((assignment) => !desiredRoleIds.has(assignment.role_id))
                .map((assignment) => RbacAPI.deleteAssignment({id: assignment.id}))
            ]);

            this._rolePickModal.hide();
            this._toast('success', 'Group roles saved.');
            await this._reloadNow();
        } catch (message) {
            this._toast('error', `${message}`);
        }
    }

    /**
     * Edit which groups a user belongs to.
     * @param user - the user
     * @param overview - the RBAC model
     * @protected
     */
    protected _editUserGroups(user: UserEntry, overview: RbacOverviewResponse): void {
        const member = new Set(overview.memberships
        .filter((membership) => membership.user_id === user.id)
        .map((membership) => membership.group_id));

        this._groupPickModal.setTitle(`User groups — ${user.username}`);
        this._groupPickModal.clearBody();

        const read = this._checkboxList(this._groupPickModal.getBody(), overview.groups.map((group) => ({
            value: group.id,
            label: group.name,
            checked: member.has(group.id),
            group: 'Groups'
        })));

        this._groupPickModal.setOnSave(() => {
            this._applyUserGroups(user, overview, read());
        });

        this._groupPickModal.show();
    }

    /**
     * Reconcile a user's group memberships.
     * @param user - the user
     * @param overview - the RBAC model
     * @param desiredGroupIds - the checked group ids
     * @protected
     */
    protected async _applyUserGroups(user: UserEntry, overview: RbacOverviewResponse, desiredGroupIds: Set<string>): Promise<void> {
        try {
            const current = overview.memberships.filter((membership) => membership.user_id === user.id);
            const currentGroupIds = new Set(current.map((membership) => membership.group_id));

            await Promise.all([
                ...[...desiredGroupIds]
                .filter((groupId) => !currentGroupIds.has(groupId))
                .map((groupId) => RbacAPI.saveMembership({id: 0, user_id: user.id, group_id: groupId})),
                ...current
                .filter((membership) => !desiredGroupIds.has(membership.group_id))
                .map((membership) => RbacAPI.deleteMembership({id: membership.id}))
            ]);

            this._groupPickModal.hide();
            this._toast('success', 'User groups saved.');
            await this._reloadNow();
        } catch (message) {
            this._toast('error', `${message}`);
        }
    }

    /**
     * Prompt for a single name (create/rename), then run the save callback.
     * @param title - the dialog title
     * @param initial - the initial name
     * @param save - the save callback
     * @protected
     */
    protected _promptName(title: string, initial: string, save: (name: string) => Promise<boolean>): void {
        this._nameModal.setTitle(title);
        this._nameModal.clearBody();

        const section = new FfrSection(this._nameModal.getBody(), 'Details');
        const input = new FfrInput(false, 'Name');
        input.setValue(initial);
        new FfrField(section.element, 'Name').mount(input.element);

        this._nameModal.setOnSave(() => {
            const name = input.getValue();

            if (name === '') {
                this._toast('error', 'Name must not be empty.');
                return;
            }

            (async(): Promise<void> => {
                try {
                    await save(name);
                    this._nameModal.hide();
                    this._toast('success', 'Saved.');
                    await this._reloadNow();
                } catch (message) {
                    this._toast('error', `${message}`);
                }
            })();
        });

        this._nameModal.show();
    }

    /**
     * Confirm + run a delete.
     * @param kind - the entity kind (for the message)
     * @param name - the entity name
     * @param remove - the delete callback
     * @protected
     */
    protected _confirmDelete(kind: string, name: string, remove: () => Promise<boolean>): void {
        DialogConfirm.confirm(
            `rbacDelete-${kind}`,
            ModalDialogType.large,
            `Delete ${kind}`,
            `Are you sure you want to delete the ${kind} "${name}"?`,
            async(_, dialog) => {
                try {
                    await remove();
                    this._toast('success', `${kind} deleted.`);
                } catch (message) {
                    this._toast('error', `${message}`);
                }

                dialog.hide();
                await this._reloadNow();
            },
            undefined,
            'Delete',
            ButtonClass.danger
        );
    }

    /**
     * Save a role (create/rename).
     * @param entry - the role entry
     * @protected
     */
    protected async _saveRole(entry: RbacRoleEntry): Promise<boolean> {
        return RbacAPI.saveRole(entry);
    }

    /**
     * Save a group (create/rename).
     * @param entry - the group entry
     * @protected
     */
    protected async _saveGroup(entry: RbacGroupEntry): Promise<boolean> {
        return RbacAPI.saveGroup(entry);
    }

    /**
     * Re-render if a reload hook is set.
     * @protected
     */
    protected async _reloadNow(): Promise<void> {
        if (this._reload !== null) {
            await this._reload();
        }
    }

}