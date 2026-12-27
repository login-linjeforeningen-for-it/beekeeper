import type { FastifyReply, FastifyRequest } from 'fastify'
import config from '#constants'
import { getKeys, getLogins, getRobots, getTwoStep } from '../sources/authentik.ts'
import { getLinks, getMonitors } from '../sources/checks.ts'
import { getLeaks } from '../sources/github.ts'
import {
    getContainers,
    getDatabases,
    getDns,
    getDrift,
    getImages,
    getOpen,
    getRules,
    getVersions,
    startBackup
} from '../sources/kubernetes.ts'
import { getServers, getStorage } from '../sources/proxmox.ts'
import { getAlerts, getLogs, getTraffic, type TrafficQuery } from '../sources/signoz.ts'

type Get = FastifyRequest<{ Params: { kind: string }; Querystring: TrafficQuery }>
type Post = FastifyRequest<{ Params: { id: string } }>

const MAX_WAIT = 4500

const { signoz, kubernetes, authentik, github } = config
const sources: Record<string, (query: TrafficQuery) => Promise<unknown>> = {
    links: getLinks,
    ...(signoz.url && signoz.key && { alerts: getAlerts, logs: getLogs, traffic: getTraffic, servers: getServers, storage: getStorage }),
    ...(kubernetes.url && {
        monitors: getMonitors,
        databases: getDatabases,
        containers: getContainers,
        drift: getDrift,
        versions: getVersions,
        rules: getRules,
        images: getImages,
        open: getOpen,
        dns: getDns
    }),
    ...(authentik.token && { logins: getLogins, robots: getRobots, keys: getKeys, twostep: getTwoStep }),
    ...(github.token && { leaks: getLeaks })
}

const tooSlow = () => Bun.sleep(MAX_WAIT).then(() => Promise.reject(new Error('Still loading')))

export async function getPlatform(req: Get, res: FastifyReply) {
    const { kind } = req.params
    if (!Object.hasOwn(sources, kind)) return res.status(501).send({ error: 'Not connected' })
    try {
        const data = await Promise.race([sources[kind](req.query), tooSlow()])
        return data ?? res.status(501).send({ error: 'Not connected' })
    } catch (error) {
        req.log.error(error)
        return res.status(502).send({ error: 'The source did not answer' })
    }
}

export async function getStatus(req: FastifyRequest, res: FastifyReply) {
    if (!kubernetes.url) return res.status(501).send({ error: 'Not connected' })
    try {
        return await Promise.race([getMonitors(), tooSlow()])
    } catch (error) {
        req.log.error(error)
        return res.status(502).send({ error: 'The source did not answer' })
    }
}

export async function postBackup(req: Post, res: FastifyReply) {
    if (!kubernetes.url) return res.status(501).send({ error: 'Not connected' })
    try {
        if (!(await startBackup(req.params.id))) return res.status(404).send({ error: 'No such database' })
        req.log.info({ event: 'database.backup', database: req.params.id })
        return { ok: true }
    } catch (error) {
        req.log.error(error)
        return res.status(502).send({ error: 'The backup did not start' })
    }
}
