type Options = { headers: Record<string, string>; body?: object; ca?: string }

export default async function getJson<T>(url: string, { headers, body, ca }: Options): Promise<T> {
    const response = await fetch(url, {
        method: body ? 'POST' : 'GET',
        headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
        tls: ca ? { ca: Bun.file(ca) } : undefined,
        signal: AbortSignal.timeout(4000)
    })
    if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}`)
    return (await response.json()) as T
}
