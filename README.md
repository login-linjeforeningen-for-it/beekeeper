<div align="center">

<img src="https://s3.login.no/beehive/img/logo/logo-white-small.svg" alt="Login logo" width="80" height="80" />

<h1>BeeKeeper</h1>

<p>
  <img src="https://img.shields.io/badge/TypeScript-fd8738?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Bun-fd8738?style=flat-square&logo=bun&logoColor=white" alt="Bun" />
  <img src="https://img.shields.io/badge/Fastify-fd8738?style=flat-square&logo=fastify&logoColor=white" alt="Fastify" />
  <img src="https://img.shields.io/badge/PostgreSQL-fd8738?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Docker-fd8738?style=flat-square&logo=docker&logoColor=white" alt="Docker" />
  <img src="https://img.shields.io/badge/Authentik-fd8738?style=flat-square&logo=authentik&logoColor=white" alt="Authentik" />
</p>

</div>

---

BeeKeeper collects data about our servers for the Platform pages in QueenBee. It holds the keys to SigNoz, Proxmox, the cluster, Authentik and GitHub, so QueenBee never sees them. It only reads, except that it can start a database backup.

## Endpoints

| Method | Path            | Notes                                               |
|--------|-----------------|-----------------------------------------------------|
| `GET`  | `/api/`         | Lists the registered routes                         |
| `GET`  | `/api/health`   | Liveness/readiness probe                            |
| `GET`  | `/api/version`  | Version from `package.json`                         |
| `GET`  | `/api/platform/:kind` | Data for one Platform page, see `api/src/handlers/platform.ts` |
| `POST` | `/api/platform/databases/:id/backup` | Starts a backup |

`/api/platform` needs an access token that was made for QueenBee and belongs to someone in the `TekKom` group. A source without a key answers 501, and QueenBee shows "Not connected yet".

## Getting Started

1. **Configure environment**

   Create a `.env` file in the repo root. See [Configuration](#configuration) below or grab the values from 1Password.

2. **Start**

   ```bash
   docker compose up --build
   ```

   | Service  | URL                    |
   |----------|------------------------|
   | API      | http://localhost:8002  |

## Configuration

All variables go in the root `.env` file.

| Name               | Default      | Notes                                              |
|--------------------|--------------|----------------------------------------------------|
| `BASE_URL`         |              | Base URL for your Authentik instance               |
| `QUEENBEE_CLIENT_ID` |            | Same value as `AUTHENTIK_CLIENT_ID` in QueenBee    |
| `SIGNOZ_URL`       |              | SigNoz without the login page in front             |
| `SIGNOZ_API_KEY`   |              | Key of a SigNoz service account with the role Viewer |
| `PROXMOX_URL`      |              | For example `https://10.10.0.12:8006`              |
| `PROXMOX_TOKEN`    |              | `user@realm!name=secret`, role `PVEAuditor` on `/` |
| `PROXMOX_CA`       |              | Path to the Proxmox root certificate               |
| `KUBERNETES_URL`   |              | Kubernetes API, or a local `kubectl proxy`         |
| `KUBERNETES_CA`    |              | Path to the cluster certificate, not needed locally |
| `AUTHENTIK_READ_TOKEN` |          | Authentik token that can view users, tokens, devices and events |
| `GITHUB_READ_TOKEN` |             | GitHub token that can read secret scanning alerts  |

## Project Structure

- `api/src/handlers/` - HTTP handlers (platform, system)
- `api/src/sources/` - one file per system Beekeeper reads from
- `api/src/routes.ts` - Route registration
- `api/src/constants.ts` - Configuration and environment variable loading
- `api/src/utils/auth.ts` - Lets in TekKom through QueenBee only
