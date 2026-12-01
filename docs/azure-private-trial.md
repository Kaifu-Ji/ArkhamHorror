# Private Azure LCG trial

Use an isolated Australia East Linux VM and a fresh Compose project/database.
Start with 2 vCPU/4 GiB (`Standard_B2als_v2` or `Standard_B2s`), a 32 GiB
Standard SSD and a Standard static IPv4. In the NSG, permit HTTPS (443), HTTP
(80, certificate issuance and HTTPS redirect), and SSH only from an admin
source. Do not copy production data or attach this stack to existing Container
Apps, registry, DNS, or database resources. Run a single game server: Redis
isn't required and WebSocket broadcasts stay in that process.

Start the VM from Azure Portal only when playing. When done, use **Stop** in
the Portal and confirm the status is **Stopped (deallocated)**; shutting down
from Linux alone can leave compute allocated. Configure the VM's built-in
auto-shutdown for **03:00 Australia/Sydney** (`AUS Eastern Standard Time`) as a
daily fallback. The OS disk and static IP still incur charges while the VM is
deallocated. There is no public wake page.

## Check the hostname before provisioning

Try saving `https://<dns-label>.australiaeast.cloudapp.azure.com/api/auth/google/callback`
as the **Authorized redirect URI** of a Google OAuth **Web application** client
in a dedicated External/Testing project. The Console can check whether it will
save the URI without a live Azure endpoint. Use the exact final URI, without a
trailing slash; no JavaScript origin is needed. The app requests `openid email`.
These basic scopes are exempt from the Testing user-list and seven-day consent
limits; the server's own allowlist is still required. Google doesn't require
brand verification at this stage, but the Console may reject a hostname under
an unowned Authorized Domain. You cannot verify ownership of `azure.com` or
`azurecontainerapps.io`. See [Google client rules][google-client],
[Google branding][google-branding], and [Google test users][google-testing].

The Azure VM DNS label only provides DNS; Caddy requests and renews the browser
certificate. Check the [ACME shared-domain limits][acme-limits] on an Azure VM
hostname. If the Console rejects the hostname or Caddy cannot get a trusted
certificate, use a subdomain you control pointing to the VM's public IP and
update the exact callback. Container Apps' default hostname has
[managed TLS][ca-ingress]; moving to Container Apps still needs separate
authorization, database/network setup, and the same app-level Google login.

## Install the isolated stack

1. Build on a capable workstation or CI (`docker build --platform linux/amd64 -t arkham-trial:<commit> .`).
   Do not build Haskell on a burstable VM. Transfer the image with `docker save`
   and `docker load` over an approved channel; no shared registry is required.
   Copy the matching Compose, deployment and migration files to the VM.
2. Privately configure `ARKHAM_TRIAL_IMAGE`, `ARKHAM_TRIAL_HOST` (hostname only),
   `ARKHAM_TRIAL_ENV_FILE` and `ARKHAM_TRIAL_DB_PASSWORD_FILE` on the VM. Put the
   files outside the checkout in a directory restricted to the operator.
   The env file contains `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`,
   `GOOGLE_SESSION_SECRET` (generate with `openssl rand -hex 32`), and
   `GOOGLE_ALLOWED_EMAILS` (comma-separated exact addresses, no wildcards).
   Only verified Gmail or Google Workspace mailboxes may be invited; Google
   does not vouch for ongoing ownership of other external email addresses.
   Give the database a different random hex password; its mounted file must be
   readable by the non-root Postgres and web processes inside their containers.
   Keep the host parent directory private and restrict Docker access; Docker
   administrators can inspect container environment variables and mounts.
3. Use Docker Compose 2.24.4+ and a project name distinct from any other stack:

   ```sh
   docker compose -p arkham-trial -f docker-compose.yml -f docker-compose.azure-trial.yml config --quiet
   docker compose -p arkham-trial -f docker-compose.yml -f docker-compose.azure-trial.yml up -d --no-build
   ```

   Do not print the rendered config: it expands the runtime variables. Only
   the proxy publishes ports. It waits for the app to report private mode and
   proxies same-origin WebSocket upgrades. Use a fresh PostgreSQL 16 volume;
   never attach a PG 14 volume from another stack. Persist the DB, trial uploads
   and Caddy's certificate data. Before relying on the trial for durable play,
   schedule encrypted off-VM PostgreSQL and upload backups and test a restore.

## Acceptance checks before inviting players

- On a phone browser, an approved Google account reaches the home page and can
  resume a game after a page reload and receive live game updates. Check that
  Arkham logout clears the browser session. An unlisted Google account must be
  denied; no Arkham password, signup, reset, API-key or Third Edition route is
  available in this deployment.
- In a clean browser session, a direct request to `/api/v1/whoami` or a game
  URL must not return game data. Check the direct WebSocket handshake separately.
  `/api/auth/google/callback` without a matching login flow must return to the
  sign-in failure screen without any session cookie. Test a normal (non-trial)
  deployment separately to confirm the existing login paths are unchanged.
- The first approved sign-in creates a non-admin Arkham account tied to the
  Google `sub`; it does not merge an existing account with the same email.
  Removing an address from `GOOGLE_ALLOWED_EMAILS` and restarting the app
  invalidates its cookies on subsequent requests and closes the old sockets.
  The ordinary session lifetime is 12 hours; an already-open WebSocket checks
  the session again when it reconnects.

[google-client]: https://support.google.com/cloud/answer/15549257
[google-branding]: https://support.google.com/cloud/answer/15549049
[google-testing]: https://support.google.com/cloud/answer/15549945
[acme-limits]: https://letsencrypt.org/docs/rate-limits/
[ca-ingress]: https://learn.microsoft.com/en-us/azure/container-apps/ingress-overview
