import type { FastifyReply, FastifyRequest } from 'fastify'
import config from '#constants'

const MAX_CACHE_SIZE = 500
const CACHE_TTL = 60_000

const allowed = new Map<string, number>()

function isForQueenBee(token: string) {
    try {
        const { aud } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
        return [aud].flat().includes(config.QUEENBEE_CLIENT_ID)
    } catch {
        return false
    }
}

async function isTekKom(token: string) {
    const response = await fetch(config.USERINFO_URL, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3000)
    })
    if (!response.ok) return false
    const { groups } = (await response.json()) as { groups?: unknown }
    return Array.isArray(groups) && groups.includes('TekKom')
}

export async function requireTekKom(req: FastifyRequest, res: FastifyReply) {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
    if (!token || !isForQueenBee(token)) return res.status(401).send({ error: 'Unauthorized' })
    if ((allowed.get(token) ?? 0) > Date.now()) return

    try {
        if (!(await isTekKom(token))) return res.status(403).send({ error: 'Only for TekKom' })
    } catch (error) {
        req.log.error(error)
        return res.status(502).send({ error: 'Authentik did not answer' })
    }

    if (allowed.size >= MAX_CACHE_SIZE) allowed.clear()
    allowed.set(token, Date.now() + CACHE_TTL)
}
