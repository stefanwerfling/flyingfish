import {Entity, Column, Index} from 'typeorm';
import {DBBaseEntityId} from '../DBBaseEntityId.js';

/**
 * Domain Entity
 */
@Entity({name: 'domain'})
export class Domain extends DBBaseEntityId {

    /**
     * domain name
     */
    @Index()
    @Column({
        type: 'varchar',
        length: 512
    })
    public domainname!: string;

    /**
     * fix domain
     */
    @Column({
        default: false
    })
    public fixdomain!: boolean;

    /**
     * recordless
     */
    @Column({
        default: false
    })
    public recordless!: boolean;

    /**
     * disable the listen
     */
    @Index()
    @Column({
        type: 'bool',
        default: false
    })
    public disable!: boolean;

    @Index()
    @Column({
        default: 0
    })
    public parent_id!: number;

    /**
     * Cluster-stable identifier for this domain (Cluster/Mesh epic 9.5.13). The row's
     * `id` is a node-local autoincrement int and therefore means a different domain on
     * every node, so it cannot scope a cluster-global RBAC grant. This UUID is generated
     * once on create and never changes, so a per-domain role grant (resource_type
     * `domain`, resource_uuid this value) gossips across the mesh and matches only on the
     * node that actually owns this domain — the same model `node-group` grants use.
     */
    @Column({
        type: 'varchar',
        length: 36,
        default: ''
    })
    public cluster_uuid!: string;

    /**
     * Cluster failover priority for this domain on this node (Cluster/Mesh epic
     * 9.5.14): lower = higher priority (the primary). The cluster's DNS A record
     * follows the lowest-priority live node, so a domain fails over to the next node
     * when its primary is down.
     */
    @Column({
        default: 0
    })
    public cluster_priority!: number;

}