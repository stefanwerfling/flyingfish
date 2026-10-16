import {ChildProcess, spawn} from 'child_process';
import {Logger} from '@stefanwerfling/figtree';

/**
 * NginxProcessAgent
 *
 * Runs and controls the local nginx binary inside the nginx container. This is
 * the process-control half that used to live in the backend's `NginxServer`,
 * moved next to nginx now that it runs in its own container (9.2.2). The backend
 * still writes the config to the shared volume and triggers reload/test through
 * the control HTTP server; the config is NOT generated here.
 */
export class NginxProcessAgent {

    /**
     * nginx binary command
     * @protected
     */
    protected _command: string = 'nginx';

    /**
     * path to the generated nginx.conf (shared volume)
     * @protected
     */
    protected _config: string;

    /**
     * nginx prefix path (shared volume)
     * @protected
     */
    protected _prefix: string;

    /**
     * the running nginx master process
     * @protected
     */
    protected _process: ChildProcess | null = null;

    /**
     * constructor
     * @param {string} config
     * @param {string} prefix
     */
    public constructor(config: string, prefix: string) {
        this._config = config;
        this._prefix = prefix;
    }

    /**
     * Build the nginx CLI arguments (config + prefix), mirroring the backend's
     * former NginxServer.
     * @returns {string[]}
     * @protected
     */
    protected _getArguments(): string[] {
        return [
            '-c', this._config,
            '-p', `${this._prefix}/servers`,
            '-g', 'error_log stderr notice;'
        ];
    }

    /**
     * Pipe a child process' stdout/stderr into the logger.
     * @param {ChildProcess} process
     * @protected
     */
    protected _pipeLogs(process: ChildProcess): void {
        process.stdout?.on('data', (buf: Buffer): void => {
            for (const entry of buf.toString().split('\n')) {
                if (entry.trim() !== '') {
                    Logger.getLogger().info('NginxProcessAgent::stdout: %s', entry);
                }
            }
        });

        process.stderr?.on('data', (buf: Buffer): void => {
            for (const entry of buf.toString().split('\n')) {
                if (entry.trim() === '') {
                    continue;
                }

                // nginx logs to stderr by design (error_log stderr notice) and
                // stamps each line with its own severity - map it instead of
                // flooding the log with level=error notices.
                if ((/\[(?:emerg|alert|crit|error)\]/u).test(entry)) {
                    Logger.getLogger().error('NginxProcessAgent::stderr: %s', entry);
                } else if (entry.includes('[warn]')) {
                    Logger.getLogger().warn('NginxProcessAgent::stderr: %s', entry);
                } else {
                    Logger.getLogger().info('NginxProcessAgent::stderr: %s', entry);
                }
            }
        });
    }

    /**
     * Start the nginx master process (kept in the foreground by `daemon off;` in the
     * generated config, so `_process` tracks the master).
     *
     * Idempotent: nginx is started twice on a normal boot — once here when the
     * nginxserver container comes up (main.ts), and again when the backend connects and
     * drives start() over the control API. A second `spawn` would launch a competing
     * nginx that fails to bind the ports the first master already holds, exits, and
     * leaves `_process` pointing at the dead competitor — so `isRun()` reports the whole
     * service unhealthy while the original master keeps serving. That is the
     * ServiceManager "nginx became unhealthy" flap + restart storm. When nginx is already
     * running, reload (to pick up the latest config from the shared volume) instead of
     * spawning a second process.
     */
    public start(): void {
        if (this.isRun()) {
            Logger.getLogger().silly('NginxProcessAgent::start: nginx already running — reloading instead of spawning a second process');
            this.reload();
            return;
        }

        const args = this._getArguments();

        Logger.getLogger().silly('NginxProcessAgent::start: %s %s', this._command, args.join(' '));

        this._process = spawn(this._command, args);
        this._pipeLogs(this._process);
    }

    /**
     * Stop the nginx process.
     */
    public stop(): void {
        spawn(this._command, ['-s', 'stop']);
    }

    /**
     * Reload the nginx process (re-reads the config written to the shared volume).
     */
    public reload(): void {
        const args = this._getArguments();
        args.push('-s', 'reload');

        const process = spawn(this._command, args);
        this._pipeLogs(process);
    }

    /**
     * Test the current config with `nginx -t`.
     * @returns {Promise<boolean>}
     */
    public testConfig(): Promise<boolean> {
        return new Promise<boolean>((resolve): void => {
            // Mirror start()/reload() args so the test runs with the SAME prefix
            // (`-p <prefix>/servers`). Without it `nginx -t` falls back to the compiled-in
            // prefix (/usr/local/nginx), fails to create its temp dirs there, and so fails
            // EVERY reload regardless of the config content. Pipe the child's output so a
            // real config error surfaces in the log instead of being swallowed.
            const test = spawn(this._command, ['-t', ...this._getArguments()]);
            this._pipeLogs(test);

            test.on('close', (code): void => {
                resolve(code === 0);
            });

            test.on('error', (): void => {
                resolve(false);
            });
        });
    }

    /**
     * Whether the nginx master process is running.
     * @returns {boolean}
     */
    public isRun(): boolean {
        return this._process !== null && this._process.exitCode === null;
    }

}