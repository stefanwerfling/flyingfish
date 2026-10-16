import {EventEmitter} from 'events';
import {WebSocket} from 'ws';
import {jest} from '@jest/globals';

export class TestLogSocket extends EventEmitter {

    public readyState: number = WebSocket.OPEN;

    public bufferedAmount = 0;

    public send = jest.fn();

    public close = jest.fn((code: number, reason: string): void => {
        this.readyState = WebSocket.CLOSED;
        this.emit('close', code, Buffer.from(reason));
    });

}