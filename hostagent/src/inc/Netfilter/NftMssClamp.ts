import {Logger} from '@stefanwerfling/figtree';
import {execFile} from 'child_process';
import {writeFileSync} from 'fs';

/**
 * Where the generated nft script is written before `nft -f` applies it (same /tmp the
 * other hostagent runners use for their configs).
 */
const SCRIPT_PATH = '/tmp/ff-mss.nft';

/**
 * The static MSS-clamp ruleset: one dedicated table per family with a forward-hook chain
 * that clamps the TCP MSS of every SYN down to the path MTU (`rt mtu`). This is the
 * standard router fix for a PMTUD black hole — on a dynamic-prefix ISP whose IPv6 MTU is
 * 1492 (e.g. Telekom) and where ICMPv6 "Packet Too Big" is filtered in remote paths, a
 * downstream client that assumes a 1500-byte LAN MTU would negotiate an MSS that lets the
 * remote send full-size segments which then silently vanish at the 1492 uplink; every
 * streaming / large-transfer / long-lived connection stalls while short request/response
 * traffic works. `set rt mtu` is self-scoping: it only lowers the MSS when the route the
 * packet takes has a smaller MTU than the advertised one, so a 1500-byte LAN path is left
 * untouched and the 1492 WAN path is clamped to a safe MSS for BOTH directions.
 *
 * The idempotent `table … / delete table … / table … {}` idiom gives a clean atomic
 * replace: the bare `table` is a no-op add if it already exists, the `delete` removes it
 * wholesale, and the full definition re-adds it — so re-applying never stacks duplicate
 * rules.
 */
const CLAMP_RULESET = `
table ip ff-mss
delete table ip ff-mss
table ip6 ff-mss
delete table ip6 ff-mss
table ip ff-mss {
	chain clamp {
		type filter hook forward priority mangle; policy accept;
		tcp flags syn tcp option maxseg size set rt mtu
	}
}
table ip6 ff-mss {
	chain clamp {
		type filter hook forward priority mangle; policy accept;
		tcp flags syn tcp option maxseg size set rt mtu
	}
}
`;

/**
 * Run `nft <args>`; never rejects (resolves ok=false on error, e.g. the binary missing).
 * @param args - the `nft` command arguments
 */
function runNft(args: string[]): Promise<{ok: boolean; stderr: string;}> {
    return new Promise((resolve): void => {
        execFile('nft', args, (error, _stdout, stderr): void => {
            resolve({ok: !error, stderr: stderr ?? ''});
        });
    });
}

/**
 * Installs and maintains the router's TCP MSS-clamp table (Pi-router epic — NAT66/IPv6
 * stability). It lives in its OWN `ff-mss` tables, SEPARATE from the per-config router
 * ruleset the native netfilter binding programs: the clamp is a static, config-independent
 * rule, and rustables (0.8) cannot express the `exthdr`/`rt` TCP-option write that an MSS
 * clamp needs, so it is applied with the `nft` binary over the shared host network
 * namespace instead. Idempotent and self-healing: {@link ensure} re-installs the ruleset
 * only when the tables are missing, so a steady reconcile neither re-applies nor churns.
 */
export class NftMssClamp {

    /**
     * Whether a "could not apply" error was already logged, so a persistently missing/broken
     * `nft` binary warns once rather than every reconcile tick.
     */
    private _warned = false;

    /**
     * Ensure the MSS-clamp tables exist; (re)install the ruleset only if they are absent.
     * Best-effort — a missing `nft` binary or apply error is logged once and the box keeps
     * running (without the clamp), rather than crashing the reconcile loop.
     */
    public async ensure(): Promise<void> {
        const present = await runNft(['list', 'table', 'ip6', 'ff-mss']);

        if (present.ok) {
            return;
        }

        try {
            writeFileSync(SCRIPT_PATH, CLAMP_RULESET);
        } catch (error) {
            this._warnOnce('Hostagent MSS-clamp: could not write the nft script', `${error}`);

            return;
        }

        const applied = await runNft(['-f', SCRIPT_PATH]);

        if (applied.ok) {
            Logger.getLogger().info('Hostagent MSS-clamp: installed ff-mss tables (clamp TCP MSS to path MTU on forward, v4+v6)');
            this._warned = false;
        } else {
            this._warnOnce('Hostagent MSS-clamp: could not apply the ff-mss ruleset (is nftables available?)', applied.stderr.trim());
        }
    }

    /**
     * Log a warning exactly once until the next successful apply, to avoid flooding the
     * Log-Center when `nft` is unavailable on every tick.
     * @param message - the human-readable warning
     * @param detail - the underlying error text
     */
    private _warnOnce(message: string, detail: string): void {
        if (this._warned) {
            return;
        }

        this._warned = true;
        Logger.getLogger().warn(`${message}: ${detail}`);
    }

}
