import type { NextConfig } from "next";

// Erlaubte iFrame-Origins: Website und Q.wiki immer, weitere aus Umgebungsvariable
const iframeDefaultOrigins = [
  "https://cbs-mannheim.de",
  "https://cbs-mannheim.ariadne.cloud", // Q.wiki (früher cbs-mannheim.qwikinow.de)
];
const iframeAllowedOrigins = [
  ...new Set([
    ...iframeDefaultOrigins,
    ...(process.env.IFRAME_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean),
  ]),
];
const frameAncestors = `'self' ${iframeAllowedOrigins.join(" ")}`;

const nextConfig: NextConfig = {
  // pdfjs-dist nicht bündeln — Next.js lädt es direkt aus node_modules,
  // damit pdf.worker.mjs unter dem erwarteten Pfad gefunden wird.
  serverExternalPackages: ["pdfjs-dist"],
  // pdf.worker.mjs wird erst zur Laufzeit per dynamic import geladen,
  // daher wird er vom Default-Tracing nicht erkannt. Wir kopieren ihn
  // explizit in die Serverless-Functions, die PDF-Parsing nutzen.
  outputFileTracingIncludes: {
    "/api/admin/import": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
    "/api/admin/import/confirm": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
  },
  async headers() {
    const defaultSecurityHeaders = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "origin-when-cross-origin" },
      {
        key: "Strict-Transport-Security",
        value: "max-age=63072000; includeSubDomains; preload",
      },
    ];

    return [
      // Öffentliche iFrame-taugliche Seiten (Antrag + Abstimmung)
      {
        source: "/antrag/:path*",
        headers: [
          ...defaultSecurityHeaders,
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: blob:",
              "font-src 'self' data:",
              "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
              `frame-ancestors ${frameAncestors}`,
              "base-uri 'self'",
              "form-action 'self'",
            ].join("; "),
          },
        ],
      },
      // Alle anderen Seiten: iFrame-Einbettung blockiert
      {
        source: "/((?!antrag/).*)",
        headers: [
          ...defaultSecurityHeaders,
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
              "style-src 'self' 'unsafe-inline'",
              "img-src 'self' data: blob:",
              "font-src 'self' data:",
              "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
              "frame-ancestors 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].join("; "),
          },
        ],
      },
    ];
  },
};

export default nextConfig;
