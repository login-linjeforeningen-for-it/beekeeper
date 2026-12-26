import config from '#constants'
import getJson from '#utils/getJson.ts'
import { getNodeMemory } from './kubernetes.ts'

type Resource = {
    id: string
    type: string
    node: string
    name?: string
    status?: string
    template?: number
    cpu?: number
    mem?: number
    maxmem?: number
    disk?: number
    maxdisk?: number
    uptime?: number
    storage?: string
    shared?: number
}

type Disk = { devpath: string; model?: string; health?: string; wearout?: number | string }

const FULL = 80
const WORN = 80

async function proxmox<T>(path: string) {
    const { data } = await getJson<{ data: T }>(`${config.proxmox.url}/api2/json${path}`, {
        headers: { Authorization: `PVEAPIToken=${config.proxmox.token}` },
        ca: config.proxmox.ca
    })
    return data
}

const percent = (used = 0, total = 0) => (total ? Math.round((used / total) * 100) : 0)
const size = (bytes = 0) => (bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : `${Math.round(bytes / 1e9)} GB`)

export async function getServers() {
    const [resources, nodeMemory] = await Promise.all([
        proxmox<Resource[]>('/cluster/resources'),
        config.kubernetes.url ? getNodeMemory().catch(() => null) : null
    ])
    return resources
        .filter(({ type, template }) => type === 'node' || (type === 'qemu' && !template))
        .sort((a, b) => a.type.localeCompare(b.type) || (a.name ?? a.node).localeCompare(b.name ?? b.node))
        .map(({ id, type, node, name, status, cpu = 0, mem, maxmem, disk, maxdisk, uptime }) => ({
            id,
            name: name ?? node,
            use: type === 'node' ? 'Proxmox server' : `Virtual machine on ${node}`,
            up: status === 'online' || status === 'running',
            cpu: Math.round(cpu * 100),
            memory: nodeMemory?.get(name ?? node) ?? percent(mem, maxmem),
            disk: type === 'node' ? percent(disk, maxdisk) : null,
            since: uptime ? new Date(Date.now() - uptime * 1000).toISOString() : null
        }))
}

export async function getStorage() {
    const resources = await proxmox<Resource[]>('/cluster/resources?type=storage')
    const seen = new Set<string>()
    return resources
        .filter(({ storage = '', shared }) => !shared || (!seen.has(storage) && seen.add(storage)))
        .map(({ id, node, storage, shared, status, disk, maxdisk }) => {
            const used = percent(disk, maxdisk)
            const available = status === 'available'
            return {
                id,
                title: storage,
                text: `${shared ? 'Shared by all servers' : `On ${node}`}${available ? '' : ', does not answer'}`,
                state: !available || used >= FULL ? 'bad' : 'good',
                value: `${size(disk)} of ${size(maxdisk)}`,
                percent: used
            }
        })
        .sort((a, b) => b.percent - a.percent)
}

function toRow(node: string, { devpath, model, health = 'UNKNOWN', wearout }: Disk) {
    const healthy = ['PASSED', 'OK'].includes(health)
    const worn = typeof wearout === 'number' ? 100 - wearout : null
    const problem = health === 'UNKNOWN' ? 'Its health cannot be read' : 'Failing. Replace it.'
    return {
        id: `${node}${devpath}`,
        title: `${node}, ${devpath.replace('/dev/', '')}`,
        text: [model, healthy ? 'No errors' : problem].filter(Boolean).join('. '),
        state: healthy ? (worn !== null && worn >= WORN ? 'warning' : 'good') : health === 'UNKNOWN' ? 'warning' : 'bad',
        ...(worn !== null && { value: `${worn} % worn` })
    }
}

export async function getDisks() {
    const nodes = await proxmox<{ node: string; status: string }[]>('/nodes')
    const rows = await Promise.all(
        nodes.map(async ({ node, status }) => {
            if (status !== 'online')
                return [{ id: node, title: node, text: 'The server is off, so its disks cannot be read', state: 'warning' }]
            return (await proxmox<Disk[]>(`/nodes/${node}/disks/list`)).map((disk) => toRow(node, disk))
        })
    )
    return rows.flat()
}
