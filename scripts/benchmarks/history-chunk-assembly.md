# Local history reader chunk assembly

Parent 039d2d2. A large pasted history record spanning many 16 KiB
backward chunks repeatedly concatenated its already-read suffix,
copying growing buffers until the line was complete. Keep incomplete
byte segments and join only the completed record once, without
copying the entire preceding chunk. Unknown-prefix fragments at the
256 KiB tail cutoff are discarded without concatenation.

A malformed pasted-content field previously coerced non-string
objects into text or threw and discarded the newest otherwise valid
prompt. Keep the original placeholder unless the pasted content is
a string; other valid pasted placeholders remain resolved.

Actual red tests measured ~1.695 MB of concat input for a 220 KB
synthetic pasted record, and a malformed pasted field showed the
older prompt rather than the newest. Added exact CRLF/UTF-8 boundary,
24 deterministic record-layout reference comparisons, and placeholder
fallback tests. Full suite 1008/1008, three tracked bundles built,
TypeScript baseline diagnostics unchanged.

Run `node scripts/benchmarks/history-chunk-assembly.mjs /path/to/039d2d2-checkout 100`.
Node 24.24, actual source readers, disposable history files in isolated
temporary config directories. Every arm checks exact returned text
and timestamp, or null, with alternating paths forcing uncached reads.
100 paired samples after ten warmups. Buffer.concat input bytes are
instrumented separately from timing.

| Workload | concat input bytes before -> after | wall P50/P95/P99 ms before -> after |
| --- | --- | --- |
| older match, many short lines | 194744 -> 3131 | 2.282/2.997/4.071 -> 2.149/3.956/10.609 |
| recent match | 0 -> 0 | .276/.496/.887 -> .278/.585/1.038 |
| escaped mixed records | 195689 -> 3141 | 2.211/3.327/4.823 -> 2.172/2.874/5.159 |
| 220 KB pasted match | 1694706 -> 220146 | 2.637/7.578/108.620 -> 2.210/6.832/39.030 |
| 220 KB unrelated line | 1694714 -> 220053 | 1.605/3.163/6.500 -> 1.345/2.239/2.902 |
| huge unknown-prefix tail | 2211840 -> 0 | 1.699/5.034/9.829 -> 1.302/2.799/3.625 |

CPU P50 respectively 2.046 -> 1.904, .232 -> .234, 2.075 -> 2.048,
2.425 -> 2.093, 1.345 -> 1.154, 1.431 -> 1.054 ms.
Independent first-run large-record medians 2.886 -> 2.565,
1.9999 -> 1.513 and 1.441 -> 1.023 ms; ordinary short-line medians
essentially unchanged. Tails are noisy, so no universal P95/P99
improvement claim. Copied byte volume is not total heap, disk bytes
or idle CPU. No actual session, account, provider or agent was accessed.
