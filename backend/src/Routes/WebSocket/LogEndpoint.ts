import {WebSocketCloseCode, WebSocketContext, WebSocketEndpoint, WebSocketEndpointOptions} from '@stefanwerfling/figtree';
import {SessionData, RightLog} from 'flyingfish_schemas';
import {Vts as SchemaBuilder} from 'vts';
import {WebSocket} from 'ws';
import {FlyingFishACLCheckUser} from '../../ACL/FlyingFishACLCheckUser.js';
import {LogStreamHub, LogStreamSubscriber} from '../../inc/Log/LogStreamHub.js';

/** Live logs; Figtree owns session validation, ACL, heartbeat and connection shutdown. */
export class LogEndpoint extends WebSocketEndpoint<unknown, SessionData> {

    private readonly _subscribers = new WeakMap<WebSocket, LogStreamSubscriber>();

    /** Registered endpoint path. */
    public override getPath(): string {
        return '/ws/logs';
    }

    /** Require an authenticated session before Figtree evaluates the central log right. */
    public override getOptions(): WebSocketEndpointOptions<unknown, SessionData> {
        return {
            description: 'Stream central logs filtered by area, level and text',
            sessionSchema: SchemaBuilder.object({
                id: SchemaBuilder.string(),
                user: SchemaBuilder.object({
                    userid: SchemaBuilder.number(),
                    isLogin: SchemaBuilder.equal(true),
                    role: SchemaBuilder.string(),
                    rights: SchemaBuilder.array(SchemaBuilder.string())
                })
            }, {objectSchema: {ignoreAdditionalItems: true}})
        };
    }

    /**
     * Subscribe after Figtree authorizes the handshake.
     * @param ctx - the accepted connection
     */
    public override async onConnect(ctx: WebSocketContext<SessionData>): Promise<void> {
        // Figtree's upgrade ACL takes only a role. Like Kavula's dashboard,
        // evaluate per-user rights before exposing any application data.
        if (!await FlyingFishACLCheckUser.check(ctx.session?.user, RightLog.logs_read)) {
            ctx.ws.close(WebSocketCloseCode.FORBIDDEN, 'User has no access!');

            return;
        }

        if (ctx.ws.readyState !== WebSocket.OPEN) {
            return;
        }

        const url = new URL(ctx.request.url ?? '', 'http://localhost');
        const areas = (url.searchParams.get('areas') ?? '').split(',').filter((entry) => entry !== '');
        const levels = (url.searchParams.get('levels') ?? '').split(',').filter((entry) => entry !== '');
        const text = (url.searchParams.get('text') ?? '').toLowerCase();
        const subscriber: LogStreamSubscriber = (record): void => {
            if (ctx.ws.readyState !== WebSocket.OPEN || ctx.ws.bufferedAmount > 1024 * 1024) {
                return;
            }

            if (areas.length > 0 && !areas.includes(record.area)) {
                return;
            }

            if (levels.length > 0 && !levels.includes(record.level)) {
                return;
            }

            if (text !== '' && !record.message.toLowerCase().includes(text)) {
                return;
            }

            ctx.ws.send(JSON.stringify(record));
        };

        if (!LogStreamHub.getInstance().subscribe(subscriber)) {
            ctx.ws.close(1013, 'too many live log subscribers');

            return;
        }

        this._subscribers.set(ctx.ws, subscriber);
    }

    /**
     * Remove the connection's subscription when Figtree closes it.
     * @param ctx - the closed connection
     */
    public override async onClose(ctx: WebSocketContext<SessionData>): Promise<void> {
        const subscriber = this._subscribers.get(ctx.ws);

        if (subscriber) {
            LogStreamHub.getInstance().unsubscribe(subscriber);
            this._subscribers.delete(ctx.ws);
        }
    }

}