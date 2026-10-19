import {CapabilityManifest, CapabilityUiRenderType} from './CapabilityManifest.js';

/**
 * Capability manifest for the backend part itself (v2 modular architecture).
 *
 * The backend is also a part: besides hosting the Hub it owns the core admin
 * capabilities (dashboard, credentials, users, settings). It registers this
 * manifest in-process at boot (co-located part). API paths/schemaRefs mirror the
 * real backend controllers under the part-namespaced /backend/* gateway paths.
 * Purely additive: declaration only, no runtime wiring.
 * @param {string} instanceId - unique id of this backend part instance
 * @returns {CapabilityManifest}
 */
export const buildBackendCapabilityManifest = (instanceId: string): CapabilityManifest => {
    return {
        schemaVersion: '1.0.0',
        part: {
            id: 'backend',
            name: 'FlyingFish Backend',
            version: '1.0.0',
            instanceId: instanceId,
            roles: ['backend', 'hub']
        },
        capabilities: [
            {
                key: 'dashboard',
                version: '1.0.0',
                dependsOn: [],
                api: [
                    {
                        action: 'dashboard-info',
                        method: 'GET',
                        path: '/backend/dashboard/info',
                        responseSchema: 'SchemaDashboardInfoResponse'
                    }
                ],
                ui: {
                    menu: [
                        {
                            id: 'dashboard',
                            label: 'Dashboard',
                            icon: 'tachometer-alt',
                            order: 5
                        }
                    ],
                    pages: [
                        {
                            id: 'dashboard',
                            route: '/backend/dashboard',
                            menuId: 'dashboard',
                            render: CapabilityUiRenderType.schema,
                            ref: 'dashboard',
                            permissions: ['dashboard:read']
                        }
                    ]
                },
                events: [],
                health: {
                    endpoint: '/health',
                    interval: 30
                }
            },
            {
                key: 'credentials',
                version: '1.0.0',
                dependsOn: [],
                api: [
                    {
                        action: 'credential-list',
                        method: 'GET',
                        path: '/backend/credential/list',
                        responseSchema: 'SchemaCredentialResponse'
                    },
                    {
                        action: 'credential-provider-list',
                        method: 'GET',
                        path: '/backend/credential/provider/list',
                        responseSchema: 'SchemaCredentialProviderResponse'
                    },
                    {
                        action: 'credential-save',
                        method: 'POST',
                        path: '/backend/credential/save',
                        requestSchema: 'SchemaCredential',
                        responseSchema: 'SchemaDefaultReturn'
                    }
                ],
                ui: {
                    menu: [
                        {
                            id: 'credential',
                            label: 'Credential',
                            icon: 'book',
                            order: 20
                        }
                    ],
                    pages: [
                        {
                            id: 'credential',
                            route: '/backend/credential',
                            menuId: 'credential',
                            render: CapabilityUiRenderType.schema,
                            ref: 'credential',
                            permissions: ['credential:read']
                        }
                    ]
                },
                events: [],
                dbEntities: ['Credential', 'CredentialUser', 'CredentialLocation'],
                health: {
                    endpoint: '/health',
                    interval: 30
                },
                permissions: [
                    {key: 'credential.read', label: 'View credentials'},
                    {key: 'credential.write', label: 'Create / edit credentials'},
                    {key: 'credential.delete', label: 'Delete credentials'}
                ]
            },
            {
                key: 'settings',
                version: '1.0.0',
                dependsOn: [],
                api: [
                    {
                        action: 'settings-list',
                        method: 'GET',
                        path: '/backend/settings/list',
                        responseSchema: 'SchemaSettingsResponse'
                    },
                    {
                        action: 'settings-save',
                        method: 'POST',
                        path: '/backend/settings/save',
                        requestSchema: 'SchemaSettingsList',
                        responseSchema: 'SchemaDefaultReturn'
                    }
                ],
                ui: {
                    menu: [
                        {
                            id: 'settings',
                            label: 'Settings',
                            icon: 'cogs',
                            order: 90
                        }
                    ],
                    pages: [
                        {
                            id: 'settings',
                            route: '/backend/settings',
                            menuId: 'settings',
                            render: CapabilityUiRenderType.schema,
                            ref: 'settings',
                            permissions: ['settings:read']
                        }
                    ]
                },
                events: [],
                dbEntities: ['Settings'],
                health: {
                    endpoint: '/health',
                    interval: 30
                },
                permissions: [
                    {key: 'settings.read', label: 'View settings'},
                    {key: 'settings.write', label: 'Edit settings'}
                ]
            },
            {
                key: 'users',
                version: '1.0.0',
                dependsOn: ['settings'],
                api: [
                    {
                        action: 'user-info',
                        method: 'GET',
                        path: '/backend/user/info',
                        responseSchema: 'SchemaUserInfoResponse'
                    },
                    {
                        action: 'user-list',
                        method: 'GET',
                        path: '/backend/user/list',
                        responseSchema: 'SchemaUserListResponse'
                    },
                    {
                        action: 'user-save',
                        method: 'POST',
                        path: '/backend/user/save',
                        requestSchema: 'SchemaUserEntry',
                        responseSchema: 'SchemaDefaultReturn'
                    }
                ],
                ui: {
                    menu: [
                        {
                            id: 'users-settings',
                            label: 'Users',
                            icon: 'users',
                            parent: 'settings',
                            order: 95
                        }
                    ],
                    pages: [
                        {
                            id: 'users',
                            route: '/backend/users',
                            menuId: 'users-settings',
                            render: CapabilityUiRenderType.schema,
                            ref: 'users',
                            permissions: ['users:read']
                        }
                    ]
                },
                events: [],
                dbEntities: ['User'],
                health: {
                    endpoint: '/health',
                    interval: 30
                },
                permissions: [
                    {key: 'user.read', label: 'View users'},
                    {key: 'user.manage', label: 'Create / edit / delete users'}
                ]
            },
            // RBAC-only capabilities: these backend-owned features declare their rights for
            // the permission catalog but carry no api/ui block here (served by existing
            // backend controllers). A third-party module declares its own the same way.
            {
                key: 'ipaccess',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'ipaccess.read', label: 'View IP access lists'},
                    {key: 'ipaccess.write', label: 'Edit IP access lists'},
                    {key: 'ipaccess.delete', label: 'Delete IP access entries'}
                ]
            },
            {
                key: 'ssl',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'ssl.read', label: 'View certificates'},
                    {key: 'ssl.write', label: 'Request / manage certificates'}
                ]
            },
            {
                key: 'plugin',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'plugin.read', label: 'View plugins'},
                    {key: 'plugin.write', label: 'Configure / enable plugins'}
                ]
            },
            {
                key: 'dyndnsclient',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'dyndnsclient.read', label: 'View DynDNS clients'},
                    {key: 'dyndnsclient.write', label: 'Create / edit DynDNS clients'},
                    {key: 'dyndnsclient.delete', label: 'Delete DynDNS clients'}
                ]
            },
            {
                key: 'upnpnat',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'upnpnat.read', label: 'View UPnP mappings'},
                    {key: 'upnpnat.write', label: 'Create / edit UPnP mappings'},
                    {key: 'upnpnat.delete', label: 'Delete UPnP mappings'}
                ]
            },
            {
                key: 'gateway',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'gateway.read', label: 'View gateway identifiers'},
                    {key: 'gateway.write', label: 'Create / edit gateway identifiers'},
                    {key: 'gateway.delete', label: 'Delete gateway identifiers'}
                ]
            },
            {
                key: 'system',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'system.read', label: 'View node system config'},
                    {key: 'system.write', label: 'Edit node system config / mode'}
                ]
            },
            {
                key: 'registry-view',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'registry.read', label: 'View the node registry'}
                ]
            },
            {
                key: 'logs',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'logs.read', label: 'View logs'}
                ]
            },
            {
                key: 'cluster-management',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'cluster.read', label: 'View the cluster'},
                    {key: 'cluster.manage', label: 'Manage the cluster (nodes, groups, mesh)'}
                ]
            },
            {
                key: 'rbac',
                version: '1.0.0',
                dependsOn: [],
                permissions: [
                    {key: 'rbac.manage', label: 'Manage roles, groups and permissions'}
                ]
            }
        ]
    };
};