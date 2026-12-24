const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Warpgogol Language Tools</title>
    <meta name="description" content="Backend-neutral proofreading and language-quality infrastructure by Warpgogol.">
    <style>
      :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
      body { margin: 0; line-height: 1.55; }
      main { max-width: 760px; margin: 0 auto; padding: 4rem 1.25rem; }
      h1 { font-size: clamp(2rem, 7vw, 4rem); line-height: 1.02; margin: 0 0 1rem; }
      h2 { margin-top: 2.5rem; font-size: 1rem; text-transform: uppercase; letter-spacing: .08em; }
      p, li { color: CanvasText; opacity: .82; }
      code { font-size: .95em; }
      .badge { display: inline-block; border: 1px solid currentColor; border-radius: 999px; padding: .2rem .65rem; font-size: .8rem; margin-bottom: 1.5rem; opacity: .75; }
    </style>
  </head>
  <body>
    <main>
      <div class="badge">Warpgogol infrastructure</div>
      <h1>Language Tools</h1>
      <p>
        Backend-neutral proofreading and language-quality evaluation for machine consumers.
        The service exposes a small typed API, explicit language-capability truth,
        tenant-isolated analysis semantics, and privacy-preserving evidence.
      </p>
      <h2>API</h2>
      <p>
        <code>/v1</code> is protected by Cloudflare Access service authentication.
        Consumers integrate through the typed TypeScript client
        <code>@warpgogol/language-tools</code>.
      </p>
      <ul>
        <li><code>GET /v1/health</code></li>
        <li><code>GET /v1/capabilities</code></li>
        <li><code>POST /v1/check</code></li>
      </ul>
      <h2>Principles</h2>
      <p>
        No raw upstream LanguageTool passthrough, no dashboard, no durable plaintext input,
        no silent unsupported-language success. Public implementation and operational evidence
        are developed in the open product repository.
      </p>
    </main>
  </body>
</html>
`;

export function landingResponse(): Response {
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
