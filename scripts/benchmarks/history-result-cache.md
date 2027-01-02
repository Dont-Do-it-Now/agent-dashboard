# Local history cache identity and capacity

Parent 942a5bb. The local history reader statted a path, then opened
it and published the first matching prompt (or a cached miss) without
checking the opened descriptor. A replacement between stat and open,
or an equal-length edit, could publish results under the observed
old file identity. A false miss could also be cached if supplied an
inconsistent descriptor while the observed path marker stayed the same.

Before publishing either a hit or miss, verify the opened descriptor
device/inode, size and equal-size mtime/ctime against the observed path
stat. Same-descriptor appends still read just the observed byte budget.
An inconsistent snapshot returns unknown without caching; the next
request re-evaluates the path. This is optimistic metadata detection,
not an atomic filesystem snapshot or a guarantee against a concurrent
writer which changes/restores metadata or rewrites while growing.

The result cache also retained every distinct queried session ID,
including arbitrary missing IDs, while history metadata was unchanged.
Limit to 128 most-recently used results; eviction never changes the
reader's answer for a subsequent re-read. Repeated reads of the last
used ID leave map insertion order untouched. Actual 1,000 distinct
synthetic misses: maximum result-map entries 1,000 -> 128.
This bounds entries, not total heap or bytes of arbitrary IDs.

Actual red replacement/same-length edit fixtures returned the new
prompt under the old marker; bound test did not re-open an evicted
older ID. Final synthetic tests additionally verify same-descriptor
append behavior, inconsistent-descriptor false-miss recovery, and a
frequently refreshed positive result surviving older misses. All
1014/1014 regression checks pass, three bundles rebuilt, TypeScript
diagnostics baseline unchanged.

Run `node scripts/benchmarks/history-result-cache.mjs /path/to/942a5bb-checkout 100`
and retained `history-chunk-assembly.mjs` with the same parent.
100 alternating paired samples after ten warmups, exact local synthetic
output parity, temporary isolated home/config paths. Final repeat
wall P50/P95/P99 ms:
- 200 hot hits: 9.851/44.855/132.121 -> 8.726/45.263/64.280.
- Single cold hit: .307/.678/1.114 -> .385/.559/.939.
- Single cold miss: .315/.727/1.461 -> .426/1.016/3.153.

CPU P50 respectively 8.753 -> 8.377, .273 -> .339, .280 -> .342.
Independent final run hot hits15.520 ->15.649, cold hit .332 -> .391,
cold miss .283 -> .325 ms. The extra descriptor stat on a cold read
adds about .04–.11ms median on the simplest fixtures; hot-hit median
is effectively similar. Larger synthetic history controls:
older match 2.564 -> 2.816ms, recent .354 -> .438, escaped mixed
2.681 -> 2.903, giant match 3.124 -> 3.111, giant unrelated 1.880 ->
2.184, cutoff 2.046 -> 2.151. Prior R21 concat bytes remain exactly
unchanged across all cases. Tails vary; this is correctness and
bounded-cache work, not a cold-read speed claim. No real session,
account, provider, tools, device, whole-process memory or idle CPU
was accessed or measured.
