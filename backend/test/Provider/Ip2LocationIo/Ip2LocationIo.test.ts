import {Ip2LocationIo} from '../../../src/inc/Provider/Ip2LocationIo/Ip2LocationIo.js';

/**
 * Answers recorded from https://api.ip2location.io/?ip=... without an api key.
 */
const answerIpv4 = {
    ip: '8.8.8.8',
    country_code: 'US',
    country_name: 'United States of America',
    region_name: 'California',
    city_name: 'Mountain View',
    latitude: 37.38605,
    longitude: -122.08385,
    zip_code: '94043',
    time_zone: '-08:00',
    asn: '15169',
    as: 'Google LLC',
    is_proxy: false,
    message: 'Limit to 1,000 queries per day. Sign up for a Free plan at https://www.ip2location.io to get 50K queries per month.'
};

const answerPrivate = {
    ip: '10.0.0.1',
    country_code: null,
    country_name: null,
    region_name: null,
    city_name: null,
    latitude: null,
    longitude: null,
    zip_code: null,
    time_zone: null,
    asn: null,
    as: null,
    is_proxy: false
};

describe('Ip2LocationIo.parse', () => {
    test('reads an answer without an api key', () => {
        const data = Ip2LocationIo.parse(answerIpv4);

        expect(data).not.toBeNull();
        expect(data?.ip).toBe('8.8.8.8');
        expect(data?.country_code).toBe('US');
        expect(data?.city_name).toBe('Mountain View');
        expect(data?.latitude).toBe(37.38605);
        expect(data?.asn).toBe('15169');
        expect(data?.as).toBe('Google LLC');
        expect(data?.time_zone).toBe('-08:00');
    });

    test('reads an answer with more fields from a paid plan', () => {
        const data = Ip2LocationIo.parse({
            ...answerIpv4,
            isp: 'Google LLC',
            domain: 'google.com',
            proxy: {
                is_vpn: false
            }
        });

        expect(data?.country_code).toBe('US');
    });

    test('reads an answer for an address without location', () => {
        const data = Ip2LocationIo.parse(answerPrivate);

        expect(data?.ip).toBe('10.0.0.1');
        expect(data?.latitude).toBeNull();
    });

    test('an error answer gives null', () => {
        expect(Ip2LocationIo.parse({
            error: {
                error_code: 10001,
                error_message: 'Invalid IP address.'
            }
        })).toBeNull();
    });

    test('an unknown answer gives null', () => {
        expect(Ip2LocationIo.parse(null)).toBeNull();
        expect(Ip2LocationIo.parse('<html></html>')).toBeNull();
    });
});