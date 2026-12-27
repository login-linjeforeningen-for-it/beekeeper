import { afterAll, expect, test } from 'bun:test'
import Fastify from 'fastify'

const token = (aud: string, user: string) => `x.${Buffer.from(JSON.stringify({ aud, user })).toString('base64url')}.x`
const tekkom = token('queenbee', 'tekkom')

const now = Date.now()
const numbers: Record<string, [string, string, string, number, number][]> = {
    node: [
        ['pve1', 'pve1', 'proxmox_node_uptime', 0, 0],
        ['pve2', 'pve2', 'proxmox_node_uptime', 60, now],
        ['pve2', 'pve2', 'proxmox_node_cpustat_cpu', 0.41, now],
        ['pve2', 'pve2', 'proxmox_node_blockstat_used', 3, now],
        ['pve2', 'pve2', 'proxmox_node_blockstat_blocks', 4, now]
    ],
    vm: [
        ['pve1', 'wings', 'proxmox_vm_uptime', 0, 0],
        ['pve2', 'edge', 'proxmox_vm_uptime', 60, now],
        ['pve2', 'deleted', 'proxmox_vm_uptime', 0, 0]
    ],
    storage: ['pve1', 'pve2'].flatMap((node): [string, string, string, number, number][] => [
        [node, 'nas', 'proxmox_storage_shared', 1, now],
        [node, 'nas', 'proxmox_storage_active', 1, now],
        [node, 'nas', 'proxmox_storage_used', 90, now],
        [node, 'nas', 'proxmox_storage_total', 100, now]
    ])
}

const answers: Record<string, unknown> = {
    '/api/v1/alerts': {
        data: [
            {
                fingerprint: 'a',
                startsAt: '2026-12-26T10:00:00Z',
                labels: { alertname: 'Disk', severity: 'critical' },
                status: { state: 'active' }
            },
            { fingerprint: 'b', startsAt: '2026-12-26T10:00:00Z', endsAt: '2026-12-26T11:00:00Z', labels: {}, status: { state: 'active' } }
        ]
    },
    '/api/v5/query_range': {
        data: {
            data: {
                results: [
                    {
                        rows: [
                            { timestamp: 't', data: { id: '1', body: '{"level":"error","msg":"stopped"}', 'k8s.deployment.name': 'bot' } },
                            { timestamp: 't', data: { id: '2', body: 'plain', severity_text: 'WARN' } },
                            {
                                timestamp: 't',
                                data: {
                                    id: '3',
                                    body: '{"level":50,"msg":"pino"}',
                                    'k8s.namespace.name': 'wikijs3',
                                    'k8s.container.name': 'postgres'
                                }
                            },
                            { timestamp: 't', data: { id: '4', body: 'level=warn text', 'k8s.statefulset.name': 'signoz' } }
                        ]
                    }
                ]
            }
        }
    },
    '/apis/postgresql.cnpg.io/v1/clusters': {
        items: [{ metadata: { name: 'wiki-db', namespace: 'wiki' }, status: { currentPrimary: 'wiki-db-1' } }]
    },
    '/apis/postgresql.cnpg.io/v1/backups': {
        items: ['2026-12-25T02:00:00Z', '2026-12-26T02:00:00Z'].map((stoppedAt) => ({
            metadata: { name: stoppedAt, namespace: 'wiki' },
            spec: { cluster: { name: 'wiki-db' } },
            status: { phase: 'completed', stoppedAt }
        }))
    },
    '/apis/postgresql.cnpg.io/v1/scheduledbackups': {
        items: [{ metadata: { name: 'wiki', namespace: 'wiki' }, spec: { cluster: { name: 'wiki-db' }, method: 'plugin' } }]
    },
    '/api/v1/pods': {
        items: [
            {
                metadata: { name: 'wiki-1', namespace: 'wiki' },
                spec: { containers: [{ name: 'wiki', image: 'wiki:1' }] },
                status: { phase: 'Running' }
            }
        ]
    },
    '/apis/networking.k8s.io/v1/networkpolicies': { items: [] },
    '/api/v3/events/events/': {
        results: Array.from({ length: 6 }, (_, i) => ({ client_ip: i ? '10.0.0.1' : '10.0.0.2', created: new Date().toISOString() }))
    },
    '/api/v3/core/tokens/': {
        results: [
            { identifier: 'old', intent: 'api', expiring: false, expires: null, user_obj: { username: 'bee' } },
            { identifier: 'session', intent: 'recovery', expiring: false, expires: null }
        ]
    },
    '/api/v3/core/users/': {
        results: [
            { pk: 1, name: 'Has', groups_obj: [{ name: 'TekKom' }] },
            { pk: 2, name: 'Missing', groups_obj: [{ name: 'TekKom' }] },
            { pk: 3, name: 'Other', groups_obj: [{ name: 'Members' }] }
        ]
    },
    '/apis/aquasecurity.github.io/v1alpha1/vulnerabilityreports': {
        items: ['wiki-1', 'wiki-2'].map((name) => ({
            metadata: { name, namespace: 'wiki' },
            report: {
                artifact: { repository: 'wiki', tag: '1' },
                vulnerabilities: [
                    { vulnerabilityID: 'A', severity: 'CRITICAL', fixedVersion: '2' },
                    { vulnerabilityID: 'A', severity: 'CRITICAL', fixedVersion: '2' },
                    { vulnerabilityID: 'B', severity: 'HIGH' }
                ]
            }
        }))
    }
}

const started: [string, unknown][] = []
const fake = Bun.serve({
    port: 0,
    async fetch(request) {
        const { pathname, searchParams } = new URL(request.url)
        if (request.method === 'POST' && pathname.endsWith('/backups')) {
            started.push([pathname, await request.json()])
            return Response.json({})
        }
        if (pathname === '/api/v5/query_range') {
            const type = (await request.text())
                .match(/proxmox_([a-z]+)_uptime|proxmox_(storage)_/)
                ?.slice(1)
                .find(Boolean)
            if (type) return Response.json({ data: { data: { results: [{ data: numbers[type] }] } } })
        }
        if (pathname.endsWith('/proxy/metrics')) {
            return new Response(
                'cnpg_pg_database_size_bytes{datname="a"} 2e+09\ncnpg_backends_total{a="b c"} 3\ncnpg_pg_settings_setting{name="max_connections"} 100'
            )
        }
        if (pathname.endsWith('/authenticators/admin/all/')) return Response.json(searchParams.get('user') === '1' ? [{}] : [])
        if (pathname.endsWith('/userinfo/')) {
            const user = JSON.parse(Buffer.from(request.headers.get('authorization')!.split('.')[1], 'base64url').toString()).user
            return Response.json({ groups: user === 'tekkom' ? ['TekKom'] : ['QueenBee'] })
        }
        return pathname in answers
            ? Response.json(answers[pathname])
            : new Response('no', { status: pathname.includes('aquasecurity') ? 404 : 500 })
    }
})

const url = fake.url.origin
Object.assign(process.env, {
    BASE_URL: url,
    QUEENBEE_CLIENT_ID: 'queenbee',
    SIGNOZ_URL: url,
    SIGNOZ_API_KEY: 'test',
    KUBERNETES_URL: url,
    AUTHENTIK_READ_TOKEN: 'test'
})
const app = Fastify()
app.register((await import('./routes.ts')).default, { prefix: '/api' })
afterAll(() => fake.stop())

async function get(kind: string, bearer?: string) {
    const response = await app.inject({ url: `/api/platform/${kind}`, headers: bearer ? { authorization: `Bearer ${bearer}` } : {} })
    return { status: response.statusCode, body: response.json() }
}

test('only TekKom through QueenBee gets in', async () => {
    expect((await get('servers')).status).toBe(401)
    expect((await get('servers', 'nonsense')).status).toBe(401)
    expect((await get('servers', token('beehive', 'tekkom'))).status).toBe(401)
    expect((await get('servers', token('queenbee', 'student'))).status).toBe(403)
    expect((await get('servers', tekkom)).status).toBe(200)
})

test('the status of public hosts needs no token', async () => {
    const status = () => app.inject({ url: '/api/status' })
    const failed = await status()
    expect([failed.statusCode, failed.json()]).toEqual([502, { error: 'The source did not answer' }])
    answers['/apis/networking.k8s.io/v1/ingresses'] = {
        items: [
            { metadata: {}, spec: { ingressClassName: 'public', rules: [{ host: 'localhost:1' }] } },
            { metadata: {}, spec: { ingressClassName: 'internal', rules: [{ host: 'localhost:2' }] } }
        ]
    }
    const [first, second] = await Promise.all([status(), status()])
    expect(first.json()).toEqual([{ id: 'localhost:1', name: 'localhost:1', state: 'down', uptime: 0, time: 0, history: [null] }])
    expect(second.json()).toEqual(first.json())
})

test('a missing source and a broken source are told apart', async () => {
    expect((await get('leaks', tekkom)).status).toBe(501)
    expect((await get('constructor', tekkom)).status).toBe(501)
    expect((await get('versions', tekkom)).status).toBe(502)
})

test('servers and storage come from the numbers Proxmox sends', async () => {
    const servers = (await get('servers', tekkom)).body
    expect(servers.map(({ name, up, cpu, disk }: Record<string, unknown>) => [name, up, cpu, disk])).toEqual([
        ['pve1', false, 0, 0],
        ['pve2', true, 41, 75],
        ['edge', true, 0, null],
        ['wings', false, 0, null]
    ])
    expect(servers[0].since).toBeNull()

    const storage = (await get('storage', tekkom)).body
    expect(storage.map(({ title, state, percent }: Record<string, unknown>) => [title, state, percent])).toEqual([['nas', 'bad', 90]])

    for (const rows of Object.values(numbers)) for (const row of rows) row[4] = 0
    expect((await get('servers', tekkom)).status).toBe(502)
})

test('alerts and logs are translated', async () => {
    const alerts = (await get('alerts', tekkom)).body
    expect(alerts.map(({ severity, state }: Record<string, unknown>) => [severity, state])).toEqual([
        ['critical', 'firing'],
        ['warning', 'resolved']
    ])
    const logs = (await get('logs', tekkom)).body
    expect(logs.map(({ app, level, text }: Record<string, unknown>) => [app, level, text])).toEqual([
        ['bot', 'error', 'stopped'],
        ['unknown', 'warning', 'plain'],
        ['wikijs3 postgres', 'error', 'pino'],
        ['signoz', 'warning', 'level=warn text']
    ])
})

test('databases show size, newest backup and connections', async () => {
    const [database] = (await get('databases', tekkom)).body
    expect(database).toMatchObject({
        size: '2.0 GB',
        connections: 3,
        maxConnections: 100,
        lastBackup: '2026-12-26T02:00:00Z',
        running: false
    })
})

test('a backup starts only for a known database and only for TekKom', async () => {
    const post = (id: string, bearer: string) =>
        app.inject({ method: 'POST', url: `/api/platform/databases/${id}/backup`, headers: { authorization: `Bearer ${bearer}` } })
    expect((await post('wiki-db', token('queenbee', 'student'))).statusCode).toBe(403)
    expect((await post('unknown', tekkom)).statusCode).toBe(404)
    expect(started).toHaveLength(0)
    expect((await post('wiki-db', tekkom)).statusCode).toBe(200)
    expect(started).toMatchObject([['/apis/postgresql.cnpg.io/v1/namespaces/wiki/backups', { spec: { method: 'plugin' } }]])
})

test('rules, logins, keys and two step login only list what needs a look', async () => {
    const titles = async (kind: string) => (await get(kind, tekkom)).body.map(({ title, value }: Record<string, unknown>) => [title, value])
    expect(await titles('rules')).toEqual([
        ['wiki', 'Network'],
        ['wiki', 'Limits']
    ])
    expect(await titles('logins')).toEqual([['Authentik', '5 failed']])
    expect(await titles('keys')).toEqual([['old', 'Never expires']])
    expect(await titles('twostep')).toEqual([['TekKom', '1 of 2']])
})

test('images are counted once and are not connected without a scanner', async () => {
    const path = '/apis/aquasecurity.github.io/v1alpha1/vulnerabilityreports'
    expect((await get('images', tekkom)).body).toEqual([
        { id: 'wiki:1', title: 'wiki', text: '1 of 2 are fixed in a newer version', state: 'bad', value: '1 critical, 1 serious' }
    ])
    delete answers[path]
    expect((await get('images', tekkom)).status).toBe(501)
})
