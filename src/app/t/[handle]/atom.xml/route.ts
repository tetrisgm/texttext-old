import { rootDomainUrl } from "@/lib/site-url";
import { blogBaseUrl, locatedPostUrl, notFound } from "@/lib/agent-surface";
import type { Blog, Post } from "@/lib/content";
import { postBodyPreview, stripMarkdown } from "@/lib/content";
import { coverMimeType, resolveCoverUrl } from "@/lib/cover";
import { getBlog, getFeedPostLocations } from "@/lib/store";
import type { PublicPostLocation } from "@/lib/store";
import { postSubtitle } from "@/lib/markdown-subtitle";

interface Props {
  params: Promise<{ handle: string }>;
}

const FALLBACK_DATE = new Date("1970-01-01T00:00:00.000Z");

export async function GET(_request: Request, { params }: Props) {
  const { handle } = await params;
  const blog = await getBlog(handle);
  if (!blog) return notFound();

  const locations = newestFirst(await getFeedPostLocations(handle));
  const posts = locations.map((location) => location.post);
  const baseUrl = blogBaseUrl(blog);
  const feedUrl = `${baseUrl}/atom.xml`;

  return new Response(renderAtom(blog, posts, locations, baseUrl, feedUrl), {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/atom+xml; charset=utf-8",
    },
  });
}

function renderAtom(
  blog: Blog,
  posts: Post[],
  locations: PublicPostLocation[],
  baseUrl: string,
  feedUrl: string,
): string {
  const subtitle = blog.tagline
    ? `  <subtitle>${escapeXml(blog.tagline)}</subtitle>`
    : "";
  const entries = posts
    .map((post, index) => {
      const location = locations[index]!;
      const url = location.publicPath ? new URL(location.publicPath, rootDomainUrl()).href : locatedPostUrl(baseUrl, location);
      const published = postDate(post).toISOString();
      const summary = postSubtitle(post) || plainTextSummary(postBodyPreview(post));
      const imageUrl = resolveCoverUrl(post, baseUrl);
      const enclosure = imageUrl
        ? `    <link rel="enclosure" type="${escapeXml(coverMimeType(imageUrl))}" href="${escapeXml(imageUrl)}" />`
        : "";

      return [
        "  <entry>",
        `    <title type="text">${escapeXml(post.title)}</title>`,
        `    <link href="${escapeXml(url)}" />`,
        enclosure,
        `    <id>${escapeXml(url)}</id>`,
        `    <published>${escapeXml(published)}</published>`,
        `    <updated>${escapeXml(published)}</updated>`,
        "    <author>",
        `      <name>${escapeXml(blog.author)}</name>`,
        "    </author>",
        `    <summary type="text">${escapeXml(summary)}</summary>`,
        "  </entry>",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <title type="text">${escapeXml(blog.name)}</title>`,
    subtitle,
    `  <link href="${escapeXml(baseUrl)}" />`,
    `  <link rel="self" type="application/atom+xml" href="${escapeXml(feedUrl)}" />`,
    `  <id>${escapeXml(baseUrl)}</id>`,
    `  <updated>${escapeXml(feedDate(posts).toISOString())}</updated>`,
    "  <author>",
    `    <name>${escapeXml(blog.author)}</name>`,
    "  </author>",
    entries,
    "</feed>",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function newestFirst(locations: PublicPostLocation[]): PublicPostLocation[] {
  return [...locations].sort((a, b) => {
    const byDate = postDate(b.post).getTime() - postDate(a.post).getTime();
    return byDate || a.post.slug.localeCompare(b.post.slug);
  });
}

function feedDate(posts: Post[]): Date {
  return posts[0] ? postDate(posts[0]) : FALLBACK_DATE;
}

function postDate(post: Post): Date {
  return parseDate(post.date) ?? FALLBACK_DATE;
}

function parseDate(value: string | undefined): Date | null {
  if (!value) return null;
  const candidate = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00.000Z`)
    : new Date(value);
  return Number.isNaN(candidate.getTime()) ? null : candidate;
}

function plainTextSummary(markdown: string): string {
  const firstBlock =
    markdown
      .replace(/```[\s\S]*?```/g, " ")
      .split(/\n{2,}/)
      .map(stripMarkdown)
      .map((value) => value.trim())
      .find(Boolean) ?? "";

  return truncate(firstBlock, 280);
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 3).trimEnd()}...`;
}

function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
