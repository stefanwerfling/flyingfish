import {DefaultRouteCheckUserLogin} from '@stefanwerfling/figtree';
import {FlyingFishACLRouteCheckUserIsLogin} from '../../ACL/FlyingFishACLRouteCheckUserIsLogin.js';

/** Login-only route guard; ACL-protected routes use FlyingFishACLRouteCheckUser. */
export const FlyingFishRouteCheckUserLogin: DefaultRouteCheckUserLogin = FlyingFishACLRouteCheckUserIsLogin.check;

/** Pure login predicate for routes that branch on the session state. */
export const isFlyingFishUserLogin = FlyingFishACLRouteCheckUserIsLogin.isLogin;