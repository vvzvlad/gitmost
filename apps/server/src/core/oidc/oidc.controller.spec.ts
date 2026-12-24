import { OidcController } from './oidc.controller';
import { OidcLoginError } from './oidc.constants';

function build() {
  const oidcService = {
    startLogin: jest.fn(),
    completeLogin: jest.fn(),
  };
  const env = {
    isHttps: jest.fn(() => true),
    getAppUrl: jest.fn(() => 'https://wiki.example.com'),
    getCookieExpiresIn: jest.fn(() => new Date(0)),
  };
  const res: any = {
    setCookie: jest.fn(),
    clearCookie: jest.fn(),
    redirect: jest.fn(),
  };
  const controller = new OidcController(oidcService as any, env as any);
  return { controller, oidcService, res };
}

describe('OidcController', () => {
  it('login sets a short-lived httpOnly state cookie and redirects to the IdP', async () => {
    const { controller, oidcService, res } = build();
    oidcService.startLogin.mockResolvedValue({
      url: 'https://idp.example.com/auth',
      stateCookie: 'sealed',
    });
    await controller.login({ id: 'w' } as any, '/home', res);
    expect(oidcService.startLogin).toHaveBeenCalledWith({ id: 'w' }, '/home');
    const [name, value, opts] = res.setCookie.mock.calls[0];
    expect(name).toBe('oidc_state');
    expect(name).not.toContain(':');
    expect(value).toBe('sealed');
    expect(opts).toMatchObject({ httpOnly: true, sameSite: 'lax', secure: true, maxAge: 600 });
    expect(res.redirect).toHaveBeenCalledWith('https://idp.example.com/auth', 302);
  });

  it('callback issues the session cookie and redirects to the stored path', async () => {
    const { controller, oidcService, res } = build();
    oidcService.completeLogin.mockResolvedValue({ authToken: 'jwt', redirect: '/home' });
    await controller.callback(
      { id: 'w' } as any,
      { url: '/api/sso/oidc/callback?code=c&state=s', cookies: { oidc_state: 'sealed' } } as any,
      res,
    );
    expect(res.clearCookie).toHaveBeenCalledWith('oidc_state', { path: '/api/sso/oidc' });
    const url: URL = oidcService.completeLogin.mock.calls[0][1];
    expect(url.origin).toBe('https://wiki.example.com');
    expect(url.searchParams.get('code')).toBe('c');
    expect(oidcService.completeLogin.mock.calls[0][2]).toBe('sealed');
    expect(res.setCookie).toHaveBeenCalledWith(
      'authToken',
      'jwt',
      expect.objectContaining({ httpOnly: true, sameSite: 'lax', path: '/' }),
    );
    expect(res.redirect).toHaveBeenCalledWith('/home', 302);
  });

  it('callback failure sends the browser to the login page with the error code, no session', async () => {
    const { controller, oidcService, res } = build();
    oidcService.completeLogin.mockRejectedValue(new OidcLoginError('invalid_state', 'bad'));
    await controller.callback({ id: 'w' } as any, { url: '/api/sso/oidc/callback' } as any, res);
    expect(res.redirect).toHaveBeenCalledWith('/login?sso_error=invalid_state', 302);
    expect(res.setCookie).not.toHaveBeenCalled();
  });

  it('an unexpected error becomes login_failed', async () => {
    const { controller, oidcService, res } = build();
    oidcService.startLogin.mockRejectedValue(new Error('boom'));
    await controller.login({ id: 'w' } as any, undefined, res);
    expect(res.redirect).toHaveBeenCalledWith('/login?sso_error=login_failed', 302);
  });
});
