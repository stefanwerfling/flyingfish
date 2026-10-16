import {DefaultRouteCheckUserLogin} from '@stefanwerfling/figtree';
import {FlyingFishACLSession} from '../ACL/FlyingFishACLSession.js';

/** Figtree login/ACL guard with compatibility for FlyingFish's numeric user ids. */
export const FlyingFishRouteCheckUserLogin: DefaultRouteCheckUserLogin = FlyingFishACLSession.checkLogin;

/** Login-only predicate for routes that branch on the session state. */
export const isFlyingFishUserLogin = FlyingFishACLSession.isLogin;