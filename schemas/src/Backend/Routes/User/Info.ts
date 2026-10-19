import {ExtractSchemaResultType, Vts} from 'vts';
import {SchemaDefaultReturn} from '../../../Core/Server/Routes/DefaultReturn.js';

/**
 * SchemaUserData
 */
export const SchemaUserData = Vts.object({
    id: Vts.number(),
    username: Vts.string(),
    email: Vts.string()
});

/**
 * UserData
 */
export type UserData = ExtractSchemaResultType<typeof SchemaUserData>;

/**
 * SchemaUserInfo
 */
export const SchemaUserInfo = Vts.object({
    islogin: Vts.boolean(),
    user: Vts.optional(SchemaUserData),
    // The logged-in user's effective global rights (RBAC epic 9.5.13): the role
    // (`root` for a superadmin holding the `*` wildcard, else `user`) and the flat list
    // of granted permission keys. Optional so an older backend that omits them stays
    // compatible — the frontend then falls back to showing everything (fail-open).
    role: Vts.optional(Vts.string()),
    rights: Vts.optional(Vts.array(Vts.string()))
});

/**
 * UserInfo
 */
export type UserInfo = ExtractSchemaResultType<typeof SchemaUserInfo>;

/**
 * SchemaUserInfoResponse
 */
export const SchemaUserInfoResponse = SchemaDefaultReturn.extend({
    data: Vts.optional(SchemaUserInfo)
});

/**
 * UserInfoResponse
 */
export type UserInfoResponse = ExtractSchemaResultType<typeof SchemaUserInfoResponse>;