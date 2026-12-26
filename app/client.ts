export async function api<T>(
  op: string,
  data: object = {},
  path = "/api",
): Promise<T> {
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op, ...data }),
  });
  if (r.status === 403)
    throw Error("Use the local Studio address and a smaller file.");
  const body = await r.json();
  if (!r.ok) throw Error(body.error);
  return body;
}
export function download(filename: string, value: unknown) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
}
