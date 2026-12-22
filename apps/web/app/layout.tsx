import type { Metadata } from "next";
import "./globals.css";

/**
 * Icons are resolved by Next's file convention — app/icon.svg and
 * app/apple-icon.svg are picked up automatically and emitted with the right
 * <link> tags, so there is nothing to declare here for them.
 *
 * POSITIONING: user-facing copy deliberately does not lead with "Amazon
 * Bedrock". The upstream provider is an implementation detail, and naming it
 * implies the reader needs AWS knowledge — which is precisely the friction this
 * product removes. The provider is still disclosed accurately in the footer and
 * throughout the README; it is simply not the headline.
 *
 * "Bedrock" is retained in `keywords` because it has real search value and
 * keywords are invisible to readers.
 *
 * NOTE ON THE SOCIAL CARD: public/brand/og.svg is referenced below, but several
 * scrapers (notably Twitter/X and some Slack configurations) will not render
 * SVG og:image. Rasterise it to a 1200x630 PNG before launch:
 *
 *   chromium --headless --screenshot=og.png --window-size=1200,630 og.svg
 *
 * then point `openGraph.images` at /brand/og.png.
 */

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

const TITLE = "Serve — Every major AI model, one API key";
const DESCRIPTION =
  "Claude, Llama, Mistral and Command behind a single OpenAI-compatible endpoint. " +
  "No cloud account, no IAM, no quota requests. Prepaid credit in USD.";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: TITLE,
    template: "%s · Serve",
  },
  description: DESCRIPTION,
  applicationName: "Serve",
  keywords: [
    "AI API",
    "LLM API",
    "OpenAI compatible API",
    "Claude API",
    "Llama API",
    "Mistral API",
    "LLM gateway",
    "Amazon Bedrock API",
    "AI API Kenya",
    "AI API Africa",
  ],
  openGraph: {
    type: "website",
    siteName: "Serve",
    url: siteUrl,
    title: TITLE,
    description: DESCRIPTION,
    images: [{ url: "/brand/og.svg", width: 1200, height: 630, alt: "Serve" }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description:
      "Every major AI model behind one API key. No cloud account. Pay as you go in USD.",
    images: ["/brand/og.svg"],
  },
  robots: { index: true, follow: true },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
