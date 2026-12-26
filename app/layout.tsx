import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "@xyflow/react/dist/style.css";
import "./discovery.css";
export const metadata = {
  title: "Market Studio · Account discovery",
  robots: "noindex",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en-GB"
      className={GeistSans.variable + " " + GeistMono.variable}
    >
      <body>{children}</body>
    </html>
  );
}
