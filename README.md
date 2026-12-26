# shipcheck

Open-internet release-readiness auditor & launch-kit generator for Node.js and Python repositories.

`shipcheck` scores any local or public GitHub repository (0–100, Grade A–F) across 5 production-shipping pillars:
1. **Packaging & CLI Installability** (25 pts): `package.json` (`bin`, `exports`, `files`, `engines`, `license`, `repository`) or PEP 621/517 `pyproject.toml`.
2. **CI/CD & OIDC Trusted Publishing** (25 pts): GitHub Actions test workflows + tokenless OIDC (`id-token: write`) npm provenance or PyPI trusted publishing.
3. **Container & Edge Deploy Readiness** (20 pts): Hardened `Dockerfile` (non-root `USER`, `HEALTHCHECK`, `.dockerignore`) or Cloudflare Worker / Fly.io / Render config.
4. **Docs & Licensing** (15 pts): `README.md` with Install & Usage sections + `LICENSE`.
5. **Tests & Security Hygiene** (15 pts): Automated test suite present, zero committed `.env` or hardcoded secrets.

## Install

```bash
npm install -g @themoonlightlabs/shipcheck
# or run directly with Node 22+
node ./bin/shipcheck.mjs --help
```

## Usage

```bash
# Audit a local project
shipcheck audit . --min-score 80

# Audit any public GitHub repository
shipcheck audit-gh TheMoonlightLabs/shipcheck --json

# Generate OIDC CI/CD, hardened Dockerfile, .dockerignore, and LAUNCH_CHECKLIST.md
shipcheck init --ecosystem node --name my-cli --out .
```

## Live Web UI & Cloudflare Worker API

- **Web UI (GitHub Pages):** https://themoonlightlabs.github.io/shipcheck/
- **API Endpoints:**
  - `GET /health`
  - `GET /audit?repo=owner/name`
  - `POST /audit` (JSON `{ repo, paths, files }`)
  - `GET /kit?ecosystem=node&name=my-tool`

## License

MIT
