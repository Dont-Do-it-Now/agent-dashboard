# Local agent-status display

Parent 422ca5d. A malformed Agent/Task input (object, array or number)
could crash status extraction for every agent with
`explicitModel?.trim is not a function`, and retained nested input data
in the parse cache. Keep only string status metadata at the parser and
check the same fields again when consuming older/in-memory summaries.
Cache signature v6 recalculates this derived cache. Unknown status
fields remain unknown and valid neighbors are still visible.

The display model hint environment is read once per synchronous
multi-agent extraction, avoiding repeated process.env lookups; zero
and one active agent avoid creating a snapshot. No execution, provider
selection or environment mutation is performed by production code.
Existing label precedence and reading fresh labels on the next extraction
are tested.

Run from the candidate checkout:
`node scripts/benchmarks/agent-status.mjs /path/to/422ca5d-checkout 100`.
The synthetic parser and repeated display extraction run with an isolated
temporary home/config and exact valid output parity. Node 24.24,
100 alternating paired samples after 10 warmups.

Wall time P50/P95/P99 ms, before -> after:

| active rows x repetitions | before | after |
| --- | --- | --- |
| 0 x 20,000 | 0.708 / 4.897 / 8.239 | 0.734 / 4.255 / 8.408 |
| 1 x 20,000 | 16.409 / 24.885 / 27.055 | 16.628 / 22.286 / 25.237 |
| 5 x 20,000 | 76.301 / 128.028 / 222.321 | 26.933 / 46.911 / 120.408 |
| 1,000 x 120 | 91.501 / 129.775 / 239.770 | 14.143 / 22.733 / 36.388 |

CPU P50 respectively 0.794 -> 0.960, 16.415 -> 16.637,
76.326 -> 27.111, 90.946 -> 14.265 ms. Small-row controls are
essentially similar at sub-microsecond scale, not claimed faster.
An initial validation-only prototype was slower on small lists;
a snapshot-once prototype was also slightly slower for one agent.
The final one-agent path avoids that snapshot.
For 50 malformed synthetic inputs, actual serialized retained input
JSON decreases from 1,233,001 bytes to 151 bytes, and status extraction
changes from a TypeError to 50 unknown labels. This is input metadata
size, not total heap or whole-cache footprint. No real transcript,
provider, tools, account, idle CPU or device was accessed or measured.
