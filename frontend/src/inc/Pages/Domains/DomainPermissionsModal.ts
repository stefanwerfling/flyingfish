import {DomainPermissionsResponse} from 'flyingfish_schemas';
import {Domain as DomainAPI} from '../../Api/Domain.js';
import {FfrModal, FfrSection, FfrField, FfrSelect} from '../../Components/FfrModal.js';

/**
 * Toast callback used to surface success/error feedback through the owning page.
 */
export type DomainPermissionsToast = (icon: 'success' | 'error', title: string) => void;

/**
 * DomainPermissionsModal — manage the per-domain RBAC role grants of a single domain
 * (Cluster/Mesh epic 9.5.13). A grant binds a group to a role, scoped to this domain's
 * cluster UUID on the backend; it gossips across the mesh like a node-group grant. The
 * modal lists the current grants (with the role's effective permission keys as pills),
 * lets the user add one from two dropdowns, and remove one per row. All mutations re-read
 * the server so the list always reflects the stored policy. Rendered in the `.ffr` design
 * language, matching {@link DomainEditModal}.
 */
export class DomainPermissionsModal {

    /**
     * The underlying `.ffr` modal.
     * @protected
     */
    protected readonly _modal: FfrModal;

    /**
     * group selector (group id → name)
     * @protected
     */
    protected readonly _selGroup: FfrSelect;

    /**
     * role selector (role id → name)
     * @protected
     */
    protected readonly _selRole: FfrSelect;

    /**
     * the grants list container (rebuilt on every reload)
     * @protected
     */
    protected readonly _listElement: JQuery;

    /**
     * the domain currently being managed
     * @protected
     */
    protected _domainId: number = 0;

    /**
     * effective permission keys per role id (for the pills)
     * @protected
     */
    protected _roleRights: Map<string, string[]> = new Map();

    /**
     * toast callback (set by the owning page)
     * @protected
     */
    protected _toast: DomainPermissionsToast | null = null;

    /**
     * constructor
     */
    public constructor() {
        this._modal = new FfrModal('Domain permissions', 'Done');
        this._modal.setOnSave(() => this._modal.hide());

        const body = this._modal.getBody();

        const secAdd = new FfrSection(body, 'Grant a role to a group');

        const row = FfrField.row(secAdd.element);

        this._selGroup = new FfrSelect();
        new FfrField(row, 'Group').mount(this._selGroup.element);

        this._selRole = new FfrSelect();
        new FfrField(row, 'Role').mount(this._selRole.element);

        const addBtn = jQuery('<button class="ffr-btn ffr-primary" type="button">Add grant</button>');
        new FfrField(secAdd.element, '').mount(addBtn);
        addBtn.on('click', () => {
            this._add();
        });

        const secList = new FfrSection(body, 'Current grants');
        this._listElement = jQuery('<div class="ffr-grants"></div>').appendTo(secList.element);
    }

    /**
     * setToast
     * @param fn - feedback callback
     */
    public setToast(fn: DomainPermissionsToast): void {
        this._toast = fn;
    }

    /**
     * Open the modal for a domain and load its grants.
     * @param domainId - the domain id
     * @param domainName - the domain name (for the title)
     */
    public async open(domainId: number, domainName: string): Promise<void> {
        this._domainId = domainId;
        this._modal.setTitle(`Domain permissions — ${domainName}`);
        await this._reload();
        this._modal.show();
    }

    /**
     * Re-read the policy from the server and rebuild the selectors + list.
     * @protected
     */
    protected async _reload(): Promise<void> {
        const data = await DomainAPI.getDomainPermissions(this._domainId);

        this._selGroup.setValues(data.groups.map((group) => ({
            key: group.id,
            value: group.disabled ? `${group.name} (disabled)` : group.name
        })));

        this._selRole.setValues(data.roles.map((role) => ({key: role.id, value: role.name})));
        this._roleRights = new Map(data.roles.map((role) => [role.id, role.rights]));

        this._renderList(data);
    }

    /**
     * Render the current grants.
     * @param data - the loaded policy
     * @protected
     */
    protected _renderList(data: DomainPermissionsResponse): void {
        this._listElement.empty();

        if (data.assignments.length === 0) {
            jQuery('<div class="ffr-grants-empty">No grants on this domain yet.</div>').appendTo(this._listElement);
            return;
        }

        for (const assignment of data.assignments) {
            const rowElement = jQuery('<div class="ffr-grant-row"></div>').appendTo(this._listElement);

            jQuery(`<span class="ffr-grant-main">${FfrModal.esc(assignment.group_name)} → ${FfrModal.esc(assignment.role_name)}</span>`).appendTo(rowElement);

            const pills = jQuery('<span class="ffr-grant-rights"></span>').appendTo(rowElement);

            for (const right of this._roleRights.get(assignment.role_id) ?? []) {
                jQuery(`<span class="ffr-pill">${FfrModal.esc(right)}</span>`).appendTo(pills);
            }

            const removeBtn = jQuery('<button class="ffr-btn" type="button">Remove</button>').appendTo(rowElement);
            removeBtn.on('click', () => {
                this._remove(assignment.id);
            });
        }
    }

    /**
     * Create a grant from the current selection.
     * @protected
     */
    protected async _add(): Promise<void> {
        const groupId = this._selGroup.getSelectedValue();
        const roleId = this._selRole.getSelectedValue();

        if (groupId === '' || roleId === '') {
            this._fire('error', 'Select a group and a role first.');
            return;
        }

        try {
            await DomainAPI.saveDomainPermission({domain_id: this._domainId, group_id: groupId, role_id: roleId});
            await this._reload();
            this._fire('success', 'Grant added.');
        } catch (message) {
            this._fire('error', `${message}`);
        }
    }

    /**
     * Remove a grant.
     * @param id - the grant id
     * @protected
     */
    protected async _remove(id: string): Promise<void> {
        try {
            await DomainAPI.deleteDomainPermission({domain_id: this._domainId, id: id});
            await this._reload();
            this._fire('success', 'Grant removed.');
        } catch (message) {
            this._fire('error', `${message}`);
        }
    }

    /**
     * Surface feedback through the page's toast, if one is wired.
     * @param icon - the toast kind
     * @param title - the message
     * @protected
     */
    protected _fire(icon: 'success' | 'error', title: string): void {
        if (this._toast !== null) {
            this._toast(icon, title);
        }
    }

}