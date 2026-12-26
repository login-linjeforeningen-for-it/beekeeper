import config from '#constants'
import cached from '#utils/cached.ts'
import getJson from '#utils/getJson.ts'
import inBatches from '#utils/inBatches.ts'

type User = { pk: number; name: string; username: string; last_login: string | null; groups_obj?: { name: string }[] | null }
type Token = { identifier: string; intent: string; expiring: boolean; expires: string | null; user_obj?: { username: string } }
type Event = { client_ip: string | null; created: string }

const DAY = 24 * 60 * 60 * 1000
const SOON = 30 * DAY
const UNUSED = 90 * DAY
const MANY_FAILED = 5
const MAX_PAGES = 10
const IMPORTANT_GROUPS = ['TekKom', 'Styret']

function authentik<T>(path: string) {
    return getJson<T>(`${config.authentik.url}/api/v3${path}`, { headers: { Authorization: `Bearer ${config.authentik.token}` } })
}

async function results<T>(path: string) {
    const all: T[] = []
    for (let page = 1; page && page <= MAX_PAGES;) {
        const { results, pagination } = await authentik<{ results: T[]; pagination?: { next: number } }>(
            `${path}&page_size=100&page=${page}`
        )
        all.push(...results)
        page = pagination?.next ?? 0
    }
    return all
}
const day = (time: string) =>
    new Date(time).toLocaleDateString('en-GB', { timeZone: 'Europe/Oslo', day: 'numeric', month: 'short', year: 'numeric' })

export async function getLogins() {
    const events = await results<Event>('/events/events/?action=login_failed&ordering=-created')
    const recent = events.filter(({ created }) => Date.now() - new Date(created).getTime() < DAY)
    return Object.entries(Object.groupBy(recent, ({ client_ip }) => client_ip ?? 'an unknown address'))
        .map(([address, failed = []]) => ({ address, count: failed.length }))
        .filter(({ count }) => count >= MANY_FAILED)
        .sort((a, b) => b.count - a.count)
        .map(({ address, count }) => ({
            id: address,
            title: 'Authentik',
            text: `All from ${address}`,
            state: 'warning',
            value: `${count} failed`
        }))
}

export async function getRobots() {
    const users = await results<User>('/core/users/?type=service_account&is_active=true&include_groups=true')
    return users.map(({ pk, name, username, last_login, groups_obj }) => {
        const unused = !!last_login && Date.now() - new Date(last_login).getTime() > UNUSED
        return {
            id: String(pk),
            title: name || username,
            text: `${last_login ? `Last login ${day(last_login)}` : 'Has never logged in on the website'}. Groups: ${groups_obj?.map((group) => group.name).join(', ') || 'none'}.`,
            state: unused ? 'warning' : 'good'
        }
    })
}

export async function getKeys() {
    const tokens = await results<Token>('/core/tokens/?ordering=expires')
    return tokens
        .filter(({ intent, identifier }) => ['api', 'app_password'].includes(intent) && !identifier.startsWith('ak-outpost-'))
        .map(({ identifier, expiring, expires, user_obj }) => {
            const left = expiring && expires ? new Date(expires).getTime() - Date.now() : null
            return {
                id: identifier,
                title: identifier,
                text: `Belongs to ${user_obj?.username ?? 'an unknown user'} in Authentik`,
                state: left === null || left < SOON ? (left !== null && left < 0 ? 'off' : 'warning') : 'good',
                value: left === null ? 'Never expires' : `${left < 0 ? 'Expired' : 'Expires'} ${day(expires as string)}`
            }
        })
}

export const getTwoStep = cached(60, async () => {
    const users = await results<User>('/core/users/?type=internal&is_active=true&include_groups=true')
    const important = users.filter(({ groups_obj }) => groups_obj?.some(({ name }) => IMPORTANT_GROUPS.includes(name)))
    const missing = await inBatches(important, 5, async (user) => {
        const devices = await authentik<object[]>(`/authenticators/admin/all/?user=${user.pk}`)
        return devices.length ? [] : [user]
    })
    return IMPORTANT_GROUPS.flatMap((group) => {
        const inGroup = ({ groups_obj }: User) => groups_obj?.some(({ name }) => name === group)
        const without = missing.flat().filter(inGroup)
        if (!without.length) return []
        return {
            id: group,
            title: group,
            text: without.map(({ name }) => name).join(', '),
            state: group === 'TekKom' ? 'bad' : 'warning',
            value: `${without.length} of ${important.filter(inGroup).length}`
        }
    })
})
