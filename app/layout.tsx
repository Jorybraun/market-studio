import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "@xyflow/react/dist/style.css";
import { hostedPreview } from "../lib/preview";
import "./discovery.css";
export const metadata = {
  title: "Market Studio · Account discovery",
  robots: "noindex",
};
export const dynamic = "force-dynamic";
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en-GB"
      className={GeistSans.variable + " " + GeistMono.variable}
    >
      <body>
        {hostedPreview() && (
          <p className="preview-banner" role="status">
            Private preview on fictional test data. Live sources, models,
            crawling and MCP are off. Saved graphs use temporary storage and can
            reset when this preview restarts.
          </p>
        )}
        {children}
      </body>
    </html>
  );
}
