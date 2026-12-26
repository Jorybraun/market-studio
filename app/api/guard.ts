export function guarded(req: Request, limit: number) {
  const host = req.headers.get("host") ?? "";
  return (
    /^(127\.0\.0\.1|localhost):\d+$/.test(host) &&
    req.headers.get("origin") === "http://" + host &&
    req.headers.get("content-type") === "application/json" &&
    Number(req.headers.get("content-length") ?? Infinity) <= limit
  );
}
