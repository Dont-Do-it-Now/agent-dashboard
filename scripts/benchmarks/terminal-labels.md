# Local terminal label safety and cost

Synthetic transcript labels containing clear-screen controls, bells and line
breaks previously escaped into all six pane views and the todo/agent widgets.
The existing plain terminal-label helper is now applied before truncation
and at display boundaries, also for slash-command labels. Prompt/error/job
derived display text is sanitized before its first length cap; the cache
signature changes to v5 so old partially truncated display strings are
rebuilt. Raw paths and task state comparisons retain their meaning; no
terminal command, task action or provider call is executed.

The printable-label fast path avoids the full sanitizer when there are no
C0/C1 controls. 5,000 randomized Unicode/control fixtures verify exact
equivalence to the original Node sanitizer for strings; non-string input
is not coerced. Valid todo panes also avoid an extra completed-row pass
and an intermediate task-row array.

Reproduce against main parent e9999d8:

```sh
git worktree add --detach /tmp/dashboard-before e9999d8a5e3a521e0563b6ce052b92141b6f82db
node scripts/benchmarks/terminal-labels.mjs /tmp/dashboard-before 100
```

100 paired samples after 10 warmup pairs in isolated synthetic HOME;
exact outputs compared before/after for every valid sample. Final wall
P50/P95/P99 ms:

| Operation | Before | After |
| --- | --- | --- |
| Existing sanitizer, 10k printable labels | 3.8016/11.9881/19.2089 | 1.3202/4.0328/8.7736 |
| Existing sanitizer, 10k mixed labels | 3.3817/7.9297/9.0251 | 2.8562/6.6560/10.1032 |
| 20-row valid todo pane ×500 | 1.6465/3.1736/4.8757 | 2.0842/5.8895/7.4529 |
| 1,000-row valid todo pane ×30 | 3.3660/13.8620/37.0989 | 4.9526/15.2145/74.8126 |

An earlier run found printable sanitizer 1.8382→0.8162 ms, mixed
3.6696→2.9864 ms; initial 1,000-row pane median 3.1401→5.1456 ms before
the extra list passes were removed. The safety pass still adds ~0.053 ms
per 1,000-row synthetic pane render in the final run. This is an explicit
correctness/privacy tradeoff, not a claimed pane speedup. Tail timing is
noisy, and no actual terminal/device/provider/idle resource claim is made.
