import {WebSocketEndpoint, WebSocketEndpointLoader} from '@stefanwerfling/figtree';
import {LogEndpoint} from '../../Routes/WebSocket/LogEndpoint.js';

/** Register the application's live-log endpoint with Figtree's HttpService. */
export class LogEndpointLoader extends WebSocketEndpointLoader {

    /** Load application endpoints. */
    public static override async loadEndpoints(): Promise<WebSocketEndpoint[]> {
        return [new LogEndpoint()];
    }

}