// Creates a Telegraph account for the X Article "Instant View" pages and prints its token.
// Usage: bun run telegraph:new   -> copy access_token into .dev.vars as TELEGRAPH_TOKEN
//
// Optional: if TELEGRAPH_TOKEN is left empty, the worker creates an account by itself on
// first use and keeps the token in KV.
const params = new URLSearchParams({ short_name: "XArticleBot", author_name: "X Article" });
const res = await fetch(`https://api.telegra.ph/createAccount?${params}`);
const data = await res.json().catch(() => null);

if (!data?.ok) {
  console.error(`Telegraph refused: ${data?.error || `HTTP ${res.status}`}`);
  process.exit(1);
}

console.log(`access_token: ${data.result.access_token}`);
if (data.result.auth_url) {
  // One-time link that logs a browser into this account, to see or edit the created pages.
  console.log(`auth_url:     ${data.result.auth_url}`);
}
