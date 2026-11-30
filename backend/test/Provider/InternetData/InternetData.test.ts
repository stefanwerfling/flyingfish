/**
 * Unit test for the InternetData provider schema (network-free).
 *
 * The answer is a saved response of https://api.internetdata.io/8.8.8.8 without an api key.
 */
import {SchemaErrors} from 'vts';
import {SchemaInternetDataIp} from '../../../src/inc/Provider/InternetData/InternetData.js';

const answer = {
    ip: '8.8.8.8',
    is_bogon: false,
    is_tor: false,
    is_relay: false,
    is_anycast: true,
    location: {
        continent: 'NA',
        continent_name: 'North America',
        country: 'US',
        country_name: 'United States',
        timezone: 'America/Los_Angeles',
        currency_code: 'USD',
        currency_name: 'Dollar',
        currency_symbol: '$',
        flag_emoji: '🇺🇸',
        flag_unicode: 'U+1F1FA U+1F1F8'
    },
    tor: {},
    relay: {},
    asn: {
        asn: 15169,
        name: 'Google LLC',
        domain: 'google.com',
        prefix: '8.8.8.0/24',
        country: 'US',
        rpki_status: 'valid'
    },
    hostname: 'dns.google'
};

describe('testing InternetData answer schema', () => {
    test('answer without an api key is valid', () => {
        const errors: SchemaErrors = [];

        expect(SchemaInternetDataIp.validate(answer, errors)).toBe(true);
        expect(errors).toEqual([]);
    });

    test('answer without an ip is not valid', () => {
        expect(SchemaInternetDataIp.validate({...answer, ip: undefined}, [])).toBe(false);
    });

    test('answer with a wrong asn type is not valid', () => {
        expect(SchemaInternetDataIp.validate({...answer, asn: {asn: 'AS15169'}}, [])).toBe(false);
    });
});