import { accessToken, hostedHttps, mcpToken, uiAuthorized } from "../access";
import { postgresQueryable } from "../db/postgres";
import { hosted } from "../hosted";
import { BusinessContext } from "./context";

// Local loopback is open. A simulation, a shared workspace link and a machine
// token for the MCP are each insufficient to select private business context.
export function authenticatedBusiness(req: Request) {
  // The prospect runtime has a default tenant. A private brief requires
  // explicit configuration and must never fall back to that namespace.
  const tenant = process.env.STUDIO_TENANT_ID?.trim();
  if (
    !tenant ||
    !hosted() ||
    process.env.STUDIO_TEST_DATA === "1" ||
    !hostedHttps(req) ||
    !uiAuthorized(req) ||
    accessToken() === mcpToken()
  )
    return;
  return new BusinessContext(postgresQueryable, tenant);
}
