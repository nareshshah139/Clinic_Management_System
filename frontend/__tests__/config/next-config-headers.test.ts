import nextConfig, { contentSecurityPolicy, securityHeaders } from '../../next.config';

const production = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;
const development = { NODE_ENV: 'development' } as NodeJS.ProcessEnv;

const directive = (policy: string, name: string) =>
  policy
    .split('; ')
    .find((part) => part === name || part.startsWith(`${name} `))
    ?.split(' ')
    .slice(1);

const servedHeaders = async () => {
  const rules = await nextConfig.headers!();
  const everyPage = rules.find((rule) => rule.source === '/:path*')!;
  return Object.fromEntries(everyPage.headers.map(({ key, value }) => [key, value]));
};

describe('the headers Next serves with every page', () => {
  it('keeps the referrer policy and adds the hardening headers', async () => {
    const headers = await servedHeaders();

    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains');
    expect(headers['Content-Security-Policy']).toEqual(expect.any(String));
    expect(headers['Permissions-Policy']).toEqual(expect.any(String));
  });

  it('serves no unsafe-eval through headers() in production and allows it in development', async () => {
    jest.replaceProperty(process.env, 'NODE_ENV', 'production');
    const prod = (await servedHeaders())['Content-Security-Policy'];
    jest.replaceProperty(process.env, 'NODE_ENV', 'development');
    const dev = (await servedHeaders())['Content-Security-Policy'];
    jest.restoreAllMocks();

    expect(prod).not.toContain('unsafe-eval');
    expect(dev).toContain("'unsafe-eval'");
  });

  it('matches every path, so API responses proxied through Next carry them too', async () => {
    const rules = await nextConfig.headers!();

    expect(rules.map((rule) => rule.source)).toEqual(['/:path*']);
  });

  it('gives each header once', () => {
    const keys = securityHeaders(production).map((header) => header.key);

    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('the Content-Security-Policy', () => {
  const policy = contentSecurityPolicy(production);

  it('forbids framing, plugins and foreign base or form targets', () => {
    expect(directive(policy, 'frame-ancestors')).toEqual(["'none'"]);
    expect(directive(policy, 'object-src')).toEqual(["'none'"]);
    expect(directive(policy, 'base-uri')).toEqual(["'self'"]);
    expect(directive(policy, 'form-action')).toEqual(["'self'"]);
    expect(directive(policy, 'default-src')).toEqual(["'self'"]);
  });

  it('allows scripts from the app and inline bootstrap data, but no eval in production', () => {
    expect(directive(policy, 'script-src')).toEqual(["'self'", "'unsafe-inline'"]);
    expect(policy).not.toContain('unsafe-eval');
  });

  it('allows eval only in development, with websockets for hot reload', () => {
    const dev = contentSecurityPolicy(development);

    expect(directive(dev, 'script-src')).toContain("'unsafe-eval'");
    expect(directive(dev, 'connect-src')).toEqual(expect.arrayContaining(['ws:', 'wss:']));
    expect(directive(policy, 'connect-src')).not.toContain('ws:');
    expect(contentSecurityPolicy({ NODE_ENV: 'test' } as NodeJS.ProcessEnv)).not.toContain('unsafe-eval');
    expect(contentSecurityPolicy({} as NodeJS.ProcessEnv)).not.toContain('unsafe-eval');
  });

  it('lets the pages load what they use: own and inline images, recorded audio, fonts, print previews and PDFs', () => {
    expect(directive(policy, 'img-src')).toEqual(["'self'", 'data:', 'blob:']);
    expect(directive(policy, 'media-src')).toEqual(["'self'", 'blob:']);
    expect(directive(policy, 'font-src')).toEqual(["'self'", 'data:', 'https://fonts.gstatic.com']);
    expect(directive(policy, 'style-src')).toEqual(["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com']);
    expect(directive(policy, 'frame-src')).toEqual(["'self'", 'blob:']);
    expect(directive(policy, 'worker-src')).toEqual(["'self'", 'blob:']);
  });

  it('limits browser connections to the app, Paged.js blob styles and Google Fonts when analytics is off', () => {
    expect(directive(policy, 'connect-src')).toEqual([
      "'self'",
      'blob:',
      'https://fonts.googleapis.com',
      'https://fonts.gstatic.com',
    ]);
  });

  it('adds the analytics host only when analytics is configured', () => {
    const configured = contentSecurityPolicy({
      ...production,
      NEXT_PUBLIC_OPENPANEL_CLIENT_ID: 'client-1',
    } as NodeJS.ProcessEnv);
    const selfHosted = contentSecurityPolicy({
      ...production,
      NEXT_PUBLIC_OPENPANEL_CLIENT_ID: 'client-1',
      NEXT_PUBLIC_OPENPANEL_API_URL: 'https://analytics.clinic.example/base/',
    } as NodeJS.ProcessEnv);
    const unusable = contentSecurityPolicy({
      ...production,
      NEXT_PUBLIC_OPENPANEL_CLIENT_ID: 'client-1',
      NEXT_PUBLIC_OPENPANEL_API_URL: 'not a url',
    } as NodeJS.ProcessEnv);

    expect(directive(configured, 'connect-src')).toContain('https://api.openpanel.dev');
    expect(directive(selfHosted, 'connect-src')).toContain('https://analytics.clinic.example');
    expect(directive(selfHosted, 'connect-src')).not.toContain('https://api.openpanel.dev');
    expect(directive(unusable, 'connect-src')).toEqual(directive(policy, 'connect-src'));
    expect(directive(policy, 'connect-src')).not.toContain('https://api.openpanel.dev');
  });

  it('never allows a wildcard or every https host as a source', () => {
    for (const source of policy.split(/[ ;]+/)) {
      expect(['*', 'https:', 'http:']).not.toContain(source);
    }
  });
});

describe('the Permissions-Policy', () => {
  const policy = securityHeaders(production).find((header) => header.key === 'Permissions-Policy')!.value;
  const grants = Object.fromEntries(policy.split(', ').map((part) => part.split('=') as [string, string]));

  it('keeps the microphone and camera for the app itself', () => {
    expect(grants.microphone).toBe('(self)');
    expect(grants.camera).toBe('(self)');
  });

  it('denies geolocation and the other sensors and devices', () => {
    for (const feature of ['geolocation', 'payment', 'usb', 'serial', 'hid', 'display-capture', 'midi', 'accelerometer', 'gyroscope', 'magnetometer']) {
      expect([feature, grants[feature]]).toEqual([feature, '()']);
    }
  });
});
