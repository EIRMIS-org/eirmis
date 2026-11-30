import { expect, it } from 'vitest';
import { compareAuditIds } from './audit-order';

it('orders tied UUIDs and applies exclusive cursor boundaries regardless of casing', () => {
    const ids = [
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa9',
        'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAB',
        'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    ];
    const sorted = [...ids].sort((a, b) => compareAuditIds(b, a));
    expect(sorted).toEqual([ids[1], ids[2], ids[0]]);
    for (const cursor of [ids[2], ids[2].toUpperCase()]) {
        expect(sorted.filter((id) => compareAuditIds(id, cursor) < 0)).toEqual([ids[0]]);
        expect(compareAuditIds(ids[2], cursor)).toBe(0);
    }
});
