# Security Policy

## Supported Versions

Security fixes are applied to the latest release on `main`. Please upgrade to the current `:stable` image (or latest tagged release) before reporting an issue.

| Version | Supported |
| --- | --- |
| `0.4.x` / latest `main` | Yes |
| `< 0.4.0` | No |

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

Use **GitHub Private Vulnerability Reporting** under this repository's **Security → Advisories → Report a vulnerability** tab.

Please include:
- A clear description of the vulnerability and its impact
- Reproduction steps or a minimal proof of concept
- Affected version / commit SHA and deployment setup (Docker Compose, Nginx, TrueNAS, or Tailscale/Caddy)

We aim to acknowledge reports within 7 days and coordinate a fix before public disclosure.

## Security Architecture & Trust Boundaries

MONET is designed as a **self-hosted, single-household** application:

- **HTTPS required for real data:** Refresh tokens are stored in `HttpOnly`, `SameSite=Strict`, `Secure` cookies. Plain HTTP (`COOKIE_SECURE=false` + `ALLOW_INSECURE_HTTP=true`) is intended strictly for local development and test data.
- **`ADMIN` is a trusted host-operator role:** Administrators can configure external HTTPS AI endpoints (`LOCAL` OpenAI-compatible servers on your LAN/tailnet), manage users and account access, trigger backups and restores, and view audit logs. Outgoing requests enforce HTTPS, timeouts, bounded response streaming, and `redirect: 'error'`, but `ADMIN`-configured `LOCAL` AI URLs intentionally allow private-network HTTPS hosts.
- **Database least privilege:** The runtime API connects using the restricted `app` PostgreSQL role (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, `NOBYPASSRLS`) with append-only permissions on `audit_logs`. Schema migrations run in a separate one-shot job under `migrator`.
- **Encrypted backups & credentials:** Database backups use AES-256-GCM with an `scrypt`-derived key, authenticated header (AAD), and verified SHA-256 checksum. UI-saved AI API keys are encrypted at rest with AES-256-GCM using an HKDF key derived from `JWT_SECRET` and scoped to the provider and endpoint.
- **Zero receipt photo storage:** Uploaded receipt photos and bank CSV statements are processed in memory and discarded — never stored on disk.
- **No secrets in git:** Never commit `.env`, backup passphrases, receipt samples, or personal financial data.
