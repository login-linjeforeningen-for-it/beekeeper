import config from '#constants'
import cached from '#utils/cached.ts'
import getJson from '#utils/getJson.ts'

type Leak = { number: number; created_at: string; secret_type_display_name: string; validity?: string; repository: { name: string } }

const ALERTS = 'https://api.github.com/orgs/login-linjeforeningen-for-it/secret-scanning/alerts?state=open&hide_secret=true&per_page=100'

export const getLeaks = cached(10, async () => {
    const leaks = await getJson<Leak[]>(ALERTS, {
        headers: { Authorization: `Bearer ${config.github.token}`, 'X-GitHub-Api-Version': '2022-11-28' }
    })
    return leaks.map(({ number, created_at, secret_type_display_name, validity, repository }) => ({
        id: `${repository.name}-${number}`,
        title: secret_type_display_name,
        text: `${repository.name}, found ${created_at.slice(0, 10)}${validity === 'active' ? '. Still works.' : ''}`,
        state: validity === 'inactive' ? 'warning' : 'bad',
        value: validity === 'inactive' ? 'Turned off' : 'Change it'
    }))
})
