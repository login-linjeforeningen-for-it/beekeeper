import type { FastifyInstance } from 'fastify'

import { getPlatform, getStatus, postBackup } from './handlers/platform.ts'
import { getHealth, getIndex, getVersion } from './handlers/system.ts'
import type { TrafficQuery } from './sources/signoz.ts'
import { requireTekKom } from './utils/auth.ts'

export default async function apiRoutes(fastify: FastifyInstance) {
    // index
    fastify.get('/', getIndex)
    fastify.get('/health', { logLevel: 'silent' }, getHealth)
    fastify.get('/version', getVersion)
    fastify.get('/status', getStatus)

    fastify.get<{ Params: { kind: string }; Querystring: TrafficQuery }>('/platform/:kind', { preHandler: requireTekKom }, getPlatform)
    fastify.post<{ Params: { id: string } }>('/platform/databases/:id/backup', { preHandler: requireTekKom }, postBackup)
}
