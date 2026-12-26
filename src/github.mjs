import { isKeyFile } from "./auditor.mjs";

const GH_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Fetch a public GitHub repository's tree and key release-readiness files.
 * Works in both Node 22 and Cloudflare Workers (uses standard fetch).
 */
export async function fetchGitHubRepoSnapshot(repoSlug, options = {}) {
  const cleaned = String(repoSlug || "")
    .trim()
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");

  if (!GH_REPO_RE.test(cleaned)) {
    throw new Error(`Invalid GitHub repo slug: "${repoSlug}". Expected "owner/repo".`);
  }

  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "shipcheck-auditor/0.1.0",
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const metaRes = await fetch(`https://api.github.com/repos/${cleaned}`, { headers });
  if (!metaRes.ok) {
    throw new Error(`GitHub API error (${metaRes.status}) fetching repo ${cleaned}`);
  }
  const meta = await metaRes.json();
  const branch = options.branch || meta.default_branch || "main";

  const treeRes = await fetch(
    `https://api.github.com/repos/${cleaned}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers }
  );
  if (!treeRes.ok) {
    throw new Error(`GitHub API error (${treeRes.status}) fetching tree for ${cleaned}@${branch}`);
  }
  const treeData = await treeRes.json();
  const paths = (treeData.tree || [])
    .filter((item) => item.type === "blob" && typeof item.path === "string")
    .map((item) => item.path);

  const keyPaths = paths.filter((p) => isKeyFile(p)).slice(0, 20);
  const files = {};

  await Promise.all(
    keyPaths.map(async (relPath) => {
      const rawUrl = `https://raw.githubusercontent.com/${cleaned}/${encodeURIComponent(branch)}/${relPath
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`;
      try {
        const res = await fetch(rawUrl, { headers: { "User-Agent": "shipcheck-auditor/0.1.0" } });
        if (res.ok) {
          const text = await res.text();
          if (text.length <= 128 * 1024) {
            files[relPath] = text;
          }
        }
      } catch {
        // skip individual fetch failure
      }
    })
  );

  return {
    repo: cleaned,
    branch,
    paths,
    files,
  };
}
