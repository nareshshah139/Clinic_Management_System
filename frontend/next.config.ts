import type { NextConfig } from "next";
import path from "path";

const ANALYTICS_DEFAULT_ORIGIN = "https://api.openpanel.dev";
const GOOGLE_FONT_STYLES = "https://fonts.googleapis.com";
const GOOGLE_FONT_FILES = "https://fonts.gstatic.com";

function analyticsOrigin(env: NodeJS.ProcessEnv): string[] {
  if (!env.NEXT_PUBLIC_OPENPANEL_CLIENT_ID?.trim()) return [];
  try {
    return [new URL(env.NEXT_PUBLIC_OPENPANEL_API_URL?.trim() || ANALYTICS_DEFAULT_ORIGIN).origin];
  } catch {
    return [];
  }
}

/**
 * @cc [owner:nareshshah139,label:security] frontend-content-security-policy
 * Every page MUST be served with a Content-Security-Policy that forbids framing (frame-ancestors
 * 'none'), plugins (object-src 'none') and foreign base or form targets, and that allows scripts
 * only from the app itself, with unsafe-inline because Next.js inlines its bootstrap data. It MUST
 * NOT allow unsafe-eval outside development, where it and hot-reload websockets are also allowed.
 * Browser connections MUST otherwise be limited to the app, blob URLs that Paged.js reads its
 * print styles from, Google Fonts, and the analytics host when analytics is configured.
 */
export function contentSecurityPolicy(env: NodeJS.ProcessEnv = process.env): string {
  const development = env.NODE_ENV === "development";
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(development ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'", GOOGLE_FONT_STYLES],
    "img-src": ["'self'", "data:", "blob:"],
    "media-src": ["'self'", "blob:"],
    "font-src": ["'self'", "data:", GOOGLE_FONT_FILES],
    "connect-src": [
      "'self'",
      "blob:",
      GOOGLE_FONT_STYLES,
      GOOGLE_FONT_FILES,
      ...analyticsOrigin(env),
      ...(development ? ["ws:", "wss:"] : []),
    ],
    "frame-src": ["'self'", "blob:"],
    "worker-src": ["'self'", "blob:"],
    "frame-ancestors": ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
  };
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ");
}

/**
 * @cc [owner:nareshshah139,label:security] frontend-browser-hardening-headers
 * Every response MUST also carry X-Frame-Options DENY, X-Content-Type-Options nosniff,
 * Strict-Transport-Security for two years with subdomains, and a Permissions-Policy that keeps the
 * microphone and camera for the app itself, because consultation dictation records audio and
 * clinical photos use the camera, while denying geolocation and the other sensors and devices.
 */
export function securityHeaders(env: NodeJS.ProcessEnv = process.env): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(env) },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    {
      key: "Permissions-Policy",
      value: [
        "camera=(self)",
        "microphone=(self)",
        "geolocation=()",
        "payment=()",
        "usb=()",
        "serial=()",
        "hid=()",
        "display-capture=()",
        "midi=()",
        "accelerometer=()",
        "gyroscope=()",
        "magnetometer=()",
      ].join(", "),
    },
  ];
}

const nextConfig: NextConfig = {
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  transpilePackages: ["@cms/shared-types"],
  eslint: {
    // Warning: This allows production builds to successfully complete even if
    // your project has ESLint errors.
    ignoreDuringBuilds: true,
  },
  typescript: {
    // Type-check production source during builds; test files are checked by their test suites.
    tsconfigPath: "tsconfig.build.json",
    ignoreBuildErrors: false,
  },
  experimental: {
    // Invoice OCR performs two bounded reads plus persistence before responding.
    proxyTimeout: 300000,
    optimizeCss: false,
    externalDir: true,
  },
  webpack: (config, { isServer }) => {
    // Fix for pagedjs and es5-ext module resolution issues
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        path: false,
      };
    }

    // Add module resolution paths to look in parent node_modules
    config.resolve.modules = [
      ...(config.resolve.modules || []),
      "node_modules",
      path.resolve(__dirname, "../node_modules"),
    ];

    // Add explicit alias for es5-ext problematic paths
    config.resolve.alias = {
      ...config.resolve.alias,
      "es5-ext": path.resolve(__dirname, "../node_modules/es5-ext"),
    };

    return config;
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          ...securityHeaders(),
        ],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: process.env.NEXT_PUBLIC_API_PROXY
          ? process.env.NEXT_PUBLIC_API_PROXY.replace(/\/+$/, "") + "/:path*"
          : "http://localhost:4000/:path*",
      },
    ];
  },
};

export default nextConfig;
