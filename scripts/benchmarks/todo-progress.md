# Local todo and task summary

The last successfully completed TodoWrite is now normalized and its progress
summary computed once, then persisted with the transcript cache. Malformed
rows and unrelated nested fields are omitted; widget and full pane show the
same accepted rows and missing-status default. A rejected TodoWrite cannot
overwrite the previous successful list. Malformed task create/update labels
and statuses cannot corrupt the local display. This does not execute or
change any task/tool action. Cache signature v4 rebuilds old derived state;
external fixture objects without a summary use the defensive traversal.

Reproduce against main parent 4125a49:

```sh
git worktree add --detach /tmp/dashboard-before 4125a49cd3813bec44adc545695ce5504bf4bb2d
node scripts/benchmarks/todo-progress.mjs /tmp/dashboard-before 100
```

The actual parser modules are bundled and parse temporary synthetic
transcripts before measurement. Results below are *repeated summary/list
extraction*, not initial parse, persistence, full render or idle CPU/memory.
15 warmup and 100 alternating measured pairs; exact results compared for
each sample. 20 rows × 2,000 calls and 10,000 rows × 30 calls per sample.
Final repeat, wall P50/P95/P99 milliseconds:

| Rows / operation | Before | After |
| --- | --- | --- |
| 20 / TodoWrite progress | 0.2263/0.5050/0.6011 | 0.0546/0.4475/0.9541 |
| 20 / Task progress | 0.4727/0.8123/1.0042 | 0.3182/0.5480/0.6389 |
| 20 / TodoWrite list | 1.3999/3.9703/4.9217 | 1.1148/2.9131/6.8867 |
| 10,000 / TodoWrite progress | 3.2871/9.2580/11.9979 | 0.0035/0.0066/0.0071 |
| 10,000 / Task progress | 3.7092/7.7997/16.5979 | 2.0560/2.7960/12.9416 |
| 10,000 / TodoWrite list | 7.9430/10.3349/32.5282 | 7.5063/11.5152/29.2041 |

The earlier independent run yielded 20-row progress P50 0.3996 → 0.0953
and 10,000-row 2.9538 → 0.0037 ms. Final 10,000-row progress process CPU
P50/P95/P99 3.300/9.270/12.728 → 0.005/0.010/0.011 ms. The initial
validation-only prototype regressed progress extraction (10k median
3.177 → 4.830 ms), so validation was moved to successful parse/update with
a persisted summary. Some list/small-input tails remain noisy; no universal
tail or whole-application performance claim. One-time update cost and memory
are not measured. The benchmark isolates its temporary HOME/USERPROFILE and
uses no real provider, session, account, or network.

Full 993/993 tests, three bundles built, unchanged 19 pre-existing type-check
diagnostic lines. Regression covers retained normalized payload, invalid rows,
failed result, malformed task fields, external raw fixtures, consumer mutation
of returned progress, and persisted summary restoration.
