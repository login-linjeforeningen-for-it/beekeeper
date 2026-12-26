export default function cached<T>(minutes: number, load: () => Promise<T>) {
    let value: Promise<T> | undefined
    let expires = 0
    return () => {
        if (value && expires > Date.now()) return value
        expires = Date.now() + minutes * 60_000
        value = load()
        value.catch(() => {
            expires = 0
        })
        return value
    }
}
