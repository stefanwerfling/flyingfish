import {createRequire} from 'module';

const require = createRequire(import.meta.url);

/**
 * Load this package's native binding (the napi addon `./index.js` → `netfilter.<triple>.node`),
 * or `null` if it is unavailable. The addon is built per-platform, so it is loaded
 * DEFENSIVELY: a missing / mis-built `.node`, or one exposing no `applyRouter`, returns `null`
 * (the caller runs without applying a ruleset) instead of throwing at import time. This is the
 * one piece of TypeScript the native package owns — consumers import it instead of hand-rolling
 * the `require`.
 * @returns {import('./loader.d.mts').NetfilterNativeBinding | null}
 */
export function loadNetfilterBinding() {
    try {
        const addon = require('./index.js');

        return typeof addon.applyRouter === 'function' ? addon : null;
    } catch {
        return null;
    }
}
