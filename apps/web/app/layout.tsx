import type { Metadata } from "next";
import "./globals.css";

/**
 * Icons are resolved by Next's file convention — app/icon.svg and
 * app/apple-icon.svg are picked up automatically and emitted with the right
 * <link> tags, so there is nothing to declare here for them.
 *
 * NOTE ON THE SOCIAL CARD: public/brand/og.svg is referenced below, but several
 * scrapers (notably Twitter/X and some Slack configurations) will not render
 * SVG og:image. Rasterise it to a 1200x630 PNG before launch:
 *
 *   chromium --headless --screenshot=og.png --window-size=1200,630 og.svg
 *
 * then point `openGraph.images` at /brand/og.png. Left as SVG for now so the
 * source of truth stays editable and version-controlled as text.
 */

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "Serve — One API for every Bedrock model",
    template: "%s · Serve",
  },
  description:
    "OpenAI-compatible API for Amazon Bedrock. Claude, Llama, Mistral and Command behind one key. Prepaid credit in USD, no AWS account needed.",
  applicationName: "Serve",
  keywords: [
    "Amazon Bedrock API",
    "OpenAI compatible",
    "Claude API",
    "LLM gateway",
    "AI API Kenya",
  ],
  openGraph: {
    type: "website",
    siteName: "Serve",
    url: siteUrl,
    title: "Serve — One API for every Bedrock model",
    description:
      "OpenAI-compatible API for Amazon Bedrock. No AWS account, no IAM, no setup. Pay as you go in USD.",
    images: [{ url: "/brand/og.svg", width: 1200, height: 630, alt: "Serve" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Serve — One API for every Bedrock model",
    description:
      "OpenAI-compatible API for Amazon Bedrock. Pay as you go in USD.",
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
