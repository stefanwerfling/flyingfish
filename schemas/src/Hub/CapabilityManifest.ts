import {ExtractSchemaResultType, Vts} from 'vts';

/**
 * How a UI page contributed by a capability is rendered by the Hub frontend.
 * - `schema`: generic UI generated from the referenced VTS config/API schema.
 * - `bundle`: a micro-frontend JS bundle loaded dynamically for complex views.
 */
export enum CapabilityUiRenderType {
    schema = 'schema',
    bundle = 'bundle'
}

/**
 * Descriptor of a registering part (container/service).
 */
export const SchemaPartDescriptor = Vts.object({
    id: Vts.string(),
    name: Vts.string(),
    version: Vts.string(),
    instanceId: Vts.string(),
    roles: Vts.array(Vts.string())
});

/**
 * PartDescriptor
 */
export type PartDescriptor = ExtractSchemaResultType<typeof SchemaPartDescriptor>;

/**
 * A single API action a capability exposes. Either an HTTP `method`+`path` or an
 * event `channel`; `requestSchema`/`responseSchema` reference VTS schema names.
 */
export const SchemaCapabilityApiAction = Vts.object({
    action: Vts.string(),
    method: Vts.optional(Vts.string()),
    channel: Vts.optional(Vts.string()),
    path: Vts.optional(Vts.string()),
    requestSchema: Vts.optional(Vts.string()),
    responseSchema: Vts.optional(Vts.string())
});

/**
 * CapabilityApiAction
 */
export type CapabilityApiAction = ExtractSchemaResultType<typeof SchemaCapabilityApiAction>;

/**
 * A menu entry contributed to the Hub sidebar.
 */
export const SchemaCapabilityUiMenu = Vts.object({
    id: Vts.string(),
    label: Vts.string(),
    icon: Vts.optional(Vts.string()),
    parent: Vts.optional(Vts.string()),
    order: Vts.number()
});

/**
 * CapabilityUiMenu
 */
export type CapabilityUiMenu = ExtractSchemaResultType<typeof SchemaCapabilityUiMenu>;

/**
 * A page contributed by a capability.
 */
export const SchemaCapabilityUiPage = Vts.object({
    id: Vts.string(),
    route: Vts.string(),
    menuId: Vts.string(),
    render: Vts.enum(CapabilityUiRenderType),
    ref: Vts.optional(Vts.string()),
    permissions: Vts.array(Vts.string())
});

/**
 * CapabilityUiPage
 */
export type CapabilityUiPage = ExtractSchemaResultType<typeof SchemaCapabilityUiPage>;

/**
 * A dialog contributed by a capability (schema-rendered).
 */
export const SchemaCapabilityUiDialog = Vts.object({
    id: Vts.string(),
    schemaRef: Vts.string()
});

/**
 * A dashboard widget contributed by a capability.
 */
export const SchemaCapabilityUiWidget = Vts.object({
    dashboardSlot: Vts.string(),
    ref: Vts.string()
});

/**
 * CapabilityUiWidget
 */
export type CapabilityUiWidget = ExtractSchemaResultType<typeof SchemaCapabilityUiWidget>;

/**
 * The UI contributions of a capability.
 */
export const SchemaCapabilityUi = Vts.object({
    menu: Vts.optional(Vts.array(SchemaCapabilityUiMenu)),
    pages: Vts.optional(Vts.array(SchemaCapabilityUiPage)),
    dialogs: Vts.optional(Vts.array(SchemaCapabilityUiDialog)),
    widgets: Vts.optional(Vts.array(SchemaCapabilityUiWidget))
});

/**
 * Reference to the VTS config schema for a capability's settings mask.
 */
export const SchemaCapabilityConfig = Vts.object({
    schemaRef: Vts.string()
});

/**
 * Health-check declaration for a capability.
 */
export const SchemaCapabilityHealth = Vts.object({
    endpoint: Vts.optional(Vts.string()),
    interval: Vts.number()
});

/**
 * A permission a capability defines, for RBAC (epic 9.5.13). A module (first- or
 * third-party) declares its OWN rights here — the key is the permission string used both
 * as the route guard (`aclRight`) and the sidebar gate, following the `<module>.<action>`
 * convention (e.g. `listen.read`); the label is shown in the RBAC admin UI. The Hub
 * aggregates these across every registered part to build the grantable catalog, so no
 * right is hardcoded centrally and a new module becomes grantable just by registering.
 */
export const SchemaCapabilityPermission = Vts.object({
    key: Vts.string(),
    label: Vts.string()
});

/**
 * CapabilityPermission
 */
export type CapabilityPermission = ExtractSchemaResultType<typeof SchemaCapabilityPermission>;

/**
 * A single capability a part provides.
 */
export const SchemaCapability = Vts.object({
    key: Vts.string(),
    version: Vts.string(),
    dependsOn: Vts.array(Vts.string()),
    api: Vts.optional(Vts.array(SchemaCapabilityApiAction)),
    config: Vts.optional(SchemaCapabilityConfig),
    ui: Vts.optional(SchemaCapabilityUi),
    events: Vts.optional(Vts.array(Vts.string())),
    dbEntities: Vts.optional(Vts.array(Vts.string())),
    health: Vts.optional(SchemaCapabilityHealth),
    // RBAC permissions this capability defines (self-declared by the module).
    permissions: Vts.optional(Vts.array(SchemaCapabilityPermission))
});

/**
 * Capability
 */
export type Capability = ExtractSchemaResultType<typeof SchemaCapability>;

/**
 * The capability manifest a part sends to the Hub on registration. `schemaVersion`
 * enables forward-compatible version negotiation (unknown fields are tolerated).
 */
export const SchemaCapabilityManifest = Vts.object({
    schemaVersion: Vts.string(),
    part: SchemaPartDescriptor,
    capabilities: Vts.array(SchemaCapability)
});

/**
 * CapabilityManifest
 */
export type CapabilityManifest = ExtractSchemaResultType<typeof SchemaCapabilityManifest>;