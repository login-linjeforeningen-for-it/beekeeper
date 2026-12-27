import config from '#constants'
import { getNodeMemory } from './kubernetes.ts'
import { runSql } from './signoz.ts'

type Thing = { node: string; name: string; fresh: boolean; values: Record<string, number> }

const FULL = 80
const MINUTE = 60 * 1000
const FRESH = 3 * MINUTE
const REMEMBER = 7 * 24 * 60 * MINUTE
const NAMES = { node: 'node', vm: 'name', storage: 'storage' }
const METRICS = {
    node: ['uptime', 'cpustat_cpu', 'memory_memtotal', 'memory_memused', 'blockstat_blocks', 'blockstat_used'],
    vm: ['uptime', 'cpu', 'mem', 'maxmem'],
    storage: ['active', 'shared', 'used', 'total']
}

async function getThings(type: keyof typeof METRICS) {
    const end = Date.now()
    const prefix = `proxmox_${type}_`
    const metrics = METRICS[type].map((name) => `'${prefix}${name}'`).join()
    const rows = await runSql(
        end - REMEMBER,
        end,
        `SELECT series.node AS node, series.name AS name, series.metric_name AS metric,
            argMax(samples.value, samples.unix_milli) AS value, max(samples.unix_milli) AS last
        FROM (
            SELECT DISTINCT metric_name, fingerprint, JSONExtractString(labels, 'node') AS node, JSONExtractString(labels, '${NAMES[type]}') AS name
            FROM signoz_metrics.distributed_time_series_v4_1day WHERE metric_name IN (${metrics}) AND unix_milli >= ${end - REMEMBER}
        ) AS series
        LEFT JOIN (
            SELECT fingerprint, value, unix_milli FROM signoz_metrics.distributed_samples_v4
            WHERE metric_name IN (${metrics}) AND unix_milli >= ${end - FRESH}
        ) AS samples ON series.fingerprint = samples.fingerprint
        GROUP BY node, name, metric`
    )
    const things = new Map<string, Thing>()
    for (const [node, name, metric, value, last] of rows) {
        const key = `${node}/${name}`
        const thing = things.get(key) ?? { node: String(node), name: String(name), fresh: false, values: {} }
        thing.fresh ||= Number(last) > 0
        thing.values[String(metric).slice(prefix.length)] = Number(value)
        things.set(key, thing)
    }
    const found = [...things.values()]
    if (!found.some(({ fresh }) => fresh)) throw new Error('Proxmox has not sent any numbers lately')
    return found
}

const percent = (used = 0, total = 0) => (total ? Math.round((used / total) * 100) : 0)
const size = (bytes = 0) => (bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : `${Math.round(bytes / 1e9)} GB`)
const since = (uptime?: number) => (uptime ? new Date(Date.now() - uptime * 1000).toISOString() : null)
const byName = (a: Thing, b: Thing) => a.name.localeCompare(b.name)

export async function getServers() {
    const [nodes, machines, nodeMemory] = await Promise.all([
        getThings('node'),
        getThings('vm'),
        config.kubernetes.url ? getNodeMemory().catch(() => null) : null
    ])
    const online = new Set(nodes.filter(({ fresh }) => fresh).map(({ name }) => name))
    return [
        ...nodes.sort(byName).map(({ name, fresh, values }) => ({
            id: `node/${name}`,
            name,
            use: 'Proxmox server',
            up: fresh,
            cpu: Math.round((values.cpustat_cpu ?? 0) * 100),
            memory: percent(values.memory_memused, values.memory_memtotal),
            disk: percent(values.blockstat_used, values.blockstat_blocks),
            since: since(values.uptime)
        })),
        ...machines
            .filter(({ node, fresh }) => fresh || !online.has(node))
            .sort(byName)
            .map(({ node, name, values }) => ({
                id: `${node}/${name}`,
                name,
                use: `Virtual machine on ${node}`,
                up: values.uptime > 0,
                cpu: Math.round((values.cpu ?? 0) * 100),
                memory: nodeMemory?.get(name) ?? percent(values.mem, values.maxmem),
                disk: null,
                since: since(values.uptime)
            }))
    ]
}

export async function getStorage() {
    const seen = new Set<string>()
    return (await getThings('storage'))
        .filter(({ name, fresh, values }) => fresh && (!values.shared || (!seen.has(name) && seen.add(name))))
        .map(({ node, name, values: { shared, active, used, total } }) => {
            const filled = percent(used, total)
            return {
                id: `${node}/${name}`,
                title: name,
                text: `${shared ? 'Shared by all servers' : `On ${node}`}${active ? '' : ', does not answer'}`,
                state: !active || filled >= FULL ? 'bad' : 'good',
                value: `${size(used)} of ${size(total)}`,
                percent: filled
            }
        })
        .sort((a, b) => b.percent - a.percent)
}
