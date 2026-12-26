const requiredEnvironmentVariables = ['BASE_URL', 'QUEENBEE_CLIENT_ID']

const missingVariables = requiredEnvironmentVariables.filter((key) => !process.env[key])

if (missingVariables.length > 0) {
    throw new Error(`Missing essential environment variables: ${missingVariables.join(', ')}`)
}

const config = {
    USERINFO_URL: `${process.env.BASE_URL}/application/o/userinfo/`,
    QUEENBEE_CLIENT_ID: process.env.QUEENBEE_CLIENT_ID,
    signoz: { url: process.env.SIGNOZ_URL, key: process.env.SIGNOZ_API_KEY },
    proxmox: { url: process.env.PROXMOX_URL, token: process.env.PROXMOX_TOKEN, ca: process.env.PROXMOX_CA },
    kubernetes: { url: process.env.KUBERNETES_URL, ca: process.env.KUBERNETES_CA },
    authentik: { url: process.env.BASE_URL, token: process.env.AUTHENTIK_READ_TOKEN },
    github: { token: process.env.GITHUB_READ_TOKEN }
}

export default config
