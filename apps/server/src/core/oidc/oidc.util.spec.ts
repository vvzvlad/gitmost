import {
  extractGroups,
  openStatePayload,
  roleFromGroups,
  sanitizeRedirect,
  sealStatePayload,
} from './oidc.util';
import { UserRole } from '../../common/helpers/types/permission';

describe('sanitizeRedirect', () => {
  it.each([
    ['/home', '/home'],
    ['/s/space/p/page-1?x=1#h', '/s/space/p/page-1?x=1#h'],
  ])('keeps the relative path %s', (input, expected) => {
    expect(sanitizeRedirect(input)).toBe(expected);
  });

  it.each([
    'https://evil.example.com/',
    '//evil.example.com',
    '/\\evil.example.com',
    'javascript:alert(1)',
    'home',
    '/ok\r\nSet-Cookie: x=1',
    '',
  ])('falls back to / for %j', (input) => {
    expect(sanitizeRedirect(input)).toBe('/');
  });

  it('falls back to / for non-strings and oversize values', () => {
    expect(sanitizeRedirect(undefined)).toBe('/');
    expect(sanitizeRedirect(['/a'])).toBe('/');
    expect(sanitizeRedirect('/' + 'a'.repeat(3000))).toBe('/');
  });
});

describe('state cookie sealing', () => {
  const secret = 's'.repeat(32);
  const payload = {
    state: 'st',
    nonce: 'no',
    codeVerifier: 'cv',
    redirect: '/home',
    exp: 2_000,
  };

  it('round-trips a valid payload', () => {
    const sealed = sealStatePayload(payload, secret);
    expect(openStatePayload(sealed, secret, 1_000)).toEqual(payload);
  });

  it('rejects an expired payload', () => {
    const sealed = sealStatePayload(payload, secret);
    expect(openStatePayload(sealed, secret, 2_001)).toBeNull();
  });

  it('rejects a different secret, a tampered body and garbage', () => {
    const sealed = sealStatePayload(payload, secret);
    expect(openStatePayload(sealed, 'x'.repeat(32), 1_000)).toBeNull();
    const [body, mac] = sealed.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...payload, redirect: '/admin' }),
    ).toString('base64url');
    expect(openStatePayload(`${forged}.${mac}`, secret, 1_000)).toBeNull();
    expect(openStatePayload(`${body}.`, secret, 1_000)).toBeNull();
    expect(openStatePayload('nope', secret, 1_000)).toBeNull();
    expect(openStatePayload(undefined, secret, 1_000)).toBeNull();
  });
});

describe('groups', () => {
  it('reads arrays and delimited strings, ignores other shapes', () => {
    expect(extractGroups({ g: ['a', 'b', 3] }, 'g')).toEqual(['a', 'b']);
    expect(extractGroups({ g: 'a, b c' }, 'g')).toEqual(['a', 'b', 'c']);
    expect(extractGroups({ g: 5 }, 'g')).toEqual([]);
    expect(extractGroups({}, 'g')).toEqual([]);
    expect(extractGroups({ g: ['a'] }, '')).toEqual([]);
  });

  it('maps groups to a role, admin first, null without a match', () => {
    expect(roleFromGroups(['adm', 'mem'], 'adm', 'mem')).toBe(UserRole.ADMIN);
    expect(roleFromGroups(['mem'], 'adm', 'mem')).toBe(UserRole.MEMBER);
    expect(roleFromGroups(['other'], 'adm', 'mem')).toBeNull();
    expect(roleFromGroups(['adm'], '', '')).toBeNull();
  });
});
