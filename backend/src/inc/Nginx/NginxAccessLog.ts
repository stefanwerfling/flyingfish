import os from 'os';
import {Logger} from '@stefanwerfling/figtree';
import {FlyingFishConfig} from '../../Application/Config/FlyingFishConfig.js';
import {SysLogServer} from '../SysLogServer/SysLogServer.js';
import {NginxAccessLogSink} from '../Log/NginxAccessLogSink.js';
import {NginxTrafficMeter} from './NginxTrafficMeter.js';

/**
 * Owns the nginx access-log syslog server. nginx's `access_log` points at this server (the
 * config builder reads its address). Received lines are forwarded to the central Log-Center
 * via {@link NginxAccessLogSink} — rate-limited + bounded, so heavy traffic can never flood
 * the system (and UDP delivery means nginx itself never blocks).
 */
export class NginxAccessLog {

    private _syslog: SysLogServer | null = null;

    /**
     * The syslog server (or null when not started). The config builder reads its
     * address so nginx's access_log points at it.
     */
    public getServer(): SysLogServer | null {
        return this._syslog;
    }

    /**
     * Start the syslog server that receives nginx access logs.
     */
    public start(): void {
        // Bind on 0.0.0.0 so nginx can reach us whether it runs in THIS container (local,
        // via 127.0.0.1) or its OWN container (remote, via the backend's docker address).
        // nginx must TARGET the advertised address: the configured one, else the backend's
        // hostname (docker-DNS resolvable) in remote mode, else loopback.
        const nginxConfig = FlyingFishConfig.getInstance().get()?.nginx;
        const remote = Boolean(nginxConfig?.remote_url && nginxConfig?.secret);
        const advertise = FlyingFishConfig.getInstance().get()?.log?.nginxAccess?.syslogServer
            || process.env.FLYINGFISH_NGINX_ACCESSLOG_SERVER
            || (remote ? os.hostname() : '127.0.0.1');

        this._syslog = new SysLogServer({
            port: 514,
            address: '0.0.0.0',
            exclusive: true,
            advertiseAddress: advertise
        });
        this._syslog.setOnListen((sysLogServer) => {
            Logger.getLogger().info(
                'Listen started on: %s:%d (nginx targets %s)',
                sysLogServer.getOptions().address,
                sysLogServer.getOptions().port,
                sysLogServer.getAdvertiseAddress(),
                {
                    class: 'NginxAccessLog::start::SysLogServer::setOnListen'
                }
            );
        });

        this._syslog.setOnError((
            _sysLogServer,
            err
        ) => {
            Logger.getLogger().error('Syslog error', {
                error: err,
                class: 'NginxAccessLog::start::SysLogServer::setOnError'
            });
        });

        this._syslog.setOnMessage((
            _sysLogServer,
            msg
        ) => {
            const line = msg.toString();
            // Non-blocking hand-off: the sink rate-limits + bounds persistence (drop-on-overflow).
            NginxAccessLogSink.getInstance().offer(line);
            // Count per-domain request rate (O(1), unsampled) for the Routes traffic sparklines.
            NginxTrafficMeter.getInstance().offerLine(line);
        });

        this._syslog.listen();
    }

    /**
     * Close the syslog server.
     */
    public async close(): Promise<void> {
        if (this._syslog !== null) {
            this._syslog.close();
            this._syslog = null;
        }
    }

}
