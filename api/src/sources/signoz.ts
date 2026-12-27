import config from '#constants'
import cached from '#utils/cached.ts'
import getJson from '#utils/getJson.ts'

type Alert = {
    fingerprint: string
    startsAt: string
    endsAt?: string
    labels: Record<string, string>
    annotations?: Record<string, string>
    status?: { state?: string }
}

type LogRow = { timestamp: string; data: Record<string, unknown> }

const HOUR = 60 * 60 * 1000
const APP_FIELDS = ['k8s.deployment.name', 'k8s.statefulset.name', 'service.name', 'k8s.namespace.name', 'k8s.container.name']
const PROBLEMS = `severity_text REGEXP '(?i)^(err|warn|fatal|crit|panic)' OR body REGEXP '(?i)level"?[=:] ?"?(err|warn|fatal|crit|panic|[456]0\\b)'`

function signoz<T>(path: string, body?: object) {
    return getJson<T>(`${config.signoz.url}${path}`, { headers: { 'SIGNOZ-API-KEY': config.signoz.key ?? '' }, body })
}

function alertState({ endsAt, status }: Alert) {
    if (endsAt && new Date(endsAt).getTime() > 0 && new Date(endsAt).getTime() < Date.now()) return 'resolved'
    return status?.state === 'suppressed' ? 'muted' : 'firing'
}

export async function getAlerts() {
    const { data } = await signoz<{ data: Alert[] }>('/api/v1/alerts')
    return data.map((alert) => {
        const { fingerprint, startsAt, labels, annotations = {} } = alert
        return {
            id: fingerprint,
            title: labels.alertname ?? 'Alert without a name',
            text: annotations.summary ?? annotations.description ?? '',
            app: labels['k8s.deployment.name'] ?? labels['service.name'] ?? 'SigNoz',
            severity: ['critical', 'error'].includes(labels.severity) ? 'critical' : 'warning',
            state: alertState(alert),
            since: startsAt
        }
    })
}

function parseBody(body: unknown): Record<string, unknown> {
    if (typeof body !== 'string') return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    try {
        const parsed = JSON.parse(body)
        return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
        return {}
    }
}

function logLevel(value: unknown) {
    const level = String(value).toLowerCase()
    if (/^(err|fatal|crit|panic|[56]0$)/.test(level)) return 'error'
    return /^(warn|40$)/.test(level) ? 'warning' : 'info'
}

function appName(data: Record<string, unknown>) {
    const name = data['k8s.deployment.name'] || data['k8s.statefulset.name'] || data['service.name']
    return String(name || [data['k8s.namespace.name'], data['k8s.container.name']].filter(Boolean).join(' ') || 'unknown')
}

async function findLogs(hours: number, expression: string) {
    const end = Date.now()
    const result = await signoz<{ data: { data: { results: { rows: LogRow[] | null }[] } } }>('/api/v5/query_range', {
        start: end - hours * HOUR,
        end,
        requestType: 'raw',
        compositeQuery: {
            queries: [
                {
                    type: 'builder_query',
                    spec: {
                        name: 'A',
                        signal: 'logs',
                        filter: { expression },
                        selectFields: [
                            { name: 'body' },
                            { name: 'severity_text' },
                            ...APP_FIELDS.map((name) => ({ name, fieldContext: 'resource' }))
                        ],
                        order: ['timestamp', 'id'].map((name) => ({ key: { name }, direction: 'desc' })),
                        limit: 1000
                    }
                }
            ]
        }
    })
    return result.data.data.results[0]?.rows ?? []
}

export async function getLogs() {
    const found = await Promise.all([findLogs(1, ''), findLogs(24, PROBLEMS)])
    const rows = [...new Map(found.flat().map((row) => [row.data.id, row])).values()]
    return rows
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .map(({ timestamp, data }) => {
            const body = parseBody(data.body)
            return {
                id: String(data.id),
                time: timestamp,
                app: appName(data),
                level: logLevel(data.severity_text || body.level || String(data.body).match(/\blevel=(\w+)/)?.[1]),
                text: String(body.msg || body.message || (typeof data.body === 'string' ? data.body : JSON.stringify(data.body)))
            }
        })
}

type Cell = string | number
export type TrafficQuery = { period?: string; app?: string; only?: string }

export async function runSql(start: number, end: number, query: string) {
    const result = await signoz<{ data: { data: { results: { data: Cell[][] | null }[] } } }>('/api/v5/query_range', {
        start,
        end,
        requestType: 'scalar',
        compositeQuery: { queries: [{ type: 'clickhouse_sql', spec: { name: 'A', query } }] }
    })
    return result.data.data.results[0]?.data ?? []
}

function queryRequests(hours: number, select: string, rest: string) {
    const end = Date.now()
    const start = end - hours * HOUR
    const query = `SELECT ${select} FROM signoz_logs.distributed_logs_v2
        WHERE timestamp >= ${start}000000 AND ts_bucket_start >= ${Math.floor(start / 1000) - 1800}
        AND body LIKE '%"RequestMethod"%' AND JSONExtractString(body, 'ServiceName') != '' ${rest}`
    return runSql(start, end, query)
}

const SITE = "trimRight(lower(JSONExtractString(body, 'RequestHost')), '.')"
const BOT_PATHS = String.raw`(/\.[a-vx-z]|\.(php|ya?ml|json|env|map)$|/(env|config)\.js$)`

const loadTraffic = (hours: number) =>
    cached(2, () =>
        Promise.all([
            queryRequests(
                hours,
                `toString(toUnixTimestamp(toStartOfHour(fromUnixTimestamp64Nano(timestamp)))) AS hour, ${SITE} AS host,
                count() AS requests, countIf(JSONExtractInt(body, 'DownstreamStatus') >= 500) AS errors,
                countIf(JSONExtractInt(body, 'Duration') > 1000000000) AS slow, sum(JSONExtractInt(body, 'Duration')) / 1000000 AS time`,
                'GROUP BY hour, host'
            ),
            queryRequests(
                hours,
                `${SITE} AS host, cutQueryString(JSONExtractString(body, 'RequestPath')) AS path, count() AS requests`,
                `AND JSONExtractInt(body, 'DownstreamStatus') = 404 AND NOT match(path, '${BOT_PATHS.replaceAll('\\', '\\\\')}') GROUP BY host, path ORDER BY requests DESC LIMIT 5 BY host`
            )
        ])
    )

const loaders = { day: loadTraffic(24), week: loadTraffic(7 * 24) }

export async function getTraffic({ period, app, only }: TrafficQuery) {
    const [rows, notFound] = await (period === '7d' ? loaders.week : loaders.day)()
    const all = rows.map(([hour, name, requests, errors, slow, time]) => ({
        hour: Number(hour) * 1000,
        name: String(name),
        requests: Number(requests),
        errors: Number(errors),
        slow: Number(slow),
        time: Number(time)
    }))
    const chosen = all.filter(({ name }) => !app || name === app)
    const shown = (row: (typeof all)[number]) => (only === 'errors' ? row.errors : only === 'slow' ? row.slow : row.requests)
    const names = [...new Set(all.map(({ name }) => name))].sort()
    const sum = (list: typeof all, value: (row: (typeof all)[number]) => number) => list.reduce((total, row) => total + value(row), 0)

    return {
        hours: [...new Set(all.map(({ hour }) => hour))]
            .sort((a, b) => a - b)
            .map((hour) => ({
                time: new Date(hour).toISOString(),
                requests: sum(
                    chosen.filter((row) => row.hour === hour),
                    shown
                )
            })),
        apps: names
            .map((name) => {
                const own = chosen.filter((row) => row.name === name)
                const requests = sum(own, (row) => row.requests)
                return {
                    name,
                    requests: sum(own, shown),
                    errors: sum(own, (row) => row.errors),
                    time: Math.round(sum(own, (row) => row.time) / requests)
                }
            })
            .filter(({ requests }) => requests)
            .sort((a, b) => b.requests - a.requests),
        names,
        missing: notFound
            .filter(([host]) => !app || host === app)
            .map(([host, path, count]) => ({ path: `${host}${path}`, count: Number(count) }))
            .sort((a, b) => b.count - a.count)
            .slice(0, 10)
    }
}
