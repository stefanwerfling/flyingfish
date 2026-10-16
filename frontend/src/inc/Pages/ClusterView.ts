import {ContentCol, ContentColSize} from 'bambooo';
import {ClusterEffectiveAccessEntry, ClusterL4Route, ClusterNode, ClusterNodeGroup, ClusterNodeGroupMember, ClusterNodeGroupShare, StatusCodes} from 'flyingfish_schemas';
import {Registry as RegistryAPI} from '../Api/Registry.js';
import {UtilColor} from '../Utils/UtilColor.js';
import {FfxButton, FfxCheckboxRow, FfxColorInput, FfxInput, FfxSelect} from '../Components/FfxControls.js';
import {BasePage} from './BasePage.js';
import '../Components/tree-shell.css';

/**
 * The datacenter (cluster) sections. Everything here is cluster-wide control plane —
 * the node's own nginx/DNS/host configuration lives on the node, not here.
 */
export type ClusterSection = 'overview' | 'nodes' | 'groups' | 'enrollment' | 'topology' | 'tunnels';

/**
 * ClusterView — a single datacenter section rendered in the app's tree/tabs shell.
 * One page instance per section (the section key is the page name, so the active tab
 * highlights). Only cluster-wide concerns live here (nodes, groups, enrollment,
 * topology); the trust anchor (PKI) and access control (Users & RBAC) are their own
 * datacenter tabs. Nodes/groups are projections of the converged gossip aggregate;
 * enrollment/topology are still placeholders (9.5.12).
 */
export class ClusterView extends BasePage {

    /**
     * The section this instance shows (doubles as the page name / active-tab key).
     * @protected
     */
    protected _section: ClusterSection;

    /**
     * @param section - which datacenter section to render
     */
    public constructor(section: ClusterSection) {
        super();
        this._section = section;
        this._name = section;
        this.setTitle('Datacenter');
    }

    /**
     * loadContent — render the section into a token-scoped page wrapper.
     */
    public override async loadContent(): Promise<void> {
        const content = this._wrapper.getContentWrapper().getContent();
        const col = new ContentCol(content, ContentColSize.col12);
        const page = jQuery('<div class="ffx-page"></div>').appendTo(jQuery(col.getElement()));

        switch (this._section) {
            case 'overview':
                await this._overview(page);
                break;

            case 'nodes':
                await this._nodes(page);
                break;

            case 'groups':
                await this._groups(page);
                break;

            case 'enrollment':
                this._enrollment(page);
                break;

            case 'topology':
                await this._topology(page);
                break;

            case 'tunnels':
                await this._tunnels(page);
                break;

            default:
                break;
        }
    }

    /**
     * Cluster health at a glance.
     * @param mount - page mount
     * @protected
     */
    protected async _overview(mount: JQuery): Promise<void> {
        jQuery('<div class="ffx-sectitle">Cluster overview</div>').appendTo(mount);
        jQuery('<div class="ffx-secnote">Cluster-wide status. Per-node configuration (domains, routes, DNS, listeners, router, settings) lives on each node in the tree.</div>').appendTo(mount);

        let list: ClusterNode[] = [];
        let selfNodeUid: string | null = null;

        try {
            const response = await RegistryAPI.getClusterNodes();
            list = response.list;
            selfNodeUid = response.selfNodeUid;
        } catch (e) {
            // roster unavailable (not clustered / mesh off / endpoint absent) — standalone view
        }

        const total = list.length;
        const online = list.filter((node) => node.online).length;
        const enrolled = list.filter((node) => node.enrolled).length;
        const peers = list.filter((node) => node.nodeUid !== selfNodeUid);
        const peersOnline = peers.filter((node) => node.online).length;
        const self = selfNodeUid === null ? undefined : list.find((node) => node.nodeUid === selfNodeUid);
        const transport = self?.transport ?? list.find((node) => node.transport !== undefined)?.transport ?? '—';

        // Everything here reflects the converged gossip roster — no hardcoded values, so a
        // freshly-clustered second node actually shows up (Cluster/Mesh epic 9.5.12).
        const cards = jQuery('<div class="ffx-cards3"></div>').appendTo(mount);
        ClusterView._card(cards, '🩺 Health', [
            ['Nodes online', total === 0 ? '—' : `${online} / ${total}`],
            ['Peers', total === 0 ? '—' : `${peers.length}`],
            ['Membership', total > 1 ? 'clustered' : 'standalone']
        ]);
        ClusterView._card(cards, '🔐 Trust anchor', [
            ['CA', 'per-node (own CA)'],
            ['Enrolled nodes', total === 0 ? '—' : `${enrolled} / ${total}`],
            ['Model', 'cross-CA mesh · per-node Hub']
        ]);
        ClusterView._card(cards, '🕸️ Mesh', [
            ['Transport', transport],
            ['Peers connected', total === 0 ? '—' : `${peersOnline}`],
            ['Peer link', peers.length === 0 ? 'none yet' : 'direct (mutual mTLS)']
        ]);
    }

    /**
     * The node roster — a projection of the converged gossip roster
     * (`GET /json/registry/cluster/nodes`), the same source {@link NodeCluster} uses for
     * this node's own peer list. Empty when not clustered yet / before the first gossip.
     * @param mount - page mount
     * @protected
     */
    protected async _nodes(mount: JQuery): Promise<void> {
        jQuery('<div class="ffx-sectitle">Nodes</div>').appendTo(mount);
        jQuery('<div class="ffx-secnote">Members of this cluster. Select a node in the tree to configure it.</div>').appendTo(mount);

        let list: ClusterNode[] = [];
        let selfNodeUid: string | null = null;

        try {
            const response = await RegistryAPI.getClusterNodes();
            list = response.list;
            selfNodeUid = response.selfNodeUid;
        } catch (e) {
            // roster unavailable (not clustered / mesh off / endpoint absent)
        }

        if (list.length === 0) {
            ClusterView._empty(mount, 'Only this node so far. See the “Add a node” tab to grow the cluster.');

            return;
        }

        const cards = jQuery('<div class="ffx-cards3"></div>').appendTo(mount);

        for (const node of list) {
            const isSelf = node.nodeUid === selfNodeUid;

            ClusterView._card(cards, `🖥️ ${node.host || node.commonName || node.nodeUid}`, [
                ['State', node.online ? 'online' : 'offline'],
                ['Endpoint', `${node.host || '—'}:${node.port}`],
                ['Transport', node.transport ?? '—'],
                ['This node', isSelf ? 'yes' : 'no']
            ]);
        }

        const peers = list.filter((node) => node.nodeUid !== selfNodeUid);

        if (peers.length > 0) {
            this._remoteDomains(mount, peers);
            this._remoteListens(mount, peers);
        }
    }

    /**
     * Browse a peer node's domains (Cluster/Mesh epic 9.5.12.6 — the first cross-node
     * resource op). Gated end-to-end by node-group sharing + an RBAC grant scoped to
     * that group (see `canAccessRemoteResource`); a denial or a mesh-level failure both
     * show as a message here rather than a thrown error — this panel is exploratory, not
     * a place to build resource management UI onto yet.
     * @param mount - page mount
     * @param peers - the non-self nodes in the roster (candidates to browse)
     * @protected
     */
    protected _remoteDomains(mount: JQuery, peers: ClusterNode[]): void {
        jQuery('<div class="ffx-sectitle" style="margin-top:20px">Browse a node\'s domains</div>').appendTo(mount);
        jQuery('<div class="ffx-secnote">Reads a peer\'s domains over the mesh — only works if that node shares `domain` with a group you hold a matching RBAC grant on (Groups tab).</div>').appendTo(mount);

        const form = jQuery('<div style="display:flex;gap:8px;align-items:center"></div>').appendTo(mount);

        const nodeSelect = new FfxSelect('field', peers.map((peer) => ({
            key: peer.nodeUid,
            label: peer.host || peer.commonName || peer.nodeUid
        })));
        nodeSelect.getElement().appendTo(form);

        const loadBtn = new FfxButton('Load domains', 'primary', 'field');
        loadBtn.getElement().appendTo(form);
        const result = jQuery('<div style="margin-top:10px"></div>').appendTo(mount);

        loadBtn.onClick(async(): Promise<void> => {
            result.empty();
            loadBtn.setDisabled(true);

            try {
                const response = await RegistryAPI.getClusterRemoteDomains(nodeSelect.getValue());

                if (response.statusCode === StatusCodes.UNAUTHORIZED) {
                    ClusterView._empty(result, 'Not authorized — that node does not share domains with a group you hold a matching RBAC grant on.');
                } else if (response.statusCode !== StatusCodes.OK) {
                    ClusterView._empty(result, 'Could not read that node\'s domains (mesh unreachable, or it declined).');
                } else if (response.list.length === 0) {
                    ClusterView._empty(result, 'Authorized, but that node has no domains.');
                } else {
                    const list = jQuery('<div style="display:flex;flex-direction:column;gap:3px"></div>').appendTo(result);

                    for (const domain of response.list) {
                        jQuery(`<div style="font-size:12.5px;font-family:var(--mono, monospace)">${ClusterView._esc(domain.name)}${domain.disable ? ' <span style="color:var(--faint)">(disabled)</span>' : ''}</div>`).appendTo(list);
                    }
                }
            } catch (e) {
                ClusterView._empty(result, 'Could not read that node\'s domains.');
            }

            loadBtn.setDisabled(false);
        });
    }

    /**
     * Browse a peer node's nginx listens (9.5.12.6 follow-up — second cross-node
     * resource type after domains, same gating/shape as {@link _remoteDomains}).
     * @param mount - page mount
     * @param peers - the non-self nodes in the roster (candidates to browse)
     * @protected
     */
    protected _remoteListens(mount: JQuery, peers: ClusterNode[]): void {
        jQuery('<div class="ffx-sectitle" style="margin-top:20px">Browse a node\'s listens</div>').appendTo(mount);
        jQuery('<div class="ffx-secnote">Reads a peer\'s nginx listens over the mesh — only works if that node shares `listen` with a group you hold a matching RBAC grant on (Groups tab).</div>').appendTo(mount);

        const form = jQuery('<div style="display:flex;gap:8px;align-items:center"></div>').appendTo(mount);

        const nodeSelect = new FfxSelect('field', peers.map((peer) => ({
            key: peer.nodeUid,
            label: peer.host || peer.commonName || peer.nodeUid
        })));
        nodeSelect.getElement().appendTo(form);

        const loadBtn = new FfxButton('Load listens', 'primary', 'field');
        loadBtn.getElement().appendTo(form);
        const result = jQuery('<div style="margin-top:10px"></div>').appendTo(mount);

        loadBtn.onClick(async(): Promise<void> => {
            result.empty();
            loadBtn.setDisabled(true);

            try {
                const response = await RegistryAPI.getClusterRemoteListens(nodeSelect.getValue());

                if (response.statusCode === StatusCodes.UNAUTHORIZED) {
                    ClusterView._empty(result, 'Not authorized — that node does not share listens with a group you hold a matching RBAC grant on.');
                } else if (response.statusCode !== StatusCodes.OK) {
                    ClusterView._empty(result, 'Could not read that node\'s listens (mesh unreachable, or it declined).');
                } else if (response.list.length === 0) {
                    ClusterView._empty(result, 'Authorized, but that node has no listens.');
                } else {
                    const list = jQuery('<div style="display:flex;flex-direction:column;gap:3px"></div>').appendTo(result);

                    for (const listen of response.list) {
                        jQuery(`<div style="font-size:12.5px;font-family:var(--mono, monospace)">${ClusterView._esc(listen.name)} :${listen.port}${listen.disable ? ' <span style="color:var(--faint)">(disabled)</span>' : ''}</div>`).appendTo(list);
                    }
                }
            } catch (e) {
                ClusterView._empty(result, 'Could not read that node\'s listens.');
            }

            loadBtn.setDisabled(false);
        });
    }

    /**
     * Node groups (9.5.12.3): zones/pools of nodes, shared cluster-wide via the gossip.
     * Create/edit/delete a group and toggle node membership. Read side is the aggregated
     * gossip view; writes land on whichever node the admin is on and converge everywhere.
     * @param mount - page mount
     * @protected
     */
    protected async _groups(mount: JQuery): Promise<void> {
        jQuery('<div class="ffx-sectitle">Groups</div>').appendTo(mount);
        jQuery('<div class="ffx-secnote">Group nodes into zones or pools (e.g. by site or role). A group created here converges to every node in the cluster.</div>').appendTo(mount);

        const formErr = jQuery('<div class="ffx-secnote" style="color:#c0392b"></div>');
        const body = jQuery('<div></div>');

        this._groupForm(mount, formErr, async(): Promise<void> => this._groupsBody(body));
        formErr.appendTo(mount);
        body.appendTo(mount);

        await this._groupsBody(body);

        const accessMount = jQuery('<div style="margin-top:22px"></div>').appendTo(mount);
        await this._effectiveAccess(accessMount);
    }

    /**
     * Effective-access preview (Cluster/Mesh epic 9.5.12.5): every node-group sharing rule
     * joined with the RBAC roles granted on that same group, resolved to permission keys —
     * "what does sharing + RBAC actually combine to grant, right now". A share with no
     * matching role grant is invisible here (default-deny still holds). Grants themselves
     * are managed on the Users & RBAC tab, not here — this is read-only.
     * @param mount - page mount
     * @protected
     */
    protected async _effectiveAccess(mount: JQuery): Promise<void> {
        jQuery('<div class="ffx-sectitle">Effective access</div>').appendTo(mount);
        jQuery('<div class="ffx-secnote">What sharing + RBAC actually combine to grant, right now. Grant a role on a node group under Users &amp; RBAC to make a share here take effect.</div>').appendTo(mount);

        let entries: ClusterEffectiveAccessEntry[] = [];
        let nodes: ClusterNode[] = [];

        try {
            const [accessResponse, nodesResponse] = await Promise.all([
                RegistryAPI.getClusterEffectiveAccess(),
                RegistryAPI.getClusterNodes()
            ]);
            entries = accessResponse.entries;
            nodes = nodesResponse.list;
        } catch (e) {
            ClusterView._empty(mount, 'Could not load the effective-access preview.');

            return;
        }

        if (entries.length === 0) {
            ClusterView._empty(mount, 'Nothing is effectively granted yet — a share needs a matching RBAC role grant on the same group (Users & RBAC) before anything crosses the node boundary.');

            return;
        }

        const table = jQuery('<table style="width:100%;border-collapse:collapse;font-size:12.5px"></table>').appendTo(mount);
        const headRow = jQuery('<tr></tr>').appendTo(jQuery('<thead></thead>').appendTo(table));

        for (const label of ['Node', 'Resource', 'Level', 'Group', 'Role', 'Permissions']) {
            jQuery(`<th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);color:var(--faint);font-weight:600">${ClusterView._esc(label)}</th>`).appendTo(headRow);
        }

        const tbody = jQuery('<tbody></tbody>').appendTo(table);

        for (const entry of entries) {
            const sourceNode = nodes.find((node) => node.nodeUid === entry.nodeUid);
            const row = jQuery('<tr></tr>').appendTo(tbody);
            const cell = (html: string): void => {
                jQuery(`<td style="padding:6px 8px;border-bottom:1px solid var(--line)">${html}</td>`).appendTo(row);
            };

            cell(ClusterView._esc(sourceNode?.host || sourceNode?.commonName || entry.nodeUid));
            cell(`<b>${ClusterView._esc(entry.resourceType)}</b>`);
            cell(ClusterView._esc(entry.level));
            cell(ClusterView._esc(entry.groupName || entry.groupUuid));
            cell(ClusterView._esc(entry.roleName || entry.roleId));
            cell(entry.permissionKeys.length > 0
                ? entry.permissionKeys.map((key) => `<span style="display:inline-block;margin:1px 3px 1px 0;padding:1px 6px;border-radius:10px;background:rgba(127,127,127,.14);font-family:var(--mono, monospace);font-size:11px">${ClusterView._esc(key)}</span>`).join('')
                : '<span style="color:var(--faint)">—</span>');
        }
    }

    /**
     * The "new group" form (name/description/color). Calls `onSaved` after a successful
     * create so the list below refreshes without a full page reload.
     * @param mount - page mount
     * @param errOut - element to show a save error in
     * @param onSaved - called after a successful create
     * @protected
     */
    protected _groupForm(mount: JQuery, errOut: JQuery, onSaved: () => Promise<void>): void {
        const card = jQuery('<div class="ffx-card" style="max-width:640px;margin-bottom:16px"></div>').appendTo(mount);
        const bd = jQuery('<div class="bd" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"></div>').appendTo(card);

        const nameInput = new FfxInput('form', 'Name');
        nameInput.setGrow('1', '160px');
        nameInput.getElement().appendTo(bd);

        const descInput = new FfxInput('form', 'Description (optional)');
        descInput.setGrow('2', '200px');
        descInput.getElement().appendTo(bd);

        const colorInput = new FfxColorInput();
        colorInput.getElement().appendTo(bd);

        const addBtn = new FfxButton('Create group', 'primary', 'form');
        addBtn.getElement().appendTo(bd);

        colorInput.setValue(UtilColor.getColor(`group-${Date.now()}`));

        addBtn.onClick(async(): Promise<void> => {
            const name = nameInput.getValue();

            if (name === '') {
                errOut.text('Name is required.');

                return;
            }

            errOut.text('');
            addBtn.setDisabled(true);

            try {
                await RegistryAPI.saveClusterNodeGroup({
                    name,
                    description: descInput.getValue(),
                    color: colorInput.getValue()
                });
                nameInput.setValue('');
                descInput.setValue('');
                await onSaved();
            } catch (e) {
                errOut.text('Could not create the group — needs the cluster.manage permission.');
            }

            addBtn.setDisabled(false);
        });
    }

    /**
     * Fetch + render the group list (cleared and rebuilt into `body` on every call, so
     * mutations can refresh in place without re-running {@link loadContent}).
     * @param body - the list container
     * @protected
     */
    protected async _groupsBody(body: JQuery): Promise<void> {
        body.empty();

        let groups: ClusterNodeGroup[] = [];
        let members: ClusterNodeGroupMember[] = [];
        let shares: ClusterNodeGroupShare[] = [];
        let nodes: ClusterNode[] = [];

        try {
            const [groupsResponse, nodesResponse] = await Promise.all([
                RegistryAPI.getClusterNodeGroups(),
                RegistryAPI.getClusterNodes()
            ]);
            groups = groupsResponse.groups;
            members = groupsResponse.members;
            shares = groupsResponse.shares;
            nodes = nodesResponse.list;
        } catch (e) {
            ClusterView._empty(body, 'Could not load node groups.');

            return;
        }

        if (groups.length === 0) {
            ClusterView._empty(body, 'No node groups yet — create one above.');

            return;
        }

        const list = jQuery('<div style="display:flex;flex-direction:column;gap:12px"></div>').appendTo(body);

        for (const group of groups) {
            const groupMembers = new Set(members.filter((m) => m.groupUuid === group.id).map((m) => m.nodeUid));
            const groupShares = shares.filter((s) => s.groupUuid === group.id);
            this._groupCard(list, group, groupMembers, groupShares, nodes, async(): Promise<void> => this._groupsBody(body));
        }
    }

    /**
     * One group's card: header (color dot, name, description, member count, edit, delete),
     * a membership checklist against every known node, and its sharing rules (9.5.12.4 —
     * which node exposes which resource type to this group, at what level). The
     * header/body toggle between a view render and an in-place edit-form render
     * (name/description/color); both are re-invoked locally, no full-list refresh needed
     * to flip between the two.
     * @param mount - list container
     * @param group - the group
     * @param memberUids - node uids currently in this group
     * @param groupShares - this group's sharing rules
     * @param nodes - every node in the roster (candidates for membership/sharing)
     * @param onChange - called after a successful save/delete/membership/share change
     * @protected
     */
    protected _groupCard(mount: JQuery, group: ClusterNodeGroup, memberUids: Set<string>, groupShares: ClusterNodeGroupShare[], nodes: ClusterNode[], onChange: () => Promise<void>): void {
        const card = jQuery('<div class="ffx-card"></div>').appendTo(mount);
        const hd = jQuery('<div class="hd"></div>').appendTo(card);
        const bd = jQuery('<div class="bd"></div>').appendTo(card);

        const renderView = (): void => {
            hd.empty();
            bd.empty();

            const color = group.color !== '' ? group.color : UtilColor.getColor(group.id);

            jQuery(`<span style="width:11px;height:11px;border-radius:50%;background:${ClusterView._esc(color)};display:inline-block"></span>`).appendTo(hd);
            jQuery(`<span class="t">${ClusterView._esc(group.name)}</span>`).appendTo(hd);
            jQuery(`<span style="color:var(--faint);font-size:12px;margin-left:6px">${memberUids.size} node${memberUids.size === 1 ? '' : 's'}</span>`).appendTo(hd);

            const editBtn = new FfxButton('Edit', 'neutral', 'list');
            editBtn.getElement().css('margin-left', 'auto').appendTo(hd);
            const delBtn = new FfxButton('Delete', 'danger', 'list');
            delBtn.getElement().appendTo(hd);

            editBtn.onClick((): void => renderEdit());

            delBtn.onClick(async(): Promise<void> => {
                if (!window.confirm(`Delete the group "${group.name}"? This removes all its memberships.`)) {
                    return;
                }

                delBtn.setDisabled(true);

                try {
                    await RegistryAPI.deleteClusterNodeGroup({id: group.id});
                    await onChange();
                } catch (e) {
                    delBtn.setDisabled(false);
                }
            });

            if (group.description !== '') {
                jQuery(`<div style="color:var(--soft);font-size:12.5px;margin-bottom:10px">${ClusterView._esc(group.description)}</div>`).appendTo(bd);
            }

            if (nodes.length === 0) {
                ClusterView._empty(bd, 'No nodes in the roster to assign yet.');

                return;
            }

            const list = jQuery('<div style="display:flex;flex-direction:column;gap:4px"></div>').appendTo(bd);

            for (const node of nodes) {
                const row = new FfxCheckboxRow(node.host || node.commonName || node.nodeUid);
                row.setChecked(memberUids.has(node.nodeUid));
                row.getElement().appendTo(list);

                row.onChange(async(): Promise<void> => {
                    const member = row.isChecked();

                    row.setDisabled(true);

                    try {
                        await RegistryAPI.setClusterNodeGroupMembership({nodeUid: node.nodeUid, groupUuid: group.id, member});
                        await onChange();
                    } catch (e) {
                        row.setChecked(!member);
                        row.setDisabled(false);
                    }
                });
            }

            this._sharingSection(bd, group, groupShares, nodes, onChange);
        };

        const renderEdit = (): void => {
            hd.empty();
            bd.empty();

            jQuery('<span class="t">Edit group</span>').appendTo(hd);

            const form = jQuery('<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"></div>').appendTo(bd);

            const nameInput = new FfxInput('form', 'Name');
            nameInput.setGrow('1', '160px');
            nameInput.getElement().appendTo(form);

            const descInput = new FfxInput('form', 'Description (optional)');
            descInput.setGrow('2', '200px');
            descInput.getElement().appendTo(form);

            const colorInput = new FfxColorInput();
            colorInput.getElement().appendTo(form);

            const saveBtn = new FfxButton('Save', 'primary', 'form');
            saveBtn.getElement().appendTo(form);

            const cancelBtn = new FfxButton('Cancel', 'neutral', 'form');
            cancelBtn.getElement().appendTo(form);

            const err = jQuery('<div class="ffx-secnote" style="color:#c0392b;width:100%;margin:6px 0 0"></div>').appendTo(bd);

            nameInput.setValue(group.name);
            descInput.setValue(group.description);
            colorInput.setValue(group.color !== '' ? group.color : UtilColor.getColor(group.id));

            cancelBtn.onClick((): void => renderView());

            saveBtn.onClick(async(): Promise<void> => {
                const name = nameInput.getValue();

                if (name === '') {
                    err.text('Name is required.');

                    return;
                }

                err.text('');
                saveBtn.setDisabled(true);

                try {
                    await RegistryAPI.saveClusterNodeGroup({
                        id: group.id,
                        name,
                        description: descInput.getValue(),
                        color: colorInput.getValue()
                    });
                    await onChange();
                } catch (e) {
                    err.text('Could not save the group — needs the cluster.manage permission.');
                    saveBtn.setDisabled(false);
                }
            });
        };

        renderView();
    }

    /**
     * A group's sharing rules (Cluster/Mesh epic 9.5.12.4): the exposure boundary a
     * resource type must cross before an RBAC grant scoped to this group can apply.
     * Default-deny — a rule lists show for each existing share the source node + resource
     * type + level (editable in place) with a revoke button, plus a small form to add a
     * new share. Rendered into an existing card body (appended after the membership list).
     * @param mount - the card body to append into
     * @param group - the group the shares belong to
     * @param groupShares - this group's existing sharing rules
     * @param nodes - every node in the roster (candidate sharing sources)
     * @param onChange - called after a successful share/revoke
     * @protected
     */
    protected _sharingSection(mount: JQuery, group: ClusterNodeGroup, groupShares: ClusterNodeGroupShare[], nodes: ClusterNode[], onChange: () => Promise<void>): void {
        jQuery('<div style="margin:14px 0 4px;font-weight:600;font-size:12.5px">Sharing</div>').appendTo(mount);
        jQuery('<div style="color:var(--faint);font-size:11.5px;margin-bottom:8px">Which node exposes which resource type to this group, and at what level. Default-deny — nothing crosses the node boundary until granted here.</div>').appendTo(mount);

        const shareList = jQuery('<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:8px"></div>').appendTo(mount);

        if (groupShares.length === 0) {
            jQuery('<div style="color:var(--faint);font-size:12px">No sharing rules yet.</div>').appendTo(shareList);
        }

        for (const share of groupShares) {
            const sourceNode = nodes.find((node) => node.nodeUid === share.nodeUid);
            const row = jQuery('<div style="display:flex;align-items:center;gap:8px;font-size:12.5px"></div>').appendTo(shareList);

            jQuery(`<span style="flex:1">${ClusterView._esc(sourceNode?.host || sourceNode?.commonName || share.nodeUid)} → <b>${ClusterView._esc(share.resourceType)}</b></span>`).appendTo(row);

            const levelSelect = new FfxSelect('list', ClusterView._shareLevelOptions);
            levelSelect.setValue(share.level);
            levelSelect.getElement().appendTo(row);

            const revokeBtn = new FfxButton('Revoke', 'danger', 'xs');
            revokeBtn.getElement().appendTo(row);

            levelSelect.onChange(async(level): Promise<void> => {
                levelSelect.getElement().prop('disabled', true);

                try {
                    await RegistryAPI.setClusterNodeGroupShare({nodeUid: share.nodeUid, groupUuid: group.id, resourceType: share.resourceType, level});
                    await onChange();
                } catch (e) {
                    levelSelect.setValue(share.level);
                    levelSelect.getElement().prop('disabled', false);
                }
            });

            revokeBtn.onClick(async(): Promise<void> => {
                revokeBtn.setDisabled(true);

                try {
                    await RegistryAPI.deleteClusterNodeGroupShare({nodeUid: share.nodeUid, groupUuid: group.id, resourceType: share.resourceType});
                    await onChange();
                } catch (e) {
                    revokeBtn.setDisabled(false);
                }
            });
        }

        if (nodes.length === 0) {
            return;
        }

        const form = jQuery('<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"></div>').appendTo(mount);

        const nodeSelect = new FfxSelect('compact', nodes.map((node) => ({
            key: node.nodeUid,
            label: node.host || node.commonName || node.nodeUid
        })));
        nodeSelect.getElement().appendTo(form);

        const typeInput = new FfxInput('compact', 'Resource type (e.g. domain)');
        typeInput.setGrow('1', '140px');
        typeInput.getElement().appendTo(form);

        const levelInput = new FfxSelect('compact', ClusterView._shareLevelOptions);
        levelInput.getElement().appendTo(form);

        const shareBtn = new FfxButton('Share', 'primary', 'compact');
        shareBtn.getElement().appendTo(form);

        const err = jQuery('<div class="ffx-secnote" style="color:#c0392b;width:100%;margin:4px 0 0"></div>').appendTo(mount);

        shareBtn.onClick(async(): Promise<void> => {
            const resourceType = typeInput.getValue();

            if (resourceType === '') {
                err.text('Resource type is required.');

                return;
            }

            err.text('');
            shareBtn.setDisabled(true);

            try {
                await RegistryAPI.setClusterNodeGroupShare({
                    nodeUid: nodeSelect.getValue(),
                    groupUuid: group.id,
                    resourceType,
                    level: levelInput.getValue()
                });
                typeInput.setValue('');
                await onChange();
            } catch (e) {
                err.text('Could not save the share — needs the cluster.manage permission.');
                shareBtn.setDisabled(false);
            }
        });
    }

    /**
     * The two sharing levels offered everywhere a share's level is picked.
     * @protected
     */
    protected static readonly _shareLevelOptions: {key: string; label: string;}[] = [
        {key: 'read', label: 'read'},
        {key: 'write', label: 'write'}
    ];

    /**
     * How to add a node. The cross-CA mesh join has no central approval step (the
     * bootstrap token + CA-pin are validated on the wire and the nodes mesh directly),
     * so this is a signpost to the per-node Cluster wizard, not an approval queue.
     * @param mount - page mount
     * @protected
     */
    protected _enrollment(mount: JQuery): void {
        jQuery('<div class="ffx-sectitle">Add a node</div>').appendTo(mount);
        jQuery('<div class="ffx-secnote">Growing the cluster is done from the nodes themselves — there is no central approval step here.</div>').appendTo(mount);

        const steps = jQuery('<div class="sm-grid" style="max-width:760px"></div>').appendTo(mount);
        ClusterView._stepCard(steps, '🌱', 'On the node you already run', 'Open its System → Cluster page, choose “Add another node to this one”, and generate a one-time join package.');
        ClusterView._stepCard(steps, '🔗', 'On the new node', 'Open System → Cluster, choose “Connect this node to an existing cluster”, paste the package, and connect.');

        jQuery('<div class="ffx-secnote" style="margin-top:14px">The two nodes verify each other with the token and CA fingerprint and mesh directly (mutual mTLS). The new node then shows up in the Nodes and Topology tabs within a few seconds.</div>').appendTo(mount);
    }

    /**
     * The cluster mesh, drawn from the converged gossip roster: this node at the centre
     * with a spoke to every peer, each link coloured by the peer's liveness (9.5.12).
     * @param mount - page mount
     * @protected
     */
    protected async _topology(mount: JQuery): Promise<void> {
        jQuery('<div class="ffx-sectitle">Topology</div>').appendTo(mount);
        jQuery('<div class="ffx-secnote">The overlay mesh: nodes and their peer links.</div>').appendTo(mount);

        let list: ClusterNode[] = [];
        let selfNodeUid: string | null = null;

        try {
            const response = await RegistryAPI.getClusterNodes();
            list = response.list;
            selfNodeUid = response.selfNodeUid;
        } catch (e) {
            // roster unavailable (not clustered / mesh off / endpoint absent)
        }

        const self = selfNodeUid === null ? undefined : list.find((node) => node.nodeUid === selfNodeUid);
        const peers = list.filter((node) => node.nodeUid !== selfNodeUid);

        if (peers.length === 0) {
            ClusterView._empty(mount, 'A single node — no peer links yet. The mesh view appears once a second node joins.');

            return;
        }

        const wrap = jQuery('<div style="overflow-x:auto"></div>').appendTo(mount);
        jQuery(ClusterView._meshSvg(self, peers)).appendTo(wrap);
    }

    /**
     * L4 tunnels — the cluster-wide route set (`GET /json/registry/cluster/routes`),
     * each published by the datapath node that owns it. A tunnel is a directional rule
     * (ingress binds a port → forwards over the mesh → egress dials the target), so it
     * reads as a flow diagram + scannable rule rows, not cards. Read-only for now:
     * routes are configured on the owning node (FLYINGFISH_CLUSTER_TUNNELS).
     * @param mount - page mount
     * @protected
     */
    protected async _tunnels(mount: JQuery): Promise<void> {
        jQuery('<div class="ffx-sectitle">L4 tunnels</div>').appendTo(mount);
        jQuery('<div class="ffx-secnote">Publish a TCP/UDP service that lives on (or behind) another node — forwarded over the QUIC mesh. The ingress node binds the port; the egress node dials the target. PROXY protocol v2 preserves the real client IP.</div>').appendTo(mount);

        let routes: ClusterL4Route[] = [];
        let nodes: ClusterNode[] = [];

        try {
            routes = (await RegistryAPI.getClusterRoutes()).list;
        } catch (e) {
            // route directory unavailable (not clustered / mesh off) — honest empty state below
        }

        try {
            nodes = (await RegistryAPI.getClusterNodes()).list;
        } catch (e) {
            // roster unavailable — fall back to short nodeUids for labels
        }

        if (routes.length === 0) {
            ClusterView._empty(mount, 'No tunnels yet. Configure FLYINGFISH_CLUSTER_TUNNELS on a datapath node to publish one; it appears here once the node announces it.');

            return;
        }

        const nameOf = (uid: string): string => {
            if (uid === '*') {
                return 'every node';
            }

            const node = nodes.find((n) => n.nodeUid === uid);

            return node ? (node.host || node.commonName || uid.slice(0, 8)) : uid.slice(0, 8);
        };
        const onlineOf = (uid: string): boolean => {
            if (uid === '*') {
                return true;
            }

            const node = nodes.find((n) => n.nodeUid === uid);

            return node ? node.online : false;
        };

        // Flow diagram for the first tunnel — a packet's path at a glance.
        const flowCard = jQuery('<div class="ffx-card"></div>').appendTo(mount);
        jQuery('<div class="hd"><span class="t">Packet flow</span></div>').appendTo(flowCard);
        const flowBd = jQuery('<div class="bd"></div>').appendTo(flowCard);
        const flowWrap = jQuery('<div style="overflow-x:auto"></div>').appendTo(flowBd);
        jQuery(ClusterView._tunnelFlowSvg(routes[0], nameOf)).appendTo(flowWrap);
        jQuery('<div class="ffx-flowcap"></div>').text(
            (routes[0].proxyProtocol === true)
                ? 'The egress prepends a PROXY v2 header, so the target sees the real client IP — not the tunnel IP.'
                : 'Add PROXY protocol on a rule to preserve the real client IP to the target.'
        ).appendTo(flowBd);

        // Rule rows — one scannable line per tunnel.
        const card = jQuery('<div class="ffx-card" style="margin-top:14px"></div>').appendTo(mount);
        jQuery('<div class="hd"><span class="t">Tunnel rules</span></div>').appendTo(card);
        const rows = jQuery('<div class="ffx-trows"></div>').appendTo(card);

        for (const route of routes) {
            const proto = (route.proto ?? 'tcp').toLowerCase() === 'udp' ? 'UDP' : 'TCP';
            const up = onlineOf(route.egressNodeUid) && onlineOf(route.ingressNodeUid);
            const listen = route.listenHost ? `${route.listenHost}:${route.listenPort}` : `:${route.listenPort}`;

            const row = jQuery('<div class="ffx-trow"></div>').appendTo(rows);
            jQuery(`<span class="ffx-led ${up ? 'up' : 'off'}"></span>`).appendTo(row);

            const map = jQuery('<span class="ffx-tmap"></span>').appendTo(row);
            jQuery('<b></b>').text(nameOf(route.ingressNodeUid)).appendTo(map);
            jQuery('<span></span>').text(` ${listen}`).appendTo(map);
            jQuery('<span class="ar">→</span>').appendTo(map);
            jQuery('<span></span>').text(nameOf(route.egressNodeUid)).appendTo(map);
            jQuery('<span class="ar">→</span>').appendTo(map);
            jQuery('<span class="dst"></span>').text(`${route.targetHost}:${route.targetPort}`).appendTo(map);

            const bdgs = jQuery('<span class="ffx-tbdgs"></span>').appendTo(row);
            jQuery('<span class="ffx-bdg plain"></span>').text(proto).appendTo(bdgs);

            if (route.proxyProtocol === true) {
                jQuery('<span class="ffx-bdg ca">PROXY v2</span>').appendTo(bdgs);
            }

            jQuery(`<span class="ffx-statepill ${up ? 'up' : 'off'}">${up ? 'active' : 'offline'}</span>`).appendTo(bdgs);
        }
    }

    /**
     * A compact left-to-right flow SVG for one tunnel: Internet → ingress(:port) →
     * egress → target. Theme-var colours so it tracks light/dark.
     * @param route - the tunnel route to draw
     * @param nameOf - resolves a nodeUid to a display label
     * @protected
     */
    protected static _tunnelFlowSvg(route: ClusterL4Route, nameOf: (uid: string) => string): string {
        const w = 760;
        const h = 118;
        const y = 40;
        const bh = 48;
        const box = (x: number, bw: number, fill: string, stroke: string, title: string, sub: string, titleFill: string, subFill: string): string =>
            `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="10" fill="${fill}" stroke="${stroke}" />` +
            `<text x="${x + (bw / 2)}" y="${y + 20}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${titleFill}">${ClusterView._esc(title)}</text>` +
            `<text x="${x + (bw / 2)}" y="${y + 37}" text-anchor="middle" font-size="10.5" fill="${subFill}" font-family="var(--mono)">${ClusterView._esc(sub)}</text>`;
        const arrow = (x1: number, x2: number): string =>
            `<line x1="${x1}" y1="${y + (bh / 2)}" x2="${x2 - 6}" y2="${y + (bh / 2)}" stroke="var(--faint)" stroke-width="2" marker-end="url(#ffxar)" />`;

        const listen = route.listenHost ? `${route.listenHost}:${route.listenPort}` : `:${route.listenPort}`;
        const parts =
            box(8, 120, 'var(--surface2)', 'var(--line)', '🌐 Internet', 'client', 'var(--ink)', 'var(--faint)') +
            arrow(128, 206) +
            box(206, 160, 'var(--accent)', 'var(--accent)', nameOf(route.ingressNodeUid), `${listen} · ingress`, '#fff', '#e8fbfe') +
            arrow(366, 446) +
            box(446, 160, 'var(--surface2)', 'var(--v6)', nameOf(route.egressNodeUid), 'egress', 'var(--ink)', 'var(--v6)') +
            arrow(606, 684) +
            box(684, 68, 'var(--surface2)', 'var(--line)', 'target', `${route.targetPort}`, 'var(--soft)', 'var(--faint)') +
            `<text x="286" y="26" text-anchor="middle" font-size="10.5" fill="var(--accent)" font-family="var(--mono)">QUIC mesh</text>`;

        return `<svg viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px;height:auto;font-family:inherit">` +
            '<defs><marker id="ffxar" markerWidth="9" markerHeight="9" refX="7" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="var(--faint)" /></marker></defs>' +
            `${parts}</svg>`;
    }

    /**
     * Build a hub-and-spoke SVG of the mesh: `self` at the centre, `peers` evenly around
     * a circle, each spoke green for an online peer and muted for an offline one. Uses the
     * page's theme CSS vars so it tracks light/dark. Labels are node host/common-name.
     * @param self - this node's roster entry (may be undefined pre-first-gossip)
     * @param peers - the other nodes in the roster
     * @protected
     */
    protected static _meshSvg(self: ClusterNode | undefined, peers: ClusterNode[]): string {
        const w = 640;
        const h = 380;
        const cx = w / 2;
        const cy = h / 2;
        const r = peers.length === 1 ? 120 : 150;
        const label = (node: ClusterNode): string => node.host || node.commonName || node.nodeUid.slice(0, 8);

        let spokes = '';
        let dots = '';

        peers.forEach((peer, i) => {
            const angle = ((2 * Math.PI * i) / peers.length) - (Math.PI / 2);
            const px = cx + (r * Math.cos(angle));
            const py = cy + (r * Math.sin(angle));
            const colour = peer.online ? 'var(--good)' : 'var(--faint)';
            const dash = peer.online ? '' : ' stroke-dasharray="5 4"';

            spokes += `<line x1="${cx}" y1="${cy}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" stroke="${colour}" stroke-width="2"${dash} />`;
            dots += ClusterView._meshNode(px, py, label(peer), colour, false);
        });

        const selfLabel = self ? label(self) : 'this node';
        const centre = ClusterView._meshNode(cx, cy, selfLabel, 'var(--accent)', true);

        return `<svg viewBox="0 0 ${w} ${h}" width="100%" style="max-width:${w}px;height:auto;font-family:inherit">${spokes}${dots}${centre}</svg>`;
    }

    /**
     * One node marker in the mesh SVG: a filled dot plus a label chip below it.
     * @param x - centre x
     * @param y - centre y
     * @param text - the node label
     * @param colour - the dot fill (a theme CSS var)
     * @param isSelf - draw the self node slightly larger with a ring
     * @protected
     */
    protected static _meshNode(x: number, y: number, text: string, colour: string, isSelf: boolean): string {
        const rad = isSelf ? 11 : 8;
        const ring = isSelf ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rad + 4}" fill="none" stroke="${colour}" stroke-width="1.5" opacity="0.5" />` : '';
        const dot = `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rad}" fill="${colour}" />`;
        const chip = `<text x="${x.toFixed(1)}" y="${(y + rad + 16).toFixed(1)}" text-anchor="middle" fill="var(--ink)" font-size="12">${ClusterView._esc(text)}</text>`;

        return `${ring}${dot}${chip}`;
    }

    /**
     * A numbered/iconed step card for the "Add a node" signpost (reuses the System
     * page's `sm-card` chrome).
     * @param mount - grid mount
     * @param icon - the step's emoji
     * @param title - the step heading (which machine)
     * @param note - the step body
     * @protected
     */
    protected static _stepCard(mount: JQuery, icon: string, title: string, note: string): void {
        const card = jQuery('<div class="sm-card"></div>').appendTo(mount);
        const hd = jQuery('<div class="sm-hd"></div>').appendTo(card);
        jQuery('<div class="sm-ic"></div>').text(icon).appendTo(hd);
        jQuery('<div class="sm-t"></div>').text(title).appendTo(hd);
        jQuery('<div class="sm-note"></div>').text(note).appendTo(card);
    }

    /**
     * A small key/value card.
     * @param mount - card row
     * @param title - card title
     * @param rows - [label, value] pairs
     * @protected
     */
    protected static _card(mount: JQuery, title: string, rows: [string, string][]): void {
        const card = jQuery(`<div class="ffx-card"><div class="hd"><span class="t">${ClusterView._esc(title)}</span></div></div>`).appendTo(mount);
        const bd = jQuery('<div class="bd"></div>').appendTo(card);
        const dl = jQuery('<dl class="ffx-kv"></dl>').appendTo(bd);

        for (const [k, v] of rows) {
            jQuery(`<dt>${ClusterView._esc(k)}</dt><dd>${ClusterView._esc(v)}</dd>`).appendTo(dl);
        }
    }

    /**
     * A muted empty-state line.
     * @param mount - page mount
     * @param note - the message
     * @protected
     */
    protected static _empty(mount: JQuery, note: string): void {
        jQuery(`<div class="ffx-empty">${ClusterView._esc(note)}</div>`).appendTo(mount);
    }

    /**
     * Minimal HTML escape.
     * @param value - raw text
     * @protected
     */
    protected static _esc(value: string): string {
        return jQuery('<div></div>').text(value).html();
    }

}
