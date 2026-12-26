export default async function inBatches<T, R>(items: T[], size: number, run: (item: T) => Promise<R>) {
    const results: R[] = []
    for (let i = 0; i < items.length; i += size) results.push(...(await Promise.all(items.slice(i, i + size).map(run))))
    return results
}
