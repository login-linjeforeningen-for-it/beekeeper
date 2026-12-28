import { resolve4 } from 'node:dns/promises'
import config from '#constants'
import cached from '#utils/cached.ts'
import getJson from '#utils/getJson.ts'

type Meta = { name: string; namespace: string; labels?: Record<string, string>; creationTimestamp: string }
type List<T> = { items: (T & { metadata: Meta })[] }

type Container = {
    name: string
    image: string
    resources?: { limits?: Record<string, string> }
    securityContext?: { privileged?: boolean }
}

type Pod = {
    spec: { containers: Container[]; hostNetwork?: boolean; hostPID?: boolean }
    status: {
        phase: string
        containerStatuses?: {
            name: string
            ready: boolean
            restartCount: number
            lastState?: { terminated?: { finishedAt?: string } }
        }[]
    }
}

type Application = {
    spec: { source?: Source; sources?: Source[] }
    status?: { sync?: { status?: string }; health?: { status?: string } }
}
type Source = { repoURL: string; chart?: string; targetRevision: string }

type Cluster = { status?: { currentPrimary?: string } }
type Backup = { spec: { cluster: { name: string } }; status?: { phase?: string; stoppedAt?: string } }
type ScheduledBackup = { spec: { cluster: { name: string }; method?: string; pluginConfiguration?: object } }
type Service = { spec: { type: string; ports: { port: number; protocol: string }[] } }
type Ingress = { spec: { ingressClassName?: string; rules?: { host?: string }[] } }
type Report = {
    report: {
        artifact: { repository: string; tag?: string }
        vulnerabilities: { vulnerabilityID: string; severity: string; fixedVersion?: string }[]
    }
}
type Metrics = { containers: { name: string; usage: { memory: string } }[] }

const TOKEN = '/var/run/secrets/kubernetes.io/serviceaccount/token'
const DAY = 24 * 60 * 60 * 1000
const EXPECTED_PORTS: Record<string, string> = {
    'traefik 80': 'Our websites',
    'traefik 443': 'Our websites',
    'signoz 4318': 'Takes in numbers from Proxmox'
}
const CNPG = '/apis/postgresql.cnpg.io/v1'

async function request(body?: object) {
    const token = Bun.file(TOKEN)
    const headers: Record<string, string> = (await token.exists()) ? { Authorization: `Bearer ${await token.text()}` } : {}
    return { headers, body, ca: config.kubernetes.ca }
}

async function kube<T>(path: string, body?: object) {
    return getJson<T>(`${config.kubernetes.url}${path}`, await request(body))
}

const list = async <T>(path: string) => (await kube<List<T>>(path)).items

function mebibytes(value: string) {
    const units: Record<string, number> = { Ki: 1 / 1024, Mi: 1, Gi: 1024 }
    return Math.round(parseFloat(value) * (units[value.slice(-2)] ?? 1 / 1024 ** 2))
}

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`)

function sumMetric(text: string, metric: RegExp) {
    return text
        .split('\n')
        .filter((line) => metric.test(line))
        .reduce((sum, line) => sum + Number(line.slice(line.lastIndexOf(' '))), 0)
}

async function getDatabaseMetrics(namespace: string, pod?: string) {
    const response = await fetch(`${config.kubernetes.url}/api/v1/namespaces/${namespace}/pods/${pod}:9187/proxy/metrics`, {
        headers: (await request()).headers,
        tls: config.kubernetes.ca ? { ca: Bun.file(config.kubernetes.ca) } : undefined,
        signal: AbortSignal.timeout(3000)
    })
    if (!response.ok) throw new Error(`The metrics of ${pod} answered ${response.status}`)
    return response.text()
}

export async function getDatabases() {
    const [clusters, backups] = await Promise.all([list<Cluster>(`${CNPG}/clusters`), list<Backup>(`${CNPG}/backups`)])
    return Promise.all(
        clusters.map(async ({ metadata: { name, namespace }, status }) => {
            const metrics = await getDatabaseMetrics(namespace, status?.currentPrimary).catch((error) => {
                console.error(error)
                return null
            })
            const own = backups.filter(({ metadata, spec }) => metadata.namespace === namespace && spec.cluster.name === name)
            const finished = own.flatMap(({ status }) => (status?.phase === 'completed' && status.stoppedAt) || []).sort()
            return {
                id: name,
                name: name.replace(/-db$/, ''),
                size: metrics === null ? null : size(sumMetric(metrics, /^cnpg_pg_database_size_bytes\{/)),
                connections: metrics === null ? null : sumMetric(metrics, /^cnpg_backends_total\{/),
                maxConnections: metrics === null ? null : sumMetric(metrics, /^cnpg_pg_settings_setting\{name="max_connections"/),
                lastBackup: finished.at(-1) ?? null,
                lastTest: null,
                running: own.some(({ status }) => ['pending', 'started', 'running'].includes(status?.phase ?? 'pending'))
            }
        })
    )
}

export async function startBackup(id: string) {
    const schedules = await list<ScheduledBackup>(`${CNPG}/scheduledbackups`)
    const schedule = schedules.find(({ spec }) => spec.cluster.name === id)
    if (!schedule) return false
    const { cluster, method, pluginConfiguration } = schedule.spec
    await kube(`${CNPG}/namespaces/${schedule.metadata.namespace}/backups`, {
        apiVersion: 'postgresql.cnpg.io/v1',
        kind: 'Backup',
        metadata: { generateName: `${id}-manual-` },
        spec: { cluster, method, pluginConfiguration }
    })
    return true
}

export async function getContainers() {
    const own = 'labelSelector=app.kubernetes.io/part-of%3Dlogin'
    const [pods, metrics] = await Promise.all([list<Pod>(`/api/v1/pods?${own}`), list<Metrics>('/apis/metrics.k8s.io/v1beta1/pods')])
    return pods
        .filter(({ status }) => status.phase !== 'Succeeded')
        .flatMap(({ metadata, spec, status }) =>
            spec.containers.map(({ name, image }) => {
                const state = status.containerStatuses?.find((container) => container.name === name)
                const stopped = state?.lastState?.terminated?.finishedAt
                const restarted = !!stopped && Date.now() - new Date(stopped).getTime() < DAY
                const usage = metrics
                    .find((pod) => pod.metadata.name === metadata.name)
                    ?.containers.find((container) => container.name === name)?.usage.memory
                const restarts = state?.restartCount
                    ? `, restarted ${state.restartCount === 1 ? 'once' : `${state.restartCount} times`} since it was rolled out`
                    : ''
                return {
                    id: `${metadata.name}-${name}`,
                    title: name,
                    text: `Version ${image.split('@')[0].split(':').at(-1)}${restarts}`,
                    state: state?.ready ? (restarted ? 'warning' : 'good') : 'bad',
                    ...(usage && { value: `${mebibytes(usage)} MB memory` })
                }
            })
        )
        .sort((a, b) => a.title.localeCompare(b.title))
}

const getApplications = () => list<Application>('/apis/argoproj.io/v1alpha1/applications')

export async function getDrift() {
    return (await getApplications())
        .map(({ metadata: { name }, status }) => {
            const same = status?.sync?.status === 'Synced'
            const health = status?.health?.status ?? 'Unknown'
            const healthy = health === 'Healthy'
            return {
                id: name,
                title: name,
                text: same ? 'Matches apiary' : 'Does not match apiary',
                state: same && healthy ? 'good' : healthy ? 'warning' : 'bad',
                ...(!healthy && { value: health })
            }
        })
        .sort((a, b) => Number(a.state === 'good') - Number(b.state === 'good') || a.title.localeCompare(b.title))
}

async function getChartVersions({ repoURL, chart = '' }: Source) {
    const response = await fetch(`${repoURL.replace(/\/$/, '')}/index.yaml`, { signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error(`${repoURL} answered ${response.status}`)
    const { entries } = Bun.YAML.parse(await response.text()) as { entries: Record<string, { version: string }[]> }
    return entries[chart].map(({ version }) => version.replace(/^v/, '')).filter((version) => /^\d+\.\d+\.\d+$/.test(version))
}

export const getVersions = cached(6 * 60, async () => {
    const sources = (await getApplications()).flatMap(({ spec }) => spec.source ?? spec.sources ?? []).filter(({ chart }) => chart)
    const charts = [...new Map(sources.map((source) => [source.chart, source])).values()]
    const rows = await Promise.all(
        charts.map(async (source) => {
            const current = source.targetRevision.replace(/^v/, '')
            const newer = (await getChartVersions(source)).filter((version) => Bun.semver.order(version, current) > 0)
            const newest = newer.sort(Bun.semver.order).at(-1)
            return {
                id: source.chart,
                title: source.chart,
                text: newest ? `Runs ${current}, newest is ${newest}` : `Newest, ${current}`,
                state: newest ? 'warning' : 'good',
                behind: newer.length,
                ...(newest && { value: `${newer.length} ${newer.length === 1 ? 'version' : 'versions'} behind` })
            }
        })
    )
    return rows.sort((a, b) => b.behind - a.behind).map(({ behind: _, ...row }) => row)
})

export async function getRules() {
    const [pods, policies] = await Promise.all([list<Pod>('/api/v1/pods'), list<object>('/apis/networking.k8s.io/v1/networkpolicies')])
    const running = pods.filter(({ status }) => status.phase === 'Running')
    const limited = new Set(policies.map(({ metadata }) => metadata.namespace))
    const open = [...new Set(running.map(({ metadata }) => metadata.namespace))].filter((name) => !limited.has(name))
    const network = open.map((name) => ({
        id: `network-${name}`,
        title: name,
        text: 'Any other app can connect to it. Give it a network policy.',
        state: 'warning',
        value: 'Network'
    }))
    const containers = running.flatMap(({ metadata, spec }) =>
        spec.containers.flatMap(({ name, resources, securityContext }) => {
            const title = name === metadata.namespace ? name : `${metadata.namespace}, ${name}`
            const id = `${metadata.namespace}-${name}`
            return [
                ...(resources?.limits?.memory
                    ? []
                    : [
                          {
                              id: `limits-${id}`,
                              title,
                              text: 'Has no memory limit and can slow down the others',
                              state: 'warning',
                              value: 'Limits'
                          }
                      ]),
                ...(securityContext?.privileged || spec.hostPID || spec.hostNetwork
                    ? [{ id: `host-${id}`, title, text: 'Can reach the server it runs on', state: 'warning', value: 'Rights' }]
                    : [])
            ]
        })
    )
    return [...new Map([...network, ...containers].map((row) => [row.id, row])).values()]
}

export async function getImages() {
    const reports = await list<Report>('/apis/aquasecurity.github.io/v1alpha1/vulnerabilityreports').catch((error: Error) => {
        if (error.message.endsWith('answered 404')) return null
        throw error
    })
    if (!reports) return null
    const images = new Map(reports.map(({ report }) => [`${report.artifact.repository}:${report.artifact.tag ?? ''}`, report]))
    return [...images]
        .map(([id, { artifact, vulnerabilities }]) => {
            const holes = [...new Map(vulnerabilities.map((hole) => [hole.vulnerabilityID, hole])).values()]
            const critical = holes.filter(({ severity }) => severity === 'CRITICAL').length
            const fixed = holes.filter(({ fixedVersion }) => fixedVersion).length
            return {
                id,
                title: artifact.repository,
                text: holes.length ? `${fixed} of ${holes.length} are fixed in a newer version` : 'No serious holes',
                state: critical ? 'bad' : holes.length ? 'warning' : 'good',
                holes: holes.length,
                critical,
                ...(holes.length && { value: `${critical} critical, ${holes.length - critical} serious` })
            }
        })
        .sort((a, b) => b.critical - a.critical || b.holes - a.holes)
        .map(({ holes: _, critical: __, ...row }) => row)
}

export async function getOpen() {
    return (await list<Service>('/api/v1/services'))
        .filter(({ spec }) => ['LoadBalancer', 'NodePort'].includes(spec.type))
        .flatMap(({ metadata: { name, namespace }, spec }) =>
            spec.ports.map(({ port, protocol }) => {
                const expected = EXPECTED_PORTS[`${namespace} ${port}`]
                return {
                    id: `${name}-${port}-${protocol}`,
                    title: `Port ${port} on ${name}`,
                    text: expected ?? 'Not on the list of what should be open',
                    state: expected ? 'good' : 'bad',
                    value: expected ? 'Expected' : 'Check it'
                }
            })
        )
}

export async function getHosts() {
    const ingresses = await list<Ingress>('/apis/networking.k8s.io/v1/ingresses')
    const hosts = ingresses.flatMap(({ spec }) =>
        (spec.rules ?? []).flatMap(({ host }) => (host ? [[host, spec.ingressClassName === 'public'] as const] : []))
    )
    return [...new Map(hosts)].sort(([a], [b]) => a.localeCompare(b))
}

export async function getDns() {
    return Promise.all(
        (await getHosts()).map(async ([host, open]) => {
            const found = await resolve4(host).catch(() => [])
            return {
                id: host,
                title: host,
                text: found.length ? (open ? 'Public' : 'Needs VPN') : 'Has no address, so nobody can open it',
                state: found.length ? 'good' : 'bad',
                ...(found.length && { value: found.join(', ') })
            }
        })
    )
}

export async function getNodeMemory() {
    const [nodes, usage] = await Promise.all([
        list<{ status: { capacity: { memory: string } } }>('/api/v1/nodes'),
        list<{ usage: { memory: string } }>('/apis/metrics.k8s.io/v1beta1/nodes')
    ])
    const used = new Map(usage.map(({ metadata, usage }) => [metadata.name, mebibytes(usage.memory)]))
    return new Map(
        nodes.map(({ metadata: { name }, status }) => [name, Math.round(((used.get(name) ?? 0) / mebibytes(status.capacity.memory)) * 100)])
    )
}
