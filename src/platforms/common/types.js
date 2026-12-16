export function cleanUrl(rawUrl, hostname = null) {
  const u = new URL(rawUrl);
  u.protocol = "https:";
  u.search = "";
  u.hash = "";
  if (hostname) u.hostname = hostname;
  return u.toString();
}
