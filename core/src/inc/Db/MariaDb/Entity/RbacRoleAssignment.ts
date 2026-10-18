import {Entity, Column} from 'typeorm';
import {DBBaseEntityUuid} from '../DBBaseEntityUuid.js';

/**
 * RbacRoleAssignment — grants a role to a group, optionally scoped to a resource
 * (RBAC epic 9.5.13/9.5.12.4). This is what makes rights per-resource: an empty
 * `resource_type` (and `resource_id` 0 / `resource_uuid` '') is a GLOBAL grant; otherwise
 * the grant applies only to that resource. Cluster-addressable resource types scope by
 * `resource_uuid` — a cluster-stable UUID (e.g. `node-group`, or `domain` via its
 * `cluster_uuid`) — so the grant gossips and means the same resource on every node;
 * `resource_id` (node-local int) is kept only for any resource type still keyed that way.
 * Plain id-column join, no DB foreign keys. A cluster-global POLICY
 * entity: its own id and the group/role refs are cluster-stable UUIDs so the grant
 * gossips/shares across nodes (9.5.12, A+C).
 */
@Entity({name: 'rbac_role_assignment'})
export class RbacRoleAssignment extends DBBaseEntityUuid {

    /**
     * the group the role is granted to (UUID of a cluster-global rbac_group)
     */
    @Column({
        type: 'varchar',
        length: 36,
        default: ''
    })
    public group_id!: string;

    /**
     * the granted role (UUID of a cluster-global rbac_role)
     */
    @Column({
        type: 'varchar',
        length: 36,
        default: ''
    })
    public role_id!: string;

    /**
     * the resource type this grant is scoped to (empty = global)
     */
    @Column({
        type: 'varchar',
        length: 64,
        default: ''
    })
    public resource_type!: string;

    /**
     * the resource id this grant is scoped to (0 = none/global) — legacy node-local
     * int-keyed scope, kept for any resource type not addressed cluster-wide
     */
    @Column({
        default: 0
    })
    public resource_id!: number;

    /**
     * the resource uuid this grant is scoped to ('' = none/global) — used by
     * cluster-addressable resource types (e.g. `node-group`, `domain`); mutually exclusive
     * with `resource_id`, which field is meaningful depends on `resource_type`
     */
    @Column({
        type: 'varchar',
        length: 36,
        default: ''
    })
    public resource_uuid!: string;

}