# Offline transcript parsing benchmark

The cold transcript reader previously constructed a split-line array and a
second array containing every decoded JSON object before updating its bounded
summary. It now iterates each complete line and immediately processes the
decoded record. The byte-offset, incomplete-line, replacement, malformed
record and persisted-state rules are unchanged. The raw current read is still
buffered; this is not a fully streaming disk reader.

To compare the exact previous revision and a current checkout (Node and
existing project dev dependencies required):

```sh
git worktree add --detach /tmp/dashboard-before 97967c7513719dd2a0b2e540452883e0aef792fa
node scripts/benchmarks/transcript-stream.mjs /tmp/dashboard-before 100
```

The benchmark bundles the actual parser from each source tree, builds a
22,027,780-byte synthetic JSONL fixture with 5,000 prompts and 5,000 long
assistant records, then runs each side in an isolated fresh child process
and fresh local cache directory. No provider, actual session, network request
or user file is used. All 208 runs verify exactly the same summary (5,000
turns, bounded 50 retained, 600,000 consumed tokens, 100,000 output tokens,
last prompt matching). Four warmup pairs and 100 measured alternating pairs,
same input and machine. Node v24.24.0 Linux; elapsed time covers parsing and
local cache publication; peak is process maximum RSS (not JavaScript heap
alone and not application idle memory).

| Metric (P50 / P95 / P99) | Before | After |
|---|---|---|
| Elapsed ms | 97.166 / 144.739 / 184.091 | 79.517 / 137.131 / 169.578 |
| Peak RSS MiB | 97.172 / 98.059 / 98.293 | 73.813 / 73.938 / 73.941 |

This fixture shows approximately 18.2% less median elapsed time and 24.0%
less median peak RSS, with lower P95/P99 in the paired run. Timing varies
with competing processes; results are not a general idle CPU/RAM claim.
The full 965-case Vitest suite passes, including a new large CRLF fixture
with malformed/empty records, an unterminated valid final JSON line, an
incremental append and a fresh-process cache reload.
