/** Application roles; persisted group roles contribute effective per-user rights. */
export enum Role {
    root = 'root',
    user = 'user',
    guest = 'guest'
}

/** RightLog permission keys, shared by backend and frontend. */
export enum RightLog {
    logs = 'logs',
    logs_read = 'logs.read'
}

/** RightDomain permission keys, shared by backend and frontend. */
export enum RightDomain {
    domain = 'domain',
    domain_read = 'domain.read',
    domain_create = 'domain.create',
    domain_write = 'domain.write',
    domain_delete = 'domain.delete',
    domain_permissions_manage = 'domain.permissions.manage'
}

/** RightRouter permission keys, shared by backend and frontend. */
export enum RightRouter {
    router = 'router',
    router_read = 'router.read'
}

/** RightNetwork permission keys, shared by backend and frontend. */
export enum RightNetwork {
    network = 'network',
    network_write = 'network.write'
}

/** RightNat permission keys, shared by backend and frontend. */
export enum RightNat {
    nat = 'nat',
    nat_write = 'nat.write'
}

/** RightDhcp permission keys, shared by backend and frontend. */
export enum RightDhcp {
    dhcp = 'dhcp',
    dhcp_write = 'dhcp.write'
}

/** RightCluster permission keys, shared by backend and frontend. */
export enum RightCluster {
    cluster = 'cluster',
    cluster_manage = 'cluster.manage'
}

/** RightRbac permission keys, shared by backend and frontend. */
export enum RightRbac {
    rbac = 'rbac',
    rbac_manage = 'rbac.manage'
}

/** RightUsers permission keys, shared by backend and frontend. */
export enum RightUsers {
    users = 'users',
    users_manage = 'user.manage'
}

/** Built-in application rights; custom DB permissions retain their string keys. */
export type FlyingFishRights = RightLog | RightDomain | RightRouter | RightNetwork | RightNat | RightDhcp | RightCluster | RightRbac | RightUsers;