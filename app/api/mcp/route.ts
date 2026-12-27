import { createHash, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcpServer } from "../../../lib/mcp/server";
import { workflowServer } from "../../../lib/workflow-server";
import { hosted } from "../../../lib/hosted";
import { hostedHttps, mcpAuthorized } from "../../../lib/access";

export const dynamic = "force-dynamic";

const sha = (value: string) => createHash("sha256").update(value).digest();
const refuse = (status: number, error: string) =>
  Response.json({ error }, { status });

export async function POST(req: Request) {
  const token = process.env.STUDIO_MCP_TOKEN ?? "";
  if (token.length < 32)
    return refuse(503, "Set STUDIO_MCP_TOKEN to at least 32 characters.");
  if (hosted()) {
    if (!hostedHttps(req)) return refuse(403, "HTTPS is required.");
  } else if (
    // Local agents only. A browser page must not reach this.
    !/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.get("host") ?? "") ||
    req.headers.has("origin")
  )
    return refuse(403, "Request refused.");
  if (
    hosted()
      ? !mcpAuthorized(req)
      : !timingSafeEqual(
          sha(req.headers.get("authorization") ?? ""),
          sha("Bearer " + token),
        )
  )
    return refuse(401, "Wrong or missing token.");
  const length = Number(req.headers.get("content-length") ?? NaN);
  if (!(length <= 1_500_000)) return refuse(413, "Request too large.");
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  await createMcpServer(await workflowServer(), req.signal).connect(transport);
  return transport.handleRequest(req);
}

// Each request stands alone, so there is no stream or session to open or close.
export const GET = () => refuse(405, "Use POST.");
export const DELETE = GET;
