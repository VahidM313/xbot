import { REDDIT_PROXIES } from "../../../config.js";
import { escapeHtml, formatDateTime, truncateText } from "../../../util.js";
import { formatRedditStats } from "../../reddit/fetch.js";
import { makeMessageSpec, noticeSpec, platformIcon } from "../message.js";
import { sendMessageSpec } from "../render.js";

export function buildRedditSpec(resolved, { replyParams = null } = {}) {
  const icon = platformIcon("reddit");
  const { target } = resolved;

  if (resolved.kind === "proxy") {
    const bp = resolved.bestProxy;
    const header = [
      icon,
      bp.subreddit ? `<b>${escapeHtml(bp.subreddit)}</b>` : "<b>Reddit</b>",
      bp.author ? `· <code>${escapeHtml(bp.author)}</code>` : "",
    ]
      .filter(Boolean)
      .join(" ");

    const sections = [];
    if (bp.title) sections.push({ type: "heading", text: bp.title });
    if (bp.body) sections.push({ type: "text", text: bp.body });
    if (resolved.media?.length) sections.push({ type: "media", items: resolved.media, preferSlideshow: resolved.media.length > 4 });

    return makeMessageSpec({
      header: { html: header },
      sections,
      footer: {
        ...(bp.statsLine ? { stats: bp.statsLine } : {}),
        links: [
          { label: "Original", url: target.originalUrl },
          { label: bp.proxyHost, url: bp.proxyUrl },
        ],
      },
      options: replyParams ? { replyParams } : {},
    });
  }

  const { post, topComments = [], bestProxy, media = [] } = resolved;
  const sub = escapeHtml(post.subreddit_name_prefixed || (post.subreddit ? `r/${post.subreddit}` : "Reddit"));
  const author = post.author ? `<code>${escapeHtml(`u/${post.author}`)}</code>` : "";
  const headerHtml = [icon, `<b>${sub}</b>`, author ? `· ${author}` : ""].filter(Boolean).join(" ");

  const sections = [];
  if (post.title?.trim()) sections.push({ type: "heading", text: post.title.trim() });
  if (post.selftext?.trim()) sections.push({ type: "text", text: post.selftext.trim() });
  if (media.length) sections.push({ type: "media", items: media, preferSlideshow: media.length > 4 });

  if (topComments.length > 0) {
    topComments.forEach((c, idx) => {
      const cAuthor = escapeHtml(c.author ? `u/${c.author}` : "Unknown");
      const score = c.score != null ? ` (${c.score} Upvotes)` : "";
      sections.push({
        type: "quote",
        headerHtml: `<b>Top Comment #${idx + 1}</b> · <code>${cAuthor}</code><i>${escapeHtml(score)}</i>`,
        text: truncateText(String(c.body || "").trim(), 500),
        collapsed: true,
      });
    });
  }

  const activeProxyUrl = bestProxy?.proxyUrl || target.proxyUrl;
  const activeProxyHost = bestProxy?.proxyHost || REDDIT_PROXIES[0];

  return makeMessageSpec({
    header: { html: headerHtml },
    sections,
    footer: {
      date: formatDateTime(post),
      stats: formatRedditStats(post),
      links: [
        { label: "Original", url: target.originalUrl },
        { label: activeProxyHost, url: activeProxyUrl },
      ],
      inlineDateWithLinks: false,
    },
    options: replyParams ? { replyParams } : {},
  });
}

export async function presentReddit(env, dest, replyParams, resolved, { userMessageId = null } = {}) {
  if (!resolved) {
    if (userMessageId) {
      await sendMessageSpec(env, dest, noticeSpec("Reddit", "nothing fetched from Reddit or proxies for this link.", { replyTo: userMessageId }));
    }
    return null;
  }
  const sentId = await sendMessageSpec(env, dest, buildRedditSpec(resolved, { replyParams }));
  if (!sentId && userMessageId) {
    await sendMessageSpec(env, dest, noticeSpec("Reddit", "the post was fetched but Telegram rejected every way of sending it.", { replyTo: userMessageId }));
    return null;
  }
  return sentId;
}
