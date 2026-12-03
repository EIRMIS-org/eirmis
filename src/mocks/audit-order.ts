// UUID text is case-insensitive in PostgreSQL. Use the same comparison for
// ordering and the exclusive cursor boundary, independent of browser locale.
export function compareAuditIds(a: string, b: string): number {
    const left = a.toLowerCase();
    const right = b.toLowerCase();
    return left < right ? -1 : left > right ? 1 : 0;
}
