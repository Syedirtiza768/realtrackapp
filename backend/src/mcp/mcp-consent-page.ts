/**
 * Server-rendered sign-in and consent page for /api/mcp/oauth/authorize.
 * Self-contained HTML (no scripts, inline styles only) so it works without
 * the SPA and can be served with a strict Content-Security-Policy.
 */

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Sent with every page this module renders. */
export const CONSENT_PAGE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  // No form-action: browsers apply it to the redirect after the POST, and that
  // redirect goes to the connector's own host.
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
};

const STYLE = `
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
    background:#0f172a;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a}
  main{width:100%;max-width:420px;margin:24px;background:#fff;border-radius:14px;padding:28px;
    box-shadow:0 20px 50px rgba(0,0,0,.35)}
  h1{font-size:20px;margin:0 0 4px}
  .brand{font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#2563eb;margin-bottom:14px}
  p{margin:8px 0;color:#334155}
  .client{background:#f1f5f9;border-radius:10px;padding:12px 14px;margin:14px 0;font-size:14px}
  .client b{color:#0f172a}
  ul{margin:6px 0 0;padding-left:18px;color:#334155;font-size:14px}
  label{display:block;font-size:13px;font-weight:600;margin:14px 0 4px}
  input[type=email],input[type=password]{width:100%;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;font-size:15px}
  .error{background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;border-radius:8px;padding:10px 12px;margin:12px 0;font-size:14px}
  .actions{display:flex;flex-direction:row-reverse;gap:10px;margin-top:20px}
  button{flex:1;padding:11px;border-radius:8px;border:0;font-size:15px;font-weight:600;cursor:pointer}
  .approve{background:#2563eb;color:#fff}
  .deny{background:#e2e8f0;color:#0f172a}
  .fine{font-size:12px;color:#64748b;margin-top:16px}
  label.check{display:flex;gap:8px;align-items:flex-start;font-weight:400;line-height:1.4}
  label.check input{margin-top:3px}
`;

const shell = (title: string, body: string): string =>
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<meta name="robots" content="noindex">` +
  `<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>` +
  `<body><main><div class="brand">Omni Core</div>${body}</main></body></html>`;

export interface ConsentPageInput {
  actionUrl: string;
  clientName: string;
  redirectHost: string;
  /** Authorization request parameters to post back unchanged. */
  hidden: Record<string, string | null | undefined>;
  email?: string;
  error?: string;
  /** Keeps the "allow changes" box ticked when the page is shown again. */
  allowChanges?: boolean;
}

export function renderConsentPage(input: ConsentPageInput): string {
  const hidden = Object.entries(input.hidden)
    .filter(([, v]) => v != null && v !== '')
    .map(
      ([k, v]) =>
        `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(String(v))}">`,
    )
    .join('');
  const error = input.error
    ? `<div class="error" role="alert">${escapeHtml(input.error)}</div>`
    : '';
  return shell(
    'Connect to Omni Core',
    `<h1>Connect ${escapeHtml(input.clientName)}</h1>
     <p>Sign in with your Omni Core account to let this AI assistant use Omni Core on your behalf.</p>
     <div class="client">
       <div><b>${escapeHtml(input.clientName)}</b></div>
       <div>Returns to <b>${escapeHtml(input.redirectHost)}</b></div>
       <ul>
         <li>Read the catalog, eBay listings, orders (including buyer details) and stock you can already see</li>
         <li>Uses your current Omni Core permissions and store access</li>
         <li>Cannot change, publish or delete anything unless you tick the box below</li>
       </ul>
     </div>
     ${error}
     <form method="post" action="${escapeHtml(input.actionUrl)}" autocomplete="on">
       ${hidden}
       <label for="email">Email</label>
       <input id="email" name="email" type="email" required autocomplete="username" value="${escapeHtml(input.email ?? '')}">
       <label for="password">Password</label>
       <input id="password" name="password" type="password" required autocomplete="current-password">
       <label class="check"><input type="checkbox" name="allow_changes" value="1"${input.allowChanges ? ' checked' : ''}>
         Also allow changes: edit catalogue products, apply PIM suggestions and publish to eBay, within your own permissions. The assistant must show you a preview and get your confirmation before each change.</label>
       <div class="actions">
         <!-- Approve comes first so Enter in the password field approves; row-reverse keeps Cancel on the left. -->
         <button class="approve" type="submit" name="decision" value="approve">Sign in and allow</button>
         <button class="deny" type="submit" name="decision" value="deny" formnovalidate>Cancel</button>
       </div>
     </form>
     <p class="fine">Only continue if you started this from Claude, ChatGPT or another assistant you trust. You can disconnect it at any time from that assistant's settings.</p>`,
  );
}

export function renderErrorPage(message: string): string {
  return shell(
    'Cannot connect',
    `<h1>Cannot connect</h1><div class="error" role="alert">${escapeHtml(message)}</div>
     <p>Go back to your AI assistant and try adding the Omni Core connector again.</p>`,
  );
}
