import cached from '#utils/cached.ts'
import inBatches from '#utils/inBatches.ts'
import { getHosts } from './kubernetes.ts'

const EVERY = 10 * 60 * 1000
const KEEP = (24 * 60 * 60 * 1000) / EVERY
const SITE = 'https://login.no'
const MAX_PAGES = 40
const MAX_LINKS = 300

const history = new Map<string, (number | null)[]>()
let running: Promise<void> | null = null

async function ping(host: string) {
    const start = performance.now()
    try {
        const { status } = await fetch(`https://${host}/`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
        return status < 500 ? Math.round(performance.now() - start) : null
    } catch {
        return null
    }
}

async function checkAll() {
    const hosts = (await getHosts()).filter(([, open]) => open).map(([host]) => host)
    for (const host of history.keys()) if (!hosts.includes(host)) history.delete(host)
    await Promise.all(
        hosts.map(async (host) => {
            const result = await ping(host)
            history.set(host, [...(history.get(host) ?? []), result].slice(-KEEP))
        })
    )
}

function check() {
    running ??= checkAll().finally(() => {
        running = null
    })
    return running
}

export function startChecks(onError: (error: unknown) => void) {
    const run = () => check().catch(onError)
    run()
    setInterval(run, EVERY)
}

export async function getMonitors() {
    if (!history.size) await check()
    return [...history].map(([host, results]) => {
        const answered = results.filter((time) => time !== null)
        return {
            id: host,
            name: host,
            state: results.at(-1) === null ? 'down' : 'up',
            uptime: Math.round((answered.length / results.length) * 1000) / 10,
            time: results.at(-1) ?? 0,
            history: results
        }
    })
}

async function findLinks(page: string) {
    const response = await fetch(page, { signal: AbortSignal.timeout(10_000) })
    if (!response.ok || !response.headers.get('content-type')?.includes('html')) return []
    const links: string[] = []
    const collect = new HTMLRewriter().on('a[href]', {
        element(element) {
            const url = URL.parse(element.getAttribute('href') ?? '', page)
            if (!url?.protocol.startsWith('http') || !/\.[a-z]+$/.test(url.hostname)) return
            url.hash = ''
            links.push(url.href)
        }
    })
    await collect.transform(response).text()
    return links
}

async function isBroken(link: string) {
    try {
        const response = await fetch(link, { signal: AbortSignal.timeout(10_000) })
        await response.body?.cancel()
        return [404, 410].includes(response.status)
    } catch (error) {
        return (error as Error).name !== 'TimeoutError'
    }
}

export const getLinks = cached(24 * 60, async () => {
    const isPage = (link: string) => new URL(link).origin === SITE
    const start = await findLinks(SITE)
    const pages = [...new Set([`${SITE}/`, ...start.filter(isPage)])].slice(0, MAX_PAGES)
    const found = new Map<string, string>()
    await inBatches(pages, 5, async (page) => {
        for (const link of await findLinks(page).catch(() => [])) if (!found.has(link)) found.set(link, page)
    })
    const links = [...found].slice(0, MAX_LINKS)
    const broken = await inBatches(links, 5, async ([link]) => isBroken(link))
    return links
        .filter((_, i) => broken[i])
        .map(([link, page]) => ({
            id: link,
            title: page.replace('https://', '').replace(/\/$/, ''),
            text: `Links to ${link.replace('https://', '')}, which does not work`,
            state: 'bad'
        }))
})
