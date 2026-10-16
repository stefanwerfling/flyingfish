import dgram from 'dgram';

/**
 * SysLogServerListen
 */
export type SysLogServerListen = (sysLogServer: SysLogServer) => void;

/**
 * SysLogServerMessage
 */
export type SysLogServerMessage = (sysLogServer: SysLogServer, msg: Buffer, remote: dgram.RemoteInfo) => void;

/**
 * SysLogServerError
 */
export type SysLogServerError = (sysLogServer: SysLogServer, err: Error) => void;

/**
 * SysLogServerOptions
 */
export type SysLogServerOptions = {
    port: number;
    address: string;
    exclusive: boolean;
    // The address nginx should SEND to (advertised), when it differs from the bind address —
    // e.g. bind 0.0.0.0 to accept from the docker network while nginx targets the backend's
    // reachable IP. Defaults to `address`.
    advertiseAddress?: string;
};

/**
 * https://github.com/guithess/syslog-server/blob/master/index.js
 * http://nginx.org/en/docs/syslog.html
 * https://www.velebit.ai/blog/nginx-json-logging/
 */
export class SysLogServer {

    protected _options: SysLogServerOptions;

    /**
     * _socket
     * @protected
     */
    protected _socket: dgram.Socket | null;

    protected _onListen: SysLogServerListen | undefined;
    protected _onMessage: SysLogServerMessage | undefined;
    protected _onError: SysLogServerError | undefined;

    /**
     * constructor
     * @param options
     */
    public constructor(options: SysLogServerOptions = {
        port: 514,
        address: '127.0.0.1',
        exclusive: true
    }) {
        this._socket = null;
        this._options = options;
    }

    /**
     * getOptions
     */
    public getOptions(): SysLogServerOptions {
        return this._options;
    }

    /**
     * setOnListen
     * @param onListen
     */
    public setOnListen(onListen: SysLogServerListen): void {
        this._onListen = onListen;
    }

    /**
     * setOnMessage
     * @param onMessage
     */
    public setOnMessage(onMessage: SysLogServerMessage): void {
        this._onMessage = onMessage;
    }

    /**
     * setOnError
     * @param onError
     */
    public setOnError(onError: SysLogServerError): void {
        this._onError = onError;
    }

    /**
     * listen
     */
    public listen(): void {
        this._socket = dgram.createSocket('udp4');

        this._socket.on('listening', () => {
            if (this._onListen) {
                this._onListen(this);
            }
        });

        this._socket.on('error', (err) => {
            if (this._onError) {
                this._onError(this, err);
            }
        });

        this._socket.on('message', (msg, remote) => {
            if (this._onMessage) {
                this._onMessage(this, msg, remote);
            }
        });

        this._socket.bind({
            port: this._options.port,
            address: this._options.address,
            exclusive: this._options.exclusive
        });
    }

    /**
     * The address nginx should send its access logs to (the advertised address, falling back
     * to the bind address). Used by the config builder for the `access_log syslog:server=…`.
     */
    public getAdvertiseAddress(): string {
        return this._options.advertiseAddress ?? this._options.address;
    }

    /**
     * isRunning
     */
    public isRunning(): boolean {
        return this._socket !== null;
    }

    /**
     * Close the server
     */
    public close(): void {
        if (this._socket !== null) {
            this._socket.close();
            this._socket = null;
        }
    }

}