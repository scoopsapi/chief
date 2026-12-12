# HTTPS and browser protections

Moved here from the README's "Run it yourself" section.

HTTPS doesn't depend on a Cloudflare rule: the page and its files (`public/_headers`) and every Worker answer
(`src/worker/hsts.ts`) send `Strict-Transport-Security: max-age=2592000`, and a page that loads over plain http on a
real host moves itself to https before anything else runs (the first script in `index.html`; never on localhost,
`*.localhost`, `*.test` or a bare IP address). From an http page the agent's socket and every POST are refused as
cross-site.

The same places send the other browser protections: `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and a `Content-Security-Policy` that only
stops framing, `<base>`, plugins and forms posting elsewhere. The full policy (scripts, styles, images, connections)
is sent as `Content-Security-Policy-Report-Only` for now: it blocks nothing, and a browser's console lists anything it
would block. It allows the two inline scripts in `index.html` by hash, so after changing either one, put its new hash
in `src/worker/hsts.ts` and `public/_headers` (`npm test` fails until you do and says which).
