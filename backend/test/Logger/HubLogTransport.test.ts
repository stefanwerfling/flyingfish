import {jest} from '@jest/globals';
import {HubLogTransport} from '../../../core/src/inc/Logger/HubLogTransport.js';

const reply = (accepted: number): Response => new Response(JSON.stringify({statusCode: '200', accepted: accepted}));

describe('HubLogTransport delivery acknowledgements', () => {
    let transport: HubLogTransport;
    let fetchMock: ReturnType<typeof jest.fn<typeof fetch>>;

    const enqueue = (message: string): void => transport.log({level: 'info', message: message}, () => undefined);
    const tick = async(): Promise<void> => {
        await jest.advanceTimersByTimeAsync(100);
    };
    const messages = (call: number): string[] => {
        const body = JSON.parse(fetchMock.mock.calls[call][1]!.body as string);

        return body.records.map((record: {message: string;}) => record.message);
    };

    beforeEach(() => {
        jest.useFakeTimers();
        fetchMock = jest.fn<typeof fetch>();
        transport = new HubLogTransport({
            hubUrl: 'https://hub', secret: 'test', area: 'test',
            batchSize: 10, maxQueue: 3, flushIntervalMs: 100, requestTimeoutMs: 50,
            fetchImpl: fetchMock
        });
    });

    afterEach(() => {
        transport.close();
        jest.useRealTimers();
    });

    test.each([
        ['HTTP error', (): Promise<Response> => Promise.resolve(new Response('unavailable', {status: 503}))],
        ['application error', (): Promise<Response> => Promise.resolve(new Response(JSON.stringify({statusCode: '500', accepted: 0})))],
        ['malformed JSON', (): Promise<Response> => Promise.resolve(new Response('{'))],
        ['missing acknowledgement', (): Promise<Response> => Promise.resolve(new Response('{}'))],
        ['invalid count', (): Promise<Response> => Promise.resolve(reply(20))],
        ['network error', (): Promise<Response> => Promise.reject(new Error('offline'))]
    ])('retries the batch after %s', async(_label, response) => {
        fetchMock.mockImplementationOnce(response).mockResolvedValueOnce(reply(1));
        enqueue('keep me');
        await tick();
        await tick();
        await tick();

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(messages(0)).toEqual(['keep me']);
        expect(messages(1)).toEqual(['keep me']);
    });

    test('retries only the unacknowledged suffix', async() => {
        fetchMock.mockResolvedValueOnce(reply(1)).mockResolvedValueOnce(reply(2));
        enqueue('first');
        enqueue('second');
        enqueue('third');
        await tick();
        await tick();
        await tick();

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(messages(1)).toEqual(['second', 'third']);
    });

    test('aborts a stalled request and retries without overlapping requests', async() => {
        fetchMock.mockImplementationOnce(async(_url, options) => new Promise((_resolve, reject) => {
            options!.signal!.addEventListener('abort', () => reject(new Error('aborted')), {once: true});
        })).mockResolvedValueOnce(reply(1));
        enqueue('timeout');
        await tick();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await tick();
        await tick();

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0][1]!.signal!.aborted).toBe(true);
        expect(messages(1)).toEqual(['timeout']);
    });

    test('times out while reading the response body', async() => {
        fetchMock.mockImplementationOnce(async(_url, options) => ({
            ok: true,
            json: async() => new Promise((_resolve, reject) => {
                options!.signal!.addEventListener('abort', () => reject(new Error('aborted')), {once: true});
            })
        } as Response)).mockResolvedValueOnce(reply(1));
        enqueue('slow body');
        await tick();
        await tick();
        await tick();

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(messages(1)).toEqual(['slow body']);
    });

    test('keeps the newest records within the queue cap during an outage', async() => {
        fetchMock.mockImplementationOnce(async() => {
            enqueue('new 1');
            enqueue('new 2');
            enqueue('new 3');
            throw new Error('offline');
        }).mockResolvedValueOnce(reply(3));
        enqueue('old');
        await tick();
        await tick();

        expect(messages(1)).toEqual(['new 1', 'new 2', 'new 3']);
    });
});