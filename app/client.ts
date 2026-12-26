export async function api<T>(
  op: string,
  data: object = {},
  path = "/api",
): Promise<T> {
  const r = await fetch(path, {
    method: "POST",
    mode: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-Studio-Origin": encodeURIComponent(window.location.origin),
    },
    body: JSON.stringify({ op, ...data }),
  });
  if (r.status === 403)
    throw Error(
      "Studio rejected this request. Reopen the workspace from its original link and retry.",
    );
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
