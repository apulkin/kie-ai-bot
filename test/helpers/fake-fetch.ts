/** Fake fetch: records every request and returns queued JSON responses in order. */
export function fakeFetch(responses: unknown[], status = 200) {
  const calls: Request[] = [];
  const queue = [...responses];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    calls.push(req);
    const body = queue.shift();
    if (body === undefined) throw new Error("fakeFetch: no queued response");
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchFn, calls };
}
