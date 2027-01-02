# Local file-history pane visible ranking

Parent 5699cab. File histories displayed only 30 ranked paths but allocated a
second full map and sorted every combined row on each view render. The
candidate keeps the exact stable top 30 for histories over 128 entries,
preserving descending edit count, descending last activity, and original
insertion order of ties. Main-only histories use the existing map and
materialize just the visible rows. Overlap across main/subagent histories
still merges all matching rows before ranking, and the header and omitted
count still use the complete unique path count.

The actual red test observed an 11,500-entry full sort despite showing 30.
The candidate performs no full sort for that fixture and returns identical
ranked paths/count. Additional tests cover tied main/agent-only inputs
at 0/30/31/128/129/200 entries and instrumented main-only full-copy map
insertions (5,000 previously copied, zero now). Complete tests 1004/1004,
all tracked bundles rebuilt, existing TypeScript diagnostics unchanged.

Run `node scripts/benchmarks/file-pane-rank.mjs /path/to/5699cab-checkout 100`.
Node 24.24, exact full rendered output equality for all arms, 100 alternating
pairs after 10 warmups, synthetic immutable file-history values and paths in
an isolated temporary home. A first top-prefix-only prototype regressed
reverse rank order (5.809 -> 7.080 ms); the final implementation avoids the
unnecessary main-only map and fast-paths new best ranks.

Final repeated wall P50/P95/P99 ms:
| main entries / fixture / repetitions | before | after |
| --- | --- | --- |
| 20 random x100 | 7.887/13.930/18.910 | 7.854/15.969/66.212 |
| 1,000 random x10 | 5.042/6.993/20.864 | 1.390/2.198/3.294 |
| 20,000 random + 10,000 overlapping/extra agent paths | 18.012/33.705/85.358 | 8.212/33.041/62.845 |
| 20,000 ordered | 5.778/6.270/9.961 | 0.958/1.096/5.488 |
| 20,000 reverse | 6.962/16.474/48.031 | 2.280/4.478/6.784 |
| 20,000 ties | 6.064/14.842/19.000 | 0.779/1.195/6.075 |

CPU P50 respectively 8.120 -> 8.041, 5.116 -> 1.399, 18.072 -> 8.235,
5.775 -> .961, 6.988 -> 2.297, 6.087 -> .782 ms.
A separate final-implementation run showed similar medians: 1,000
5.298 -> 1.311; merged 20.686 -> 10.157; ordered 7.054 -> 1.039;
reverse 6.196 -> 2.067; ties 6.771 -> .861 ms. Tails remain noisy; the
small-row control is effectively unchanged and sometimes has worse P99.
The rank array retains at most 30 rows for large histories, but combined
map storage is still required for overlap and transient iterator entries
remain. No total heap or idle CPU claim. No real transcript, files,
agent, provider or account was accessed.
