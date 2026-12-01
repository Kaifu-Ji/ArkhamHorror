# Switch sign-in modes for a local LCG install

The regular Docker setup defaults to the existing password login. Use the
local Compose overlay if you want to switch: it binds the LCG website to
loopback (`localhost:3000`) and does not publish Third Edition or PostgreSQL
to the network. The overlay needs Docker Compose 2.24.4 or newer.

1. In a clone of the project, create `config/postgres_password.txt` with a
   random hex database password (`openssl rand -hex 32`), if you do not have
   one already. Copy `.env.login.example` to `.env.login.local`. Keep both
   files private; Git ignores them and the Docker build excludes them.
2. Leave `GOOGLE_PRIVATE_TRIAL=false` for password login. To switch to
   `true`, use a Google OAuth **Web application** client with the authorized
   redirect URI `http://localhost:3000/api/auth/google/callback`. Use exactly
   `http://localhost:3000` for the origin and to open the game. Fill in the
   client ID and secret, a separate random session secret (`openssl rand -hex 32`),
   and `GOOGLE_ALLOWED_EMAILS`, a comma-separated list of exact Gmail or
   Google Workspace addresses.
3. Build once from a checkout containing this feature:

   ```sh
   docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build web
   ```

4. To change modes, edit `GOOGLE_PRIVATE_TRIAL` in `.env.login.local`, recreate
   only `web`, and reload the game tab. The same image and database are reused:

   ```sh
   docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --no-deps --no-build --force-recreate web
   ```

Google-only mode blocks passwords, signup, password resets and unauthenticated
game requests. Each invited identity gets its own Google-bound game account.
An address already registered as a password account is not silently linked:
use a different invited address or a separate database. Switching back does
not convert Google accounts to password accounts or delete their games. To
return to those accounts, switch back to Google-only and sign in with Google.

This loopback setup is for a browser on the same machine. An iPad on the LAN
cannot use the computer's `localhost`. Google sign-in from another device
requires a browser-trusted HTTPS hostname and that exact callback registered
with Google; the loopback overlay deliberately does not enable LAN access.
